-- Run after you have signed up in the app. Put your sign-up email below.
-- This lets that account cast jobs. Everyone else stays a printer.
insert into public.dispatchers (user_id)
select id from auth.users where email = 'YOUR-EMAIL-HERE'
on conflict do nothing;
