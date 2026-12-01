-- Vehicle registry and catalog. See docs/architecture/05-data-model.md §3.3.

create table vehicle.cities (
  id     uuid primary key default gen_random_uuid(),
  name   text not null,
  slug   text not null unique,
  state  text not null,
  active boolean not null default true
);

create table vehicle.hubs (
  id       uuid primary key default gen_random_uuid(),
  city_id  uuid not null references vehicle.cities (id),
  name     text not null,
  address  text,
  capacity int,
  active   boolean not null default true
);
create index hubs_city_idx on vehicle.hubs (city_id);

create table vehicle.makes (
  id   uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique
);

create table vehicle.models (
  id        uuid primary key default gen_random_uuid(),
  make_id   uuid not null references vehicle.makes (id),
  name      text not null,
  slug      text not null,
  body_type text,
  unique (make_id, slug)
);

create table vehicle.variants (
  id                uuid primary key default gen_random_uuid(),
  model_id          uuid not null references vehicle.models (id),
  name              text not null,
  slug              text not null,
  fuel              text,
  transmission      text,
  engine_cc         int,
  launch_year       int,
  discontinued_year int,
  unique (model_id, slug)
);

-- One row per physical vehicle, ever. Workflows reference it; they never copy it.
create table vehicle.vehicles (
  id                      uuid primary key default gen_random_uuid(),
  vin_normalized          text,
  registration_normalized text,
  engine_number           text,
  make_id                 uuid references vehicle.makes (id),
  model_id                uuid references vehicle.models (id),
  variant_id              uuid references vehicle.variants (id),
  mfg_year                int check (mfg_year between 1980 and 2100),
  fuel                    text,
  transmission            text,
  color                   text,
  identity_status         text not null default 'unverified' check (identity_status in ('unverified', 'verified', 'mismatch')),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  version                 int not null default 1
);
create unique index vehicles_vin_uq on vehicle.vehicles (vin_normalized) where vin_normalized is not null;
create unique index vehicles_registration_uq on vehicle.vehicles (registration_normalized) where registration_normalized is not null;
create index vehicles_registration_trgm on vehicle.vehicles using gin (registration_normalized gin_trgm_ops);

create table vehicle.vehicle_documents (
  id                  uuid primary key default gen_random_uuid(),
  vehicle_id          uuid not null references vehicle.vehicles (id),
  type                text not null check (type in ('rc', 'insurance', 'puc', 'noc', 'form29', 'form30', 'service_record', 'invoice', 'other')),
  media_id            uuid not null references media.media_objects (id),
  doc_version         int not null default 1,
  valid_from          date,
  valid_to            date,
  verification_status text not null default 'pending' check (verification_status in ('pending', 'verified', 'rejected')),
  verified_by         uuid references identity.users (id),
  verified_at         timestamptz,
  created_at          timestamptz not null default now()
);
create index vehicle_documents_vehicle_idx on vehicle.vehicle_documents (vehicle_id, type);

-- Ownership periods never overlap for a vehicle (exclusion constraint).
create table vehicle.vehicle_ownerships (
  id                 uuid primary key default gen_random_uuid(),
  vehicle_id         uuid not null references vehicle.vehicles (id),
  owner_party_id     uuid not null references identity.parties (id),
  owner_serial       int,
  period             tstzrange not null,
  source             text not null check (source in ('manual', 'registration_lookup', 'purchase_order', 'sale_order', 'auction_result')),
  source_id          uuid,
  rto_transfer_status text not null default 'not_required' check (rto_transfer_status in ('not_required', 'pending', 'done')),
  created_at         timestamptz not null default now(),
  exclude using gist (vehicle_id with =, period with &&)
);

