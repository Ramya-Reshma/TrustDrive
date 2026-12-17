-- What buyers read on a car's page beyond the common columns: variant, ownership, insurance, specifications and features.
-- One details row per car (optional: a car without one still lists). Nothing here may identify the car or its owner.
create table vehicle.vehicle_details (
  vehicle_id          uuid primary key references vehicle.vehicles (id) on delete cascade,
  variant_name        text check (char_length(variant_name) between 1 and 80),
  mfg_month           int check (mfg_month between 1 and 12),
  registered_on       date,
  owner_number        int check (owner_number between 1 and 10),
  emission_norm       text check (char_length(emission_norm) <= 20),
  gearbox_type        text check (char_length(gearbox_type) <= 40),
  insurance_type      text check (insurance_type in ('comprehensive', 'third_party', 'zero_dep', 'expired')),
  insurance_valid_to  date,
  mileage_kmpl        numeric(5, 2) check (mileage_kmpl > 0),
  engine_cc           int check (engine_cc between 50 and 10000),
  power_bhp           numeric(6, 2) check (power_bhp > 0),
  torque_nm           numeric(6, 2) check (torque_nm > 0),
  seats               int check (seats between 1 and 12),
  boot_litres         int check (boot_litres >= 0),
  fuel_tank_litres    int check (fuel_tank_litres > 0),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table vehicle.vehicle_features (
  vehicle_id  uuid not null references vehicle.vehicles (id) on delete cascade,
  category    text not null check (category in ('safety', 'comfort', 'entertainment', 'exterior')),
  name        text not null check (char_length(name) between 2 and 80),
  -- Shown before "View all features" is pressed.
  is_top      boolean not null default false,
  position    int not null default 0,
  primary key (vehicle_id, category, name)
);
