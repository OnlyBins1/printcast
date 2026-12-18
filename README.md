# PrintCast

Cast 3D print jobs to a network of printer owners. Printers see the pay and tap Take or Pass.

Plain HTML, CSS and JavaScript with no build step. Supabase stores the data and handles logins.

## Set up the database (once)

1. In Supabase, open **SQL Editor** and click **New query**.
2. Paste all of `supabase/schema.sql` and click **Run**.
3. Sign up in the app with your own email.
4. Open `supabase/make-me-dispatcher.sql`, put your email in it, and run it the same way.
   Your account can now cast jobs. Everyone else who signs up is a printer.

## Files

- `index.html`, `style.css`, `app.js`: the app
- `config.js`: Supabase project URL and publishable key (public by design)
- `vendor/`: the Supabase JavaScript library, version 2.45.4
- `supabase/`: database setup scripts
