-- Phase 4: certification inspections, retail listings, test drives, reservations, payments, sales.
-- See docs/architecture/03-lifecycle-and-routing.md §1.3/§8, 05-data-model.md §3.8–3.9, 07-finance.md §3.

-- ---------------------------------------------------------------- certification inspections for stock cars
alter table inspection.inspection_jobs add column inventory_unit_id uuid references inventory.inventory_units (id);
create unique index inspection_jobs_active_unit_uq on inspection.inspection_jobs (inventory_unit_id, purpose)
  where inventory_unit_id is not null and status not in ('approved', 'cancelled');

-- ---------------------------------------------------------------- one sales channel per vehicle
-- Any listing (or, later, auction) must hold this lock to be live: the database refuses a second one.
create table vehicle.vehicle_channel_locks (
  id          uuid primary key default gen_random_uuid(),
  vehicle_id  uuid not null references vehicle.vehicles (id),
  holder_type text not null check (holder_type in ('listing', 'auction')),
  holder_id   uuid not null,
  acquired_at timestamptz not null default now(),
  released_at timestamptz
);
create unique index vehicle_channel_locks_active_uq on vehicle.vehicle_channel_locks (vehicle_id) where released_at is null;

-- ---------------------------------------------------------------- listings
create schema if not exists listing;
grant usage on schema listing to td_app;
alter default privileges in schema listing grant select, insert, update, delete on tables to td_app;

create table listing.listings (
  id                   uuid primary key default gen_random_uuid(),
  listing_number       text not null unique,
  vehicle_id           uuid not null references vehicle.vehicles (id),
  channel              text not null default 'retail' check (channel in ('retail', 'owner', 'trade')),
  inventory_unit_id    uuid references inventory.inventory_units (id),
  inspection_report_id uuid not null references inspection.inspection_reports (id),
  city_id              uuid not null references vehicle.cities (id),
  hub_id               uuid references vehicle.hubs (id),
  slug                 text not null unique,
  title                text not null,
  highlights           text[] not null default '{}',
  status               text not null default 'draft' check (status in ('draft', 'published', 'reserved', 'sold', 'withdrawn')),
  plates_checked_by    uuid references identity.users (id),
  published_at         timestamptz,
  ended_at             timestamptz,
  end_reason           text,
  created_by           uuid not null references identity.users (id),
  created_at           timestamptz not null default now(),
  version              int not null default 1,
  check (channel <> 'retail' or inventory_unit_id is not null)
);
create unique index listings_live_vehicle_uq on listing.listings (vehicle_id) where status in ('draft', 'published', 'reserved');
create index listings_search_idx on listing.listings (status, city_id, published_at desc);

create table listing.listing_prices (
  id             uuid primary key default gen_random_uuid(),
  listing_id     uuid not null references listing.listings (id),
  price_paise    bigint not null check (price_paise > 0),
  effective_from timestamptz not null default now(),
  set_by         uuid not null references identity.users (id),
  reason         text
);
create index listing_prices_current_idx on listing.listing_prices (listing_id, effective_from desc);
revoke update, delete on listing.listing_prices from td_app;
create trigger listing_prices_append_only before update or delete on listing.listing_prices
  for each row execute function platform.forbid_mutation();

-- Photos copied to the public bucket at publish time (never the private originals).
create table listing.listing_media (
  listing_id      uuid not null references listing.listings (id),
  source_media_id uuid not null references media.media_objects (id),
  public_key      text not null,
  label           text,
  position        int not null,
  primary key (listing_id, source_media_id)
);

create table listing.wishlists (
  user_id    uuid not null references identity.users (id),
  listing_id uuid not null references listing.listings (id),
  created_at timestamptz not null default now(),
  primary key (user_id, listing_id)
);