create table vehicle.vehicle_odometer_readings (
  id          uuid primary key default gen_random_uuid(),
  vehicle_id  uuid not null references vehicle.vehicles (id),
  km          int not null check (km >= 0),
  source      text not null check (source in ('inspection', 'seller', 'document', 'service')),
  source_id   uuid,
  recorded_at timestamptz not null default now(),
  anomaly     boolean not null default false
);
create index odometer_vehicle_idx on vehicle.vehicle_odometer_readings (vehicle_id, recorded_at);
revoke update, delete on vehicle.vehicle_odometer_readings from td_app;
create trigger odometer_append_only before update or delete on vehicle.vehicle_odometer_readings
  for each row execute function platform.forbid_mutation();

-- Seed: launch cities, sample hubs, popular makes/models (catalog data, editable by admins later).
insert into vehicle.cities (name, slug, state) values
  ('Bengaluru', 'bengaluru', 'Karnataka'),
  ('Hyderabad', 'hyderabad', 'Telangana'),
  ('Chennai', 'chennai', 'Tamil Nadu'),
  ('Pune', 'pune', 'Maharashtra'),
  ('Mumbai', 'mumbai', 'Maharashtra'),
  ('Delhi NCR', 'delhi-ncr', 'Delhi');

insert into vehicle.hubs (city_id, name, capacity)
select id, 'Bengaluru Hub 1', 120 from vehicle.cities where slug = 'bengaluru'
union all
select id, 'Bengaluru Hub 2', 80 from vehicle.cities where slug = 'bengaluru';

insert into vehicle.makes (name, slug) values
  ('Maruti Suzuki', 'maruti-suzuki'), ('Hyundai', 'hyundai'), ('Tata', 'tata'), ('Mahindra', 'mahindra'),
  ('Honda', 'honda'), ('Toyota', 'toyota'), ('Kia', 'kia'), ('Renault', 'renault'), ('Volkswagen', 'volkswagen'),
  ('Skoda', 'skoda');

insert into vehicle.models (make_id, name, slug, body_type)
select m.id, v.name, v.slug, v.body from (values
  ('maruti-suzuki', 'Swift', 'swift', 'hatchback'), ('maruti-suzuki', 'Baleno', 'baleno', 'hatchback'),
  ('maruti-suzuki', 'Dzire', 'dzire', 'sedan'), ('maruti-suzuki', 'Brezza', 'brezza', 'suv'),
  ('maruti-suzuki', 'Ertiga', 'ertiga', 'muv'), ('maruti-suzuki', 'Alto K10', 'alto-k10', 'hatchback'),
  ('hyundai', 'i20', 'i20', 'hatchback'), ('hyundai', 'Creta', 'creta', 'suv'), ('hyundai', 'Venue', 'venue', 'suv'),
  ('hyundai', 'Verna', 'verna', 'sedan'), ('hyundai', 'Grand i10 Nios', 'grand-i10-nios', 'hatchback'),
  ('tata', 'Nexon', 'nexon', 'suv'), ('tata', 'Punch', 'punch', 'suv'), ('tata', 'Tiago', 'tiago', 'hatchback'),
  ('tata', 'Altroz', 'altroz', 'hatchback'), ('tata', 'Harrier', 'harrier', 'suv'),
  ('mahindra', 'XUV700', 'xuv700', 'suv'), ('mahindra', 'Scorpio-N', 'scorpio-n', 'suv'), ('mahindra', 'Thar', 'thar', 'suv'),
  ('honda', 'City', 'city', 'sedan'), ('honda', 'Amaze', 'amaze', 'sedan'),
  ('toyota', 'Innova Crysta', 'innova-crysta', 'muv'), ('toyota', 'Glanza', 'glanza', 'hatchback'),
  ('kia', 'Seltos', 'seltos', 'suv'), ('kia', 'Sonet', 'sonet', 'suv'),
  ('renault', 'Kiger', 'kiger', 'suv'), ('renault', 'Kwid', 'kwid', 'hatchback'),
  ('volkswagen', 'Polo', 'polo', 'hatchback'), ('volkswagen', 'Taigun', 'taigun', 'suv'),
  ('skoda', 'Kushaq', 'kushaq', 'suv'), ('skoda', 'Slavia', 'slavia', 'sedan')
) as v(make_slug, name, slug, body)
join vehicle.makes m on m.slug = v.make_slug;
