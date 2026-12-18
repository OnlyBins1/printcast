-- PrintCast database setup.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run: it keeps existing data and only adds what is missing.

-- ---------- Tables ----------

-- One row per person who signs up (created automatically on sign-up).
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  handle text not null,
  created_at timestamptz not null default now()
);

-- Who may cast jobs. Only editable here in the SQL Editor, never from the app.
create table if not exists public.dispatchers (
  user_id uuid primary key references auth.users(id) on delete cascade
);

-- A printer owner's machines. Used to decide who sees which job.
create table if not exists public.machines (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  model text not null,
  bed_mm int not null check (bed_mm > 0),
  materials text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.jobs (
  id bigint generated always as identity primary key,
  created_by uuid not null default auth.uid() references public.profiles(id),
  name text not null,
  material text not null,
  color text not null,
  qty int not null check (qty > 0),
  print_hours numeric(6,1) not null check (print_hours > 0),
  max_part_mm int not null check (max_part_mm > 0),
  due_date date not null,
  pay_cents int not null check (pay_cents > 0),
  ship text not null,
  notes text not null default '',
  status text not null default 'open'
    check (status in ('open','taken','printing','shipped','delivered','cancelled')),
  taken_by uuid references public.profiles(id) on delete set null,
  taken_at timestamptz,
  tracking text,
  created_at timestamptz not null default now()
);

create table if not exists public.job_passes (
  job_id bigint not null references public.jobs(id) on delete cascade,
  printer_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (job_id, printer_id)
);

-- ---------- Helpers ----------

create or replace function public.is_dispatcher()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.dispatchers where user_id = auth.uid());
$$;

-- Make a profile when someone signs up. The handle comes from the sign-up form.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, handle)
  values (new.id, coalesce(nullif(trim(new.raw_user_meta_data->>'handle'), ''), split_part(new.email, '@', 1)));
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Take a job. Atomic: if two printers tap Take at once, only one wins.
create or replace function public.take_job(p_job bigint)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare j public.jobs;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  update public.jobs set status = 'taken', taken_by = auth.uid(), taken_at = now()
   where id = p_job and status = 'open'
   returning * into j;
  if j.id is null then raise exception 'Someone else already took this job'; end if;
  return j;
end $$;

-- The printer who took a job moves it forward: printing -> shipped.
create or replace function public.advance_job(p_job bigint, p_status text, p_tracking text default null)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare j public.jobs;
begin
  if p_status not in ('printing','shipped') then raise exception 'Not allowed'; end if;
  update public.jobs set status = p_status, tracking = coalesce(p_tracking, tracking)
   where id = p_job and taken_by = auth.uid()
     and ((p_status = 'printing' and status = 'taken') or (p_status = 'shipped' and status in ('taken','printing')))
   returning * into j;
  if j.id is null then raise exception 'You can''t change this job'; end if;
  return j;
end $$;

revoke all on function public.take_job(bigint) from public, anon;
revoke all on function public.advance_job(bigint, text, text) from public, anon;
grant execute on function public.take_job(bigint) to authenticated;
grant execute on function public.advance_job(bigint, text, text) to authenticated;

-- ---------- Row level security ----------

alter table public.profiles enable row level security;
alter table public.dispatchers enable row level security;
alter table public.machines enable row level security;
alter table public.jobs enable row level security;
alter table public.job_passes enable row level security;

drop policy if exists "signed-in users see profiles" on public.profiles;
create policy "signed-in users see profiles" on public.profiles
  for select to authenticated using (true);
drop policy if exists "edit own profile" on public.profiles;
create policy "edit own profile" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "see own dispatcher row" on public.dispatchers;
create policy "see own dispatcher row" on public.dispatchers
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "signed-in users see machines" on public.machines;
create policy "signed-in users see machines" on public.machines
  for select to authenticated using (true);
drop policy if exists "manage own machines" on public.machines;
create policy "manage own machines" on public.machines
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Printers see open jobs and their own; the dispatcher sees everything.
drop policy if exists "see jobs" on public.jobs;
create policy "see jobs" on public.jobs
  for select to authenticated
  using (status = 'open' or taken_by = auth.uid() or public.is_dispatcher());
