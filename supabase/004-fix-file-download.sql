-- Fix: let the printer who took a job download its files.
-- The old rule compared the job's name instead of the file's folder.
drop policy if exists "dispatcher or taker downloads job files" on storage.objects;
create policy "dispatcher or taker downloads job files" on storage.objects
  for select to authenticated
  using (bucket_id = 'job-files' and (
    public.is_dispatcher()
    or exists (select 1 from public.jobs j
               where j.id::text = (storage.foldername(objects.name))[1]
                 and j.taken_by = auth.uid())
  ));
