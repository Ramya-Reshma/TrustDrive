-- Dealer auction v2, part 1: live auctions, anti-sniping, runs, re-auction chains, buying limits, KAMs (ADR 0017).
-- Sealed auctions keep working unchanged; `format` replaces the old single-value `type` column.

-- ---------------------------------------------------------------- runs (batches of cars with staggered ends)
create table auction.auction_runs (
  id               uuid primary key default gen_random_uuid(),
  run_number       text not null unique,
  name             text not null check (char_length(name) between 3 and 120),
  -- null = pan-India
  city_id          uuid references vehicle.cities (id),
  starts_at        timestamptz not null,
  stagger_seconds  int not null default 120 check (stagger_seconds between 0 and 3600),
  duration_minutes int not null default 30 check (duration_minutes between 10 and 120),
  status           text not null default 'draft' check (status in ('draft', 'scheduled', 'live', 'closed', 'cancelled')),
  created_by       uuid not null references identity.users (id),
  created_at       timestamptz not null default now(),
  version          int not null default 1
);
create index auction_runs_status_idx on auction.auction_runs (status, starts_at);

-- ---------------------------------------------------------------- auctions: format and live-auction fields
alter table auction.auctions add column format text not null default 'sealed' check (format in ('live', 'sealed'));
update auction.auctions set format = type;
alter table auction.auctions drop column type;

alter table auction.auctions add column run_id uuid references auction.auction_runs (id);
-- Live: the end can move (anti-sniping) but never past the hard stop.
alter table auction.auctions add column hard_end_at timestamptz;
alter table auction.auctions add column extension_count int not null default 0 check (extension_count >= 0);
alter table auction.auctions add column max_extensions int not null default 10 check (max_extensions between 0 and 50);
alter table auction.auctions add column extension_seconds int not null default 120 check (extension_seconds between 30 and 600);
-- Re-auction chain: attempt 1 is the first auction of a car; a relaunch points at the one before.
alter table auction.auctions add column attempt_number int not null default 1 check (attempt_number between 1 and 10);
alter table auction.auctions add column previous_auction_id uuid unique references auction.auctions (id);
-- Snapshot of the increment ladder at creation ([{belowPaise, stepPaise}]).
alter table auction.auctions add column increment_ladder jsonb;
alter table auction.auctions add column scope text not null default 'city' check (scope in ('city', 'pan_india'));
-- When bidding actually closed (database clock; the close loop may run a few seconds after end_at).
alter table auction.auctions add column closed_at timestamptz;

alter table auction.auctions add constraint auctions_live_ck
  check (format = 'sealed' or (hard_end_at is not null and increment_ladder is not null and hard_end_at >= end_at));
alter table auction.auctions add constraint auctions_extensions_ck check (extension_count <= max_extensions);
alter table auction.auctions add constraint auctions_relaunch_ck check ((attempt_number = 1) = (previous_auction_id is null));

alter table auction.auctions drop constraint auctions_status_check;
alter table auction.auctions add constraint auctions_status_check check (status in (
  'draft', 'scheduled', 'live', 'closed', 'awaiting_seller', 'negotiation', 'awarded', 'completed', 'no_sale', 'cancelled'));

create index auctions_run_idx on auction.auctions (run_id) where run_id is not null;
-- The close loop looks for live auctions whose end has passed.
create index auctions_live_end_idx on auction.auctions (end_at) where status in ('scheduled', 'live');

-- ---------------------------------------------------------------- dealers: key account manager, buying limit override
alter table identity.dealer_profiles add column kam_user_id uuid references identity.users (id);
-- Null = AUCTION_POLICY.buyingLimitMultiplier (deposit × 40).
alter table identity.dealer_profiles add column buying_limit_multiplier int check (buying_limit_multiplier between 1 and 200);

-- ---------------------------------------------------------------- roles and permissions
insert into identity.roles (code) values ('dealer_kam');
insert into identity.permissions (code) values
  ('auction.negotiate'), ('auction.postwin.manage'), ('auction.claim.review'), ('auction.integrity.review');

insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from (values
  ('ops', 'auction.negotiate'), ('ops', 'auction.postwin.manage'), ('ops', 'auction.integrity.review'),
  ('admin', 'auction.negotiate'), ('admin', 'auction.postwin.manage'), ('admin', 'auction.claim.review'), ('admin', 'auction.integrity.review'),
  ('qc_lead', 'auction.claim.review'),
  ('dealer_kam', 'ops.task.read')
) as m(role_code, perm_code)
join identity.roles r on r.code = m.role_code
join identity.permissions p on p.code = m.perm_code;