drop policy if exists "dispatcher casts jobs" on public.jobs;
create policy "dispatcher casts jobs" on public.jobs
  for insert to authenticated with check (public.is_dispatcher() and created_by = auth.uid());
drop policy if exists "dispatcher edits jobs" on public.jobs;
create policy "dispatcher edits jobs" on public.jobs
  for update to authenticated using (public.is_dispatcher()) with check (public.is_dispatcher());
drop policy if exists "dispatcher deletes jobs" on public.jobs;
create policy "dispatcher deletes jobs" on public.jobs
  for delete to authenticated using (public.is_dispatcher());

drop policy if exists "pass jobs" on public.job_passes;
create policy "pass jobs" on public.job_passes
  for insert to authenticated with check (printer_id = auth.uid());
drop policy if exists "see passes" on public.job_passes;
create policy "see passes" on public.job_passes
  for select to authenticated using (printer_id = auth.uid() or public.is_dispatcher());

-- ---------- Live updates ----------

do $$ begin
  alter publication supabase_realtime add table public.jobs;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.job_passes;
exception when duplicate_object then null; end $$;

-- Print files for jobs (STL, 3MF, STEP, G-code...).
-- Files live in a private storage bucket. Only the dispatcher can upload,
-- and only the dispatcher or the printer who took the job can download.

create table if not exists public.job_files (
  id bigint generated always as identity primary key,
  job_id bigint not null references public.jobs(id) on delete cascade,
  path text not null unique,
  name text not null,
  size_bytes bigint not null default 0,
  created_at timestamptz not null default now()
);
alter table public.job_files enable row level security;

-- File names and sizes are visible to anyone who can see the job,
-- so printers know what they're taking on. Downloading is locked separately below.
drop policy if exists "see files of visible jobs" on public.job_files;
create policy "see files of visible jobs" on public.job_files
  for select to authenticated
  using (exists (select 1 from public.jobs j where j.id = job_id));
drop policy if exists "dispatcher adds files" on public.job_files;
create policy "dispatcher adds files" on public.job_files
  for insert to authenticated with check (public.is_dispatcher());
drop policy if exists "dispatcher removes files" on public.job_files;
create policy "dispatcher removes files" on public.job_files
  for delete to authenticated using (public.is_dispatcher());

-- Private bucket, 50 MB per file (the most Supabase's free plan allows).
insert into storage.buckets (id, name, public, file_size_limit)
values ('job-files', 'job-files', false, 52428800)
on conflict (id) do nothing;

drop policy if exists "dispatcher uploads job files" on storage.objects;
create policy "dispatcher uploads job files" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'job-files' and public.is_dispatcher());

drop policy if exists "dispatcher or taker downloads job files" on storage.objects;
create policy "dispatcher or taker downloads job files" on storage.objects
  for select to authenticated
  using (bucket_id = 'job-files' and (
    public.is_dispatcher()
    or exists (select 1 from public.jobs j
               where j.id::text = (storage.foldername(objects.name))[1]
                 and j.taken_by = auth.uid())
  ));

drop policy if exists "dispatcher deletes job files" on storage.objects;
create policy "dispatcher deletes job files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'job-files' and public.is_dispatcher());

-- Preview pictures for print files, drawn in the dispatcher's browser.
-- Stored as small JPEG text, visible to anyone who can see the job.
alter table public.job_files add column if not exists thumb text;
alter table public.job_files drop constraint if exists job_files_thumb_check;
alter table public.job_files add constraint job_files_thumb_check
  check (thumb is null or (length(thumb) < 200000 and thumb like 'data:image/jpeg;base64,%'));

-- Print time estimates.
-- Each printer gets a speed class, and each print file stores its measured
-- size, so the app can estimate print time on every printer.
alter table public.machines add column if not exists speed text not null default 'fast';
alter table public.machines drop constraint if exists machines_speed_check;
alter table public.machines add constraint machines_speed_check
  check (speed in ('standard', 'fast', 'high'));

alter table public.job_files add column if not exists volume_mm3 double precision;
alter table public.job_files add column if not exists area_mm2 double precision;
alter table public.job_files add column if not exists height_mm double precision;
