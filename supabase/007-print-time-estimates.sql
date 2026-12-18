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
