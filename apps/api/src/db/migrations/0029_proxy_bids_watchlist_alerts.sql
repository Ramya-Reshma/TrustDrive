-- Dealer auction v2, part 2: auto-bids (proxy maximums), watchlist and wanted-car alerts (ADR 0017).

-- ---------------------------------------------------------------- proxy bids
-- A dealer's private maximum on a live auction. Raising or lowering it creates a new row (the old one is
-- cancelled), so the order in which maximums were set decides ties. Amounts are immutable.
create table auction.proxy_bids (
  id              uuid primary key default gen_random_uuid(),
  seq             bigint generated always as identity,
  auction_id      uuid not null references auction.auctions (id),
  dealer_org_id   uuid not null references identity.organisations (id),
  set_by_user_id  uuid not null references identity.users (id),
  max_paise       bigint not null check (max_paise > 0 and max_paise % 100000 = 0),
  status          text not null default 'active' check (status in ('active', 'exhausted', 'cancelled', 'closed')),
  created_at      timestamptz not null default clock_timestamp(),
  updated_at      timestamptz not null default clock_timestamp()
);
create unique index proxy_bids_one_active_uq on auction.proxy_bids (auction_id, dealer_org_id) where status = 'active';
create index proxy_bids_auction_idx on auction.proxy_bids (auction_id, status);
revoke update, delete on auction.proxy_bids from td_app;
grant update (status, updated_at) on auction.proxy_bids to td_app;

-- Bids placed by the system for a proxy are real bids (immutable like the others), marked as such.
alter table auction.bids add column source text not null default 'manual' check (source in ('manual', 'auto'));
alter table auction.bids add column proxy_id uuid references auction.proxy_bids (id);
alter table auction.bids add constraint bids_source_ck check ((source = 'auto') = (proxy_id is not null));
create index bids_dealer_status_idx on auction.bids (dealer_org_id, status);

-- ---------------------------------------------------------------- watchlist
create table auction.watchlist (
  dealer_org_id uuid not null references identity.organisations (id),
  auction_id    uuid not null references auction.auctions (id),
  added_by      uuid not null references identity.users (id),
  added_at      timestamptz not null default now(),
  -- "Starting in 15 minutes" is sent once.
  reminded_at   timestamptz,
  primary key (dealer_org_id, auction_id)
);
create index watchlist_auction_idx on auction.watchlist (auction_id);

-- ---------------------------------------------------------------- wanted-car alerts
create table auction.dealer_alerts (
  id                uuid primary key default gen_random_uuid(),
  dealer_org_id     uuid not null references identity.organisations (id),
  created_by        uuid not null references identity.users (id),
  make_id           uuid references vehicle.makes (id),
  model_id          uuid references vehicle.models (id),
  year_from         int check (year_from between 1990 and 2100),
  year_to           int check (year_to between 1990 and 2100),
  max_km            int check (max_km > 0),
  fuel              text,
  budget_max_paise  bigint check (budget_max_paise > 0),
  city_id           uuid references vehicle.cities (id),
  active            boolean not null default true,
  created_at        timestamptz not null default now(),
  check (year_from is null or year_to is null or year_from <= year_to)
);
create index dealer_alerts_org_idx on auction.dealer_alerts (dealer_org_id) where active;

-- One notification per alert per auction.
create table auction.dealer_alert_matches (
  alert_id    uuid not null references auction.dealer_alerts (id) on delete cascade,
  auction_id  uuid not null references auction.auctions (id),
  matched_at  timestamptz not null default now(),
  primary key (alert_id, auction_id)
);
