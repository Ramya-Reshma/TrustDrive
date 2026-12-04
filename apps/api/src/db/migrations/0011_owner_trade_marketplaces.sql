-- Phase 6: owner listings (Route 3) and the dealer trade marketplace (Route 4).
-- See docs/architecture/03-lifecycle-and-routing.md §6–7 and §9, ADR 0006.

-- ---------------------------------------------------------------- listings: channels, audience, expiry
alter table listing.listings add column audience        text not null default 'public' check (audience in ('public', 'dealers'));
alter table listing.listings add column seller_party_id uuid references identity.parties (id);
alter table listing.listings add column case_id         uuid references acquisition.acquisition_cases (id);
alter table listing.listings add column expires_at      timestamptz;

alter table listing.listings drop constraint listings_status_check;
alter table listing.listings add constraint listings_status_check
  check (status in ('draft', 'published', 'reserved', 'sold', 'withdrawn', 'expired'));
-- Owner listings belong to a seller's case; trade listings are a seller's case or our stock, dealers only.
alter table listing.listings add constraint listings_owner_ck
  check (channel <> 'owner' or (case_id is not null and seller_party_id is not null and inventory_unit_id is null));
alter table listing.listings add constraint listings_trade_ck
  check (channel <> 'trade' or num_nonnulls(case_id, inventory_unit_id) = 1);
alter table listing.listings add constraint listings_audience_ck
  check ((channel = 'trade') = (audience = 'dealers'));
create index listings_expiry_idx on listing.listings (expires_at) where status = 'published' and expires_at is not null;

-- The seller's acceptance of the listing agreement (fee, duration, no buyer money through Trust Drive).
create table listing.listing_agreements (
  id            uuid primary key default gen_random_uuid(),
  listing_id    uuid not null unique references listing.listings (id),
  terms_version text not null,
  fee_rule_id   uuid not null references finance.commission_rules (id),
  fee_snapshot  jsonb not null,
  accepted_by   uuid not null references identity.users (id),
  accepted_at   timestamptz not null default now(),
  challenge_id  uuid not null,
  ip            text,
  user_agent    text
);
revoke update, delete on listing.listing_agreements from td_app;
create trigger listing_agreements_append_only before update or delete on listing.listing_agreements
  for each row execute function platform.forbid_mutation();

-- A dealer's "buy now" on a trade listing (step-up OTP), completed at handover.
create table listing.trade_purchases (
  id                  uuid primary key default gen_random_uuid(),
  purchase_number     text not null unique,
  listing_id          uuid not null references listing.listings (id),
  dealer_org_id       uuid not null references identity.organisations (id),
  placed_by_user_id   uuid not null references identity.users (id),
  price_paise         bigint not null check (price_paise > 0),
  buyer_premium_paise bigint not null check (buyer_premium_paise >= 0),
  rule_snapshot       jsonb not null,
  status              text not null default 'committed' check (status in ('committed', 'completed', 'cancelled')),
  payment_reference   text,
  cancel_reason       text,
  completed_at        timestamptz,
  created_at          timestamptz not null default now(),
  version             int not null default 1
);
create unique index trade_purchases_live_uq on listing.trade_purchases (listing_id) where status <> 'cancelled';

-- An owner listing sold to a buyer the seller found through Trust Drive (no buyer money through us).
create table listing.owner_sales (
  id                uuid primary key default gen_random_uuid(),
  listing_id        uuid not null unique references listing.listings (id),
  buyer_party_id    uuid not null references identity.parties (id),
  sale_price_paise  bigint not null check (sale_price_paise > 0),
  success_fee_paise bigint not null check (success_fee_paise >= 0),
  rule_snapshot     jsonb not null,
  transfer_media_id uuid references media.media_objects (id),
  recorded_by       uuid not null references identity.users (id),
  created_at        timestamptz not null default now()
);
revoke update, delete on listing.owner_sales from td_app;

-- Ownership can move through an owner sale or a trade purchase.
alter table vehicle.vehicle_ownerships drop constraint vehicle_ownerships_source_check;
alter table vehicle.vehicle_ownerships add constraint vehicle_ownerships_source_check
  check (source in ('manual', 'registration_lookup', 'purchase_order', 'sale_order', 'auction_result', 'owner_sale', 'trade_purchase'));

-- ---------------------------------------------------------------- commission rules for Routes 3 and 4
alter table finance.commission_postings drop constraint commission_postings_source_type_check;
alter table finance.commission_postings add constraint commission_postings_source_type_check
  check (source_type in ('auction_result', 'sale_order', 'trade', 'trade_purchase', 'owner_sale'));

insert into finance.commission_rules (code, version, route, payer_side, basis, rate_bps, min_paise, max_paise, gst_rate_bps) values
  -- Owner listing success fee paid by the seller: 2%, min ₹5,000, max ₹15,000.
  ('owner_success_fee', 1, 'owner_listing', 'seller', 'percent', 200, 500000, 1500000, 1800);
insert into finance.commission_rules (code, version, route, payer_side, basis, slabs, max_paise, gst_rate_bps)
select 'trade_buyer_premium', 1, 'trade_listing', 'buyer', 'slab', slabs, max_paise, gst_rate_bps
from finance.commission_rules where code = 'auction_buyer_premium' and version = 1;

-- ---------------------------------------------------------------- routing rules v3: owner and trade listings available
update acquisition.routing_rule_sets set active = false where active;
insert into acquisition.routing_rule_sets (version, active, rules)
select 3, true,
       jsonb_set(jsonb_set(rules,
         '{owner_listing}', '{"available": true, "min_overall_score": 6.0}'::jsonb),
         '{trade_listing}', '{"available": true, "min_active_dealers": 1}'::jsonb)
from acquisition.routing_rule_sets where version = 2;

-- ---------------------------------------------------------------- permissions
insert into identity.permissions (code) values ('trade.buy');
insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from identity.roles r, identity.permissions p where r.code = 'dealer_member' and p.code = 'trade.buy';
