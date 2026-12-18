-- Preview pictures for print files, drawn in the dispatcher's browser.
-- Stored as small JPEG text, visible to anyone who can see the job.
alter table public.job_files add column if not exists thumb text;
alter table public.job_files drop constraint if exists job_files_thumb_check;
alter table public.job_files add constraint job_files_thumb_check
  check (thumb is null or (length(thumb) < 200000 and thumb like 'data:image/jpeg;base64,%'));
