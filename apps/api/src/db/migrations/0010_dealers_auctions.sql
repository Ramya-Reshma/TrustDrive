-- Phase 5: dealer organisations (KYC, deposits), sealed-bid auctions, results, commission.
-- See docs/architecture/03-lifecycle-and-routing.md §5 & §9, 05-data-model.md §3.1/§3.5, 07-finance.md, ADR 0005.

-- ---------------------------------------------------------------- organisations & dealers
create table identity.organisations (
  id         uuid primary key default gen_random_uuid(),
  legal_name text not null,
  trade_name text,
  gstin      text unique check (gstin is null or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$'),
  pan_last4  text check (pan_last4 is null or pan_last4 ~ '^[0-9A-Z]{4}$'),
  city_id    uuid not null references vehicle.cities (id),
  address    text not null,
  created_at timestamptz not null default now()
);

alter table identity.parties add column organisation_id uuid unique references identity.organisations (id);
alter table identity.parties add constraint parties_owner_ck
  check ((type = 'person' and organisation_id is null) or (type = 'organisation' and user_id is null));

-- A person belongs to at most one dealer organisation.
create table identity.organisation_members (
  organisation_id uuid not null references identity.organisations (id),
  user_id         uuid not null unique references identity.users (id),
  member_role     text not null check (member_role in ('owner', 'buyer')),
  added_at        timestamptz not null default now(),
  primary key (organisation_id, user_id)
);

create table identity.dealer_profiles (
  organisation_id        uuid primary key references identity.organisations (id),
  -- Same value as organisation_id; lets the generic state-machine engine address the row by id.
  id                     uuid generated always as (organisation_id) stored unique,
  status                 text not null default 'applied' check (status in ('applied', 'active', 'suspended', 'rejected')),
  deposit_required_paise bigint not null check (deposit_required_paise >= 0),
  strikes                int not null default 0,
  operating_city_ids     uuid[] not null,
  applied_by             uuid not null references identity.users (id),
  decided_by             uuid references identity.users (id),
  decided_at             timestamptz,
  status_reason          text,
  created_at             timestamptz not null default now(),
  version                int not null default 1,
  check (cardinality(operating_city_ids) >= 1)
);
create index dealer_profiles_status_idx on identity.dealer_profiles (status);

create table identity.dealer_documents (
  organisation_id uuid not null references identity.organisations (id),
  doc_type        text not null check (doc_type in ('gstin_certificate', 'pan_card', 'trade_licence', 'cancelled_cheque')),
  media_id        uuid not null references media.media_objects (id),
  status          text not null default 'uploaded' check (status in ('uploaded', 'verified', 'rejected')),
  uploaded_by     uuid not null references identity.users (id),
  verified_by     uuid references identity.users (id),
  verified_at     timestamptz,
  note            text,
  primary key (organisation_id, doc_type)
);

-- ---------------------------------------------------------------- commission
create table finance.commission_rules (
  id             uuid primary key default gen_random_uuid(),
  code           text not null,
  version        int not null,
  route          text not null check (route in ('dealer_auction', 'owner_listing', 'trade_listing')),
  payer_side     text not null check (payer_side in ('buyer', 'seller')),
  basis          text not null check (basis in ('slab', 'percent', 'flat')),
  slabs          jsonb,
  rate_bps       int,
  flat_paise     bigint,
  min_paise      bigint,
  max_paise      bigint,
  gst_rate_bps   int not null default 0,
  active         boolean not null default true,
  effective_from timestamptz not null default now(),
  unique (code, version)
);
create unique index commission_rules_active_uq on finance.commission_rules (route, payer_side) where active;
revoke update, delete on finance.commission_rules from td_app;

-- Buyer's premium v1 (decision D4 default; GST not posted until D2 is decided).
insert into finance.commission_rules (code, version, route, payer_side, basis, slabs, rate_bps, max_paise, gst_rate_bps) values
  ('auction_buyer_premium', 1, 'dealer_auction', 'buyer', 'slab',
   '[{"up_to_paise": 30000000, "flat_paise": 500000},
     {"up_to_paise": 60000000, "flat_paise": 800000},
     {"up_to_paise": 100000000, "flat_paise": 1200000},
     {"up_to_paise": null, "rate_bps": 150}]'::jsonb,
   null, 2500000, 1800);

