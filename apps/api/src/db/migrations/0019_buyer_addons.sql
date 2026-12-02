-- Buyer add-ons: extended warranty, roadside assistance, service packs. See ADR 0014.

create table commerce.addon_products (
  id                     uuid primary key default gen_random_uuid(),
  code                   text not null unique,
  kind                   text not null check (kind in ('warranty', 'rsa', 'service_pack')),
  name                   text not null,
  description            text not null,
  price_paise            bigint not null check (price_paise > 0),
  -- What the partner who fulfils it charges us (booked as a payable at delivery).
  cost_paise             bigint not null default 0 check (cost_paise >= 0),
  provider_name          text not null,
  term_months            int not null check (term_months between 1 and 60),
  max_vehicle_age_years  int check (max_vehicle_age_years > 0),
  max_km                 int check (max_km > 0),
  active                 boolean not null default true,
  updated_by             uuid references identity.users (id),
  updated_at             timestamptz not null default now(),
  version                int not null default 1
);

create table commerce.sale_order_items (
  id                 uuid primary key default gen_random_uuid(),
  sale_order_id      uuid not null references commerce.sale_orders (id),
  addon_id           uuid not null references commerce.addon_products (id),
  kind               text not null,
  name               text not null,
  price_paise        bigint not null check (price_paise > 0),
  cost_paise         bigint not null default 0,
  provider_name      text not null,
  term_months        int not null,
  status             text not null default 'active' check (status in ('active', 'removed')),
  certificate_number text unique,
  starts_on          date,
  ends_on            date,
  added_by           uuid not null references identity.users (id),
  removed_by         uuid references identity.users (id),
  created_at         timestamptz not null default now(),
  removed_at         timestamptz
);
create unique index sale_order_items_one_per_addon_uq on commerce.sale_order_items (sale_order_id, addon_id) where status = 'active';

-- Kept on the order so balance checks stay one query.
alter table commerce.sale_orders add column addons_paise bigint not null default 0 check (addons_paise >= 0);

insert into finance.ledger_accounts (code, name, type, normal_side) values ('5600', 'Cost of add-ons (partner fees)', 'expense', 'debit');

insert into identity.permissions (code) values ('addon.manage');
insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from identity.roles r, identity.permissions p
where p.code = 'addon.manage' and r.code in ('admin', 'pricing_manager');

insert into commerce.addon_products (code, kind, name, description, price_paise, cost_paise, provider_name, term_months, max_vehicle_age_years, max_km) values
  ('warranty_12', 'warranty', 'Extended warranty, 1 year', 'Engine, gearbox and electricals up to ₹1,00,000 per claim, at partner workshops across India.', 1499900, 900000, 'Partner warranty company', 12, 7, 100000),
  ('rsa_12', 'rsa', 'Roadside assistance, 1 year', 'Towing, flat tyre, battery jump-start and fuel delivery, 24×7.', 199900, 90000, 'Partner roadside assistance', 12, null, null),
  ('service_2', 'service_pack', 'Service pack, 2 services', 'Two periodic services with oil, filters and a 40-point check, within 12 months.', 699900, 450000, 'Partner service network', 12, 10, 150000);
