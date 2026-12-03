# Roadworthy — Transport Diary

A standalone version of the transport-booking tool, wired up to Supabase for
real accounts and shared, persistent data instead of the in-chat prototype's
storage. Hand this folder to Claude Code or a developer to get it live.

## What's changed from the prototype

- **Real accounts.** Staff sign in with an email + password (Supabase Auth)
  instead of picking a name from a list.
- **Real database.** Bookings, vehicles, service users, staff, notifications
  and the audit log all live in a proper Postgres database, not local/browser
  storage — with backups and access control.
- **Live sync.** Every device subscribes to database changes, so a booking
  made on one phone appears on everyone else's screen within a second or two
  — the "real-time availability" requirement from the original brief.

Everything else — the booking form, approval workflow, vehicle management,
risk-assessment prompts, printable schedule, reports and audit trail — works
the same as before.

## One-time setup

1. **Create a Supabase project.** Free tier is enough to start:
   [supabase.com](https://supabase.com) → New project.
2. **Run the schema.** Open the SQL Editor in your Supabase project, paste
   in the contents of `schema.sql`, and run it. This creates all the tables
   and seeds the three vehicles and six example service users — edit or
   delete the seed rows afterwards to match your actual fleet and residents.
3. **Set your environment variables.** Copy `.env.example` to `.env` and
   fill in your project's URL and anon key (Supabase dashboard → Project
   Settings → API).
4. **Create staff logins.** For each member of staff:
   - Supabase dashboard → Authentication → Users → Add user (set their
     email and a temporary password, or send a magic-link invite).
   - Then add a matching row to the `staff` table (Table Editor → staff →
     Insert row) with the **same `id`** as the Auth user, their name, their
     email, and a `role` of `coordinator`, `care_staff`, or `management`.
   - Without this second step they can log in but will see an "account not
     set up" screen — this is intentional, so nobody gets a blank role.
5. **Install and run locally to check it works:**
   ```
   npm install
   npm run dev
   ```
6. **Deploy.** Push this folder to a GitHub repo and connect it to
   [Vercel](https://vercel.com) or [Netlify](https://netlify.com) (both have
   free tiers). Add the same two environment variables from your `.env` file
   in the host's project settings. You'll get a permanent web address staff
   can bookmark on any device.

## Before real service users' data goes in

This stores health-related information about people who may not be able to
consent to how it's processed. Before rollout, check with whoever holds your
registered manager / data protection lead role that:

- your ICO registration covers this use,
- a Data Protection Impact Assessment has been done or isn't required,
- Supabase's data processing terms are acceptable to your organisation,
- staff only get accounts appropriate to their role.

## Tightening access control later

Right now every signed-in staff member can read and write every table (see
the Row Level Security policies at the bottom of `schema.sql`) — this
matches how the original diary worked, where anyone could see and adjust
bookings. If you want to restrict actions like approving or declining to
`role = 'coordinator'` only, that's a small change to the RLS policies plus
a matching check in the app — worth doing once the tool is bedded in.

## Files in this folder

- `src/App.jsx` — the whole application
- `src/supabaseClient.js` — Supabase connection setup
- `src/main.jsx`, `index.html`, `vite.config.js` — standard Vite/React scaffolding
- `schema.sql` — database tables, seed data, and access policies
- `.env.example` — template for your Supabase credentials
