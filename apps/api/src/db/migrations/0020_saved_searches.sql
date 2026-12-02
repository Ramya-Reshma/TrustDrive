-- Saved searches and price alerts for buyers. See ADR 0015.

create table listing.saved_searches (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references identity.users (id),
  name       text not null,
  filters    jsonb not null,
  alert      boolean not null default true,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index saved_searches_alert_idx on listing.saved_searches (user_id) where deleted_at is null and alert;

-- A wishlisted car tells the buyer when its price drops, unless they switch it off.
alter table listing.wishlists add column price_alert boolean not null default true;
