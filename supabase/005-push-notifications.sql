-- Push notifications for new jobs.
-- Each phone or computer that turns on notifications is saved here.

create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;

drop policy if exists "manage own devices" on public.push_subscriptions;
create policy "manage own devices" on public.push_subscriptions
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Marks a job once its notifications are sent, so it is never announced twice.
alter table public.jobs add column if not exists notified_at timestamptz;

-- When a job is cast, ask the notify-new-job function to send the notifications.
create extension if not exists pg_net with schema extensions;

create or replace function public.notify_new_job()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://kangeikuqeguzsgoqang.supabase.co/functions/v1/notify-new-job',
    body := jsonb_build_object('job_id', new.id),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
  return new;
end $$;

drop trigger if exists on_job_cast on public.jobs;
create trigger on_job_cast after insert on public.jobs
  for each row execute function public.notify_new_job();
