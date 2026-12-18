-- Let a printer's account be deleted even if they took jobs.
-- Their jobs stay; "taken by" becomes empty.
alter table public.jobs drop constraint if exists jobs_taken_by_fkey;
alter table public.jobs add constraint jobs_taken_by_fkey
  foreign key (taken_by) references public.profiles(id) on delete set null;
