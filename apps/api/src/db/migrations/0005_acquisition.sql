-- Acquisition cases (seller leads). See docs/architecture/03-lifecycle-and-routing.md §3.

create table acquisition.acquisition_cases (
  id                   uuid primary key default gen_random_uuid(),
  case_number          text not null unique,
  vehicle_id           uuid not null references vehicle.vehicles (id),
  seller_party_id      uuid not null references identity.parties (id),
  source               text not null default 'web' check (source in ('web', 'call', 'walk_in', 'trade_in')),
  city_id              uuid not null references vehicle.cities (id),
  assigned_to          uuid references identity.users (id),
  status               text not null default 'new' check (status in (
                         'new', 'qualifying', 'evaluation_scheduled', 'evaluated', 'awaiting_decision',
                         'route_active', 'completed', 'closed_lost', 'rejected', 'duplicate')),
  expected_price_paise bigint check (expected_price_paise >= 0),
  km_at_submission     int check (km_at_submission >= 0),
  flags                text[] not null default '{}',
  route_attempts       int not null default 0,
  closed_reason        text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  closed_at            timestamptz,
  version              int not null default 1
);
-- Core invariant: at most one OPEN case per vehicle.
create unique index acquisition_cases_open_vehicle_uq on acquisition.acquisition_cases (vehicle_id)
  where status in ('new', 'qualifying', 'evaluation_scheduled', 'evaluated', 'awaiting_decision', 'route_active');
create index acquisition_cases_queue_idx on acquisition.acquisition_cases (status, city_id, created_at desc, id desc);
create index acquisition_cases_seller_idx on acquisition.acquisition_cases (seller_party_id, created_at desc);
create index acquisition_cases_assignee_idx on acquisition.acquisition_cases (assigned_to, status);

-- Immutable snapshot of what a seller submitted (a case can receive several).
create table acquisition.case_submissions (
  id                   uuid primary key default gen_random_uuid(),
  case_id              uuid not null references acquisition.acquisition_cases (id),
  submitted_by_user_id uuid not null references identity.users (id),
  submitter_party_id   uuid not null references identity.parties (id),
  channel              text not null default 'web',
  payload              jsonb not null,
  media_ids            uuid[] not null default '{}',
  submitted_at         timestamptz not null default now()
);
create index case_submissions_case_idx on acquisition.case_submissions (case_id, submitted_at);
revoke update, delete on acquisition.case_submissions from td_app;
create trigger case_submissions_append_only before update or delete on acquisition.case_submissions
  for each row execute function platform.forbid_mutation();