create table listing.enquiries (
  id         uuid primary key default gen_random_uuid(),
  listing_id uuid not null references listing.listings (id),
  user_id    uuid not null references identity.users (id),
  message    text not null,
  status     text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- commerce
create schema if not exists commerce;
grant usage on schema commerce to td_app;
alter default privileges in schema commerce grant select, insert, update, delete on tables to td_app;

create table commerce.test_drives (
  id               uuid primary key default gen_random_uuid(),
  listing_id       uuid not null references listing.listings (id),
  vehicle_id       uuid not null references vehicle.vehicles (id),
  customer_user_id uuid not null references identity.users (id),
  type             text not null default 'hub' check (type in ('hub', 'home')),
  hub_id           uuid references vehicle.hubs (id),
  slot             tstzrange not null,
  status           text not null default 'requested' check (status in ('requested', 'confirmed', 'completed', 'no_show', 'cancelled')),
  cancel_reason    text,
  created_at       timestamptz not null default now(),
  version          int not null default 1,
  -- The same car cannot be booked twice for overlapping time.
  exclude using gist (vehicle_id with =, slot with &&) where (status in ('requested', 'confirmed'))
);
create index test_drives_customer_idx on commerce.test_drives (customer_user_id, created_at desc);
create index test_drives_slot_idx on commerce.test_drives (status, lower(slot));

create table commerce.reservations (
  id                   uuid primary key default gen_random_uuid(),
  reservation_number   text not null unique,
  listing_id           uuid not null references listing.listings (id),
  vehicle_id           uuid not null references vehicle.vehicles (id),
  customer_user_id     uuid not null references identity.users (id),
  price_snapshot_paise bigint not null check (price_snapshot_paise > 0),
  listing_price_id     uuid not null references listing.listing_prices (id),
  deposit_paise        bigint not null check (deposit_paise > 0),
  hold_expires_at      timestamptz not null,
  status               text not null default 'pending_payment' check (status in (
                         'pending_payment', 'confirmed', 'converted', 'cancelled', 'expired', 'refunded')),
  cancel_reason        text,
  created_at           timestamptz not null default now(),
  version              int not null default 1
);
-- Core invariant: at most one live reservation per listing.
create unique index reservations_live_listing_uq on commerce.reservations (listing_id) where status in ('pending_payment', 'confirmed');
create index reservations_customer_idx on commerce.reservations (customer_user_id, created_at desc);
create index reservations_hold_idx on commerce.reservations (hold_expires_at) where status = 'pending_payment';

create table commerce.sale_orders (
  id                 uuid primary key default gen_random_uuid(),
  so_number          text not null unique,
  listing_id         uuid not null references listing.listings (id),
  reservation_id     uuid unique references commerce.reservations (id),
  vehicle_id         uuid not null references vehicle.vehicles (id),
  inventory_unit_id  uuid not null references inventory.inventory_units (id),
  buyer_user_id      uuid not null references identity.users (id),
  buyer_party_id     uuid not null references identity.parties (id),
  agreed_price_paise bigint not null check (agreed_price_paise > 0),
  status             text not null default 'payment_pending' check (status in ('payment_pending', 'paid', 'delivered', 'cancelled')),
  delivered_at       timestamptz,
  delivery_km        int,
  created_by         uuid not null references identity.users (id),
  created_at         timestamptz not null default now(),
  version            int not null default 1
);
create unique index sale_orders_live_vehicle_uq on commerce.sale_orders (vehicle_id) where status <> 'cancelled';

create table commerce.payments (
  id                  uuid primary key default gen_random_uuid(),
  payment_number      text not null unique,
  purpose             text not null check (purpose in ('reservation_deposit', 'sale_payment')),
  reservation_id      uuid references commerce.reservations (id),
  sale_order_id       uuid references commerce.sale_orders (id),
  payer_user_id       uuid not null references identity.users (id),
  amount_paise        bigint not null check (amount_paise > 0),
  provider            text not null check (provider in ('razorpay', 'simulated', 'bank_transfer')),
  provider_order_id   text unique,
  provider_payment_id text unique,
  status              text not null default 'created' check (status in ('created', 'captured', 'failed', 'refunded')),
  captured_at         timestamptz,
  recorded_by         uuid references identity.users (id),
  journal_entry_id    uuid references finance.journal_entries (id),
  created_at          timestamptz not null default now(),
  version             int not null default 1,
  check (num_nonnulls(reservation_id, sale_order_id) >= 1)
);
-- One open provider order per reservation (no duplicate checkouts).
create unique index payments_open_reservation_uq on commerce.payments (reservation_id) where status = 'created';
create index payments_reconcile_idx on commerce.payments (status, created_at) where status = 'created';

create table commerce.refunds (
  id                 uuid primary key default gen_random_uuid(),
  refund_number      text not null unique,
  payment_id         uuid not null references commerce.payments (id),
  amount_paise       bigint not null check (amount_paise > 0),
  reason             text not null,
  provider_refund_id text unique,
  status             text not null default 'requested' check (status in ('requested', 'processed', 'failed')),
  attempts           int not null default 0,
  last_error         text,
  requested_by       uuid references identity.users (id),
  journal_entry_id   uuid references finance.journal_entries (id),
  created_at         timestamptz not null default now(),
  processed_at       timestamptz,
  version            int not null default 1
);
create unique index refunds_one_per_payment_uq on commerce.refunds (payment_id) where status <> 'failed';

-- ---------------------------------------------------------------- permissions
insert into identity.permissions (code) values
  ('listing.manage'), ('listing.price.manage'), ('commerce.test_drive.manage'), ('commerce.sale.manage'), ('commerce.payment.record');

insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from (values
  ('ops', 'listing.manage'), ('ops', 'commerce.test_drive.manage'), ('ops', 'commerce.sale.manage'),
  ('pricing_manager', 'listing.price.manage'), ('pricing_manager', 'listing.manage'),
  ('admin', 'listing.manage'), ('admin', 'listing.price.manage'), ('admin', 'commerce.test_drive.manage'),
  ('admin', 'commerce.sale.manage'),
  ('finance', 'commerce.payment.record')
) as m(role_code, perm_code)
join identity.roles r on r.code = m.role_code
join identity.permissions p on p.code = m.perm_code;
