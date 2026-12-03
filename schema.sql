-- Transport Booking Tool — Supabase schema
-- Run this in the Supabase SQL editor (Project → SQL Editor → New query) once,
-- before the app is connected.

create extension if not exists "pgcrypto";

-- Staff / users of the booking tool. `id` matches the Supabase Auth user id,
-- so each row here must correspond to a real Auth user (see README, step 4).
create table if not exists staff (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text not null,
  role text not null check (role in ('coordinator', 'care_staff', 'management')),
  created_at timestamptz not null default now()
);

create table if not exists vehicles (
  id text primary key,
  name text not null,
  type text not null,
  capacity int not null,
  wheelchair_access boolean not null default false,
  seat_type text not null default '',
  status text not null default 'available' check (status in ('available', 'maintenance')),
  maintenance_note text not null default ''
);

create table if not exists service_users (
  id text primary key,
  name text not null,
  mobility_needs boolean not null default false,
  behavioural_needs boolean not null default false,
  medical_needs boolean not null default false,
  wheelchair_user boolean not null default false
);

create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  time time not null,
  duration int not null default 60,
  destination text not null,
  purpose text not null,
  vehicle_id text references vehicles(id),
  passengers text[] not null default '{}',
  caregiver_id uuid references staff(id),
  notes text not null default '',
  staff_notes jsonb not null default '[]',
  risk_checklist jsonb not null default '{}',
  emergency boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled')),
  created_by text not null,
  created_at timestamptz not null default now(),
  approved_by text,
  approved_at timestamptz,
  history jsonb not null default '[]'
);

create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  message text not null,
  type text not null default 'info',
  at timestamptz not null default now(),
  read boolean not null default false
);

create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  by text not null,
  action text not null,
  detail text not null default ''
);

-- Seed the three vehicles and a handful of service users to match the
-- original prototype. Edit/add rows freely — this is just a starting point.
insert into vehicles (id, name, type, capacity, wheelchair_access, seat_type, status) values
  ('v1', 'Van 1 — Willow', 'Van', 6, true, 'Bench seating + 2 wheelchair bays', 'available'),
  ('v2', 'Van 2 — Oak', 'Van', 6, true, 'Bench seating + 1 wheelchair bay', 'available'),
  ('v3', 'Car — Bramble', 'Car', 4, false, 'Standard saloon', 'available')
on conflict (id) do nothing;

insert into service_users (id, name, mobility_needs, behavioural_needs, medical_needs, wheelchair_user) values
  ('su1', 'Margaret Ellis', true, false, false, true),
  ('su2', 'Harold Grant', false, false, true, false),
  ('su3', 'Doris Bianchi', false, true, false, false),
  ('su4', 'Walter Nguyen', false, false, false, false),
  ('su5', 'Elsie Robertson', true, false, true, true),
  ('su6', 'Frank Osei', false, false, false, false)
on conflict (id) do nothing;

-- Row Level Security -----------------------------------------------------
-- Starting point: any signed-in staff member (anyone with a row in `staff`)
-- can read and write everything. This matches the original prototype's
-- behaviour (all roles share one diary) but is worth tightening later —
-- e.g. restricting who can approve/decline/cancel to role = 'coordinator'.

alter table staff enable row level security;
alter table vehicles enable row level security;
alter table service_users enable row level security;
alter table bookings enable row level security;
alter table notifications enable row level security;
alter table audit_log enable row level security;

create policy "staff can read own+all staff" on staff for select using (auth.uid() is not null);
create policy "staff can read vehicles" on vehicles for select using (auth.uid() is not null);
create policy "staff can write vehicles" on vehicles for all using (auth.uid() is not null) with check (auth.uid() is not null);
create policy "staff can read service_users" on service_users for select using (auth.uid() is not null);
create policy "staff can write service_users" on service_users for all using (auth.uid() is not null) with check (auth.uid() is not null);
create policy "staff can read bookings" on bookings for select using (auth.uid() is not null);
create policy "staff can write bookings" on bookings for all using (auth.uid() is not null) with check (auth.uid() is not null);
create policy "staff can read notifications" on notifications for select using (auth.uid() is not null);
create policy "staff can write notifications" on notifications for all using (auth.uid() is not null) with check (auth.uid() is not null);
create policy "staff can read audit_log" on audit_log for select using (auth.uid() is not null);
create policy "staff can write audit_log" on audit_log for insert with check (auth.uid() is not null);
