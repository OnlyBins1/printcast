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