create table finance.commission_postings (
  id               uuid primary key default gen_random_uuid(),
  source_type      text not null check (source_type in ('auction_result', 'sale_order', 'trade')),
  source_id        uuid not null,
  rule_id          uuid not null references finance.commission_rules (id),
  base_paise       bigint not null,
  commission_paise bigint not null check (commission_paise >= 0),
  gst_paise        bigint not null default 0,
  payer_party_id   uuid not null references identity.parties (id),
  journal_entry_id uuid not null references finance.journal_entries (id),
  created_at       timestamptz not null default now(),
  unique (source_type, source_id, rule_id)
);
revoke update, delete on finance.commission_postings from td_app;
create trigger commission_postings_append_only before update or delete on finance.commission_postings
  for each row execute function platform.forbid_mutation();

-- Money received from dealers by bank transfer: security deposits, commission, stock purchases.
create table finance.dealer_receipts (
  id               uuid primary key default gen_random_uuid(),
  receipt_number   text not null unique,
  organisation_id  uuid not null references identity.organisations (id),
  purpose          text not null check (purpose in ('deposit', 'commission', 'vehicle_payment')),
  amount_paise     bigint not null check (amount_paise > 0),
  bank_reference   text not null unique,
  recorded_by      uuid not null references identity.users (id),
  journal_entry_id uuid not null references finance.journal_entries (id),
  created_at       timestamptz not null default now()
);
revoke update, delete on finance.dealer_receipts from td_app;
create trigger dealer_receipts_append_only before update or delete on finance.dealer_receipts
  for each row execute function platform.forbid_mutation();

-- ---------------------------------------------------------------- auctions
create schema if not exists auction;
grant usage on schema auction to td_app;
alter default privileges in schema auction grant select, insert, update, delete on tables to td_app;

create table auction.auctions (
  id                   uuid primary key default gen_random_uuid(),
  auction_number       text not null unique,
  type                 text not null default 'sealed' check (type in ('sealed')),
  vehicle_id           uuid not null references vehicle.vehicles (id),
  case_id              uuid references acquisition.acquisition_cases (id),
  inventory_unit_id    uuid references inventory.inventory_units (id),
  route_decision_id    uuid references acquisition.route_decisions (id),
  inspection_report_id uuid not null references inspection.inspection_reports (id),
  city_id              uuid not null references vehicle.cities (id),
  start_price_paise    bigint not null check (start_price_paise > 0 and start_price_paise % 100000 = 0),
  reserve_price_paise  bigint check (reserve_price_paise is null or reserve_price_paise > 0),
  min_increment_paise  bigint not null default 200000 check (min_increment_paise >= 100000 and min_increment_paise % 100000 = 0),
  start_at             timestamptz not null,
  end_at               timestamptz not null,
  decision_deadline    timestamptz not null,
  confirm_hours        int not null default 24 check (confirm_hours between 1 and 168),
  status               text not null default 'draft' check (status in (
                         'draft', 'scheduled', 'live', 'closed', 'awaiting_seller', 'awarded', 'completed', 'no_sale', 'cancelled')),
  commission_rule_id   uuid not null references finance.commission_rules (id),
  cancel_reason        text,
  created_by           uuid not null references identity.users (id),
  created_at           timestamptz not null default now(),
  version              int not null default 1,
  check (num_nonnulls(case_id, inventory_unit_id) = 1),
  check (end_at > start_at and decision_deadline >= end_at)
);
create unique index auctions_live_vehicle_uq on auction.auctions (vehicle_id) where status not in ('completed', 'no_sale', 'cancelled');
create index auctions_status_end_idx on auction.auctions (status, end_at);

