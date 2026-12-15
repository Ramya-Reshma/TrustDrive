-- Phones that get alerts (Partners app). A phone belongs to one sign-in: signing out, or a session ended by staff, stops
-- its alerts. The token is unique, so when someone else signs in on the same phone it moves to them.
create table identity.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references identity.users(id) on delete cascade,
  session_id uuid not null references identity.sessions(id) on delete cascade,
  app text not null check (app in ('partners')),
  platform text not null check (platform in ('android', 'ios')),
  push_token text not null unique check (length(push_token) between 20 and 4096),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index user_devices_user_idx on identity.user_devices (user_id);
create unique index user_devices_session_idx on identity.user_devices (session_id);