-- Who may bid, frozen when the auction is scheduled (eligibility can change later; the snapshot explains why).
create table auction.auction_invitations (
  auction_id           uuid not null references auction.auctions (id),
  dealer_org_id        uuid not null references identity.organisations (id),
  eligibility_snapshot jsonb not null,
  invited_at           timestamptz not null default now(),
  primary key (auction_id, dealer_org_id)
);

create table auction.bids (
  id                uuid primary key default gen_random_uuid(),
  auction_id        uuid not null references auction.auctions (id),
  dealer_org_id     uuid not null references identity.organisations (id),
  placed_by_user_id uuid not null references identity.users (id),
  amount_paise      bigint not null check (amount_paise > 0 and amount_paise % 100000 = 0),
  placed_at         timestamptz not null default clock_timestamp(),
  status            text not null default 'active' check (status in ('active', 'outbid', 'won', 'lost', 'void')),
  idempotency_key   text,
  unique (auction_id, dealer_org_id, idempotency_key)
);
-- One current bid per dealer per auction; earlier ones stay as history.
create unique index bids_one_active_uq on auction.bids (auction_id, dealer_org_id) where status = 'active';
create index bids_rank_idx on auction.bids (auction_id, amount_paise desc, placed_at);
-- Amounts and times are immutable; only the status moves.
revoke update, delete on auction.bids from td_app;
grant update (status) on auction.bids to td_app;

create table auction.auction_results (
  id                   uuid primary key default gen_random_uuid(),
  auction_id           uuid not null references auction.auctions (id),
  winning_bid_id       uuid not null unique references auction.bids (id),
  dealer_org_id        uuid not null references identity.organisations (id),
  amount_paise         bigint not null,
  below_reserve        boolean not null,
  seller_decided_by    uuid not null references identity.users (id),
  seller_decided_at    timestamptz not null default now(),
  confirm_deadline     timestamptz not null,
  dealer_confirmed_at  timestamptz,
  dealer_confirmed_by  uuid references identity.users (id),
  status               text not null default 'awarded' check (status in ('awarded', 'completed', 'defaulted')),
  buyer_premium_paise  bigint not null,
  rule_snapshot        jsonb not null,
  payment_reference    text,
  completed_at         timestamptz,
  created_at           timestamptz not null default now(),
  version              int not null default 1
);
-- One live (non-defaulted) result per auction; a default lets the next bidder be offered.
create unique index auction_results_live_uq on auction.auction_results (auction_id) where status <> 'defaulted';

-- Aged Trust Drive stock can be disposed of through a dealer auction.
alter table inventory.inventory_units drop constraint inventory_units_status_check;
alter table inventory.inventory_units add constraint inventory_units_status_check
  check (status in ('received', 'refurbishing', 'ready', 'listed', 'reserved', 'in_auction', 'sold', 'closed'));

-- ---------------------------------------------------------------- routing rules v2: dealer auctions available
update acquisition.routing_rule_sets set active = false where active;
insert into acquisition.routing_rule_sets (version, active, rules)
select 2, true, jsonb_set(rules, '{dealer_auction}',
  '{"available": true, "min_overall_score": 4.0, "min_active_dealers": 2}'::jsonb)
from acquisition.routing_rule_sets where version = 1;

-- ---------------------------------------------------------------- permissions
insert into identity.permissions (code) values ('dealer.manage'), ('auction.manage'), ('auction.bid.place');

insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from (values
  ('ops', 'dealer.manage'), ('ops', 'auction.manage'),
  ('admin', 'dealer.manage'), ('admin', 'auction.manage'),
  ('dealer_member', 'auction.bid.place')
) as m(role_code, perm_code)
join identity.roles r on r.code = m.role_code
join identity.permissions p on p.code = m.perm_code;
