-- Cars an inspector adds in the field (docs/plans/launch-partners.md, steps 3-4). The office approves each one; only then
-- does it become Trust Drive stock with a short condition report, ready for a dealer auction.
create table inventory.intake_cars (
  id                      uuid primary key,              -- made on the phone, so a retry on a weak network adds nothing twice
  inspector_id            uuid not null references identity.users (id),
  device_id               uuid not null references identity.staff_devices (id),
  status                  text not null default 'submitted' check (status in ('submitted', 'sent_back', 'approved', 'rejected')),
  registration_normalized text not null,
  model_id                uuid not null references vehicle.models (id),
  mfg_year                int not null check (mfg_year between 1980 and 2100),
  km                      int not null check (km between 0 and 2000000),
  fuel                    text not null,
  transmission            text not null,
  city_id                 uuid not null references vehicle.cities (id),
  condition               jsonb not null,                -- area code → ok | minor | major
  notes                   text check (char_length(notes) <= 1000),
  price_idea_paise        bigint check (price_idea_paise > 0),
  lat                     double precision,
  lng                     double precision,
  office_note             text,
  decided_by              uuid references identity.users (id),
  decided_at              timestamptz,
  purchase_price_paise    bigint check (purchase_price_paise > 0),
  vehicle_id              uuid references vehicle.vehicles (id),
  inventory_unit_id       uuid references inventory.inventory_units (id),
  submitted_at            timestamptz not null default now(),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  version                 int not null default 1,
  check (status <> 'approved' or (inventory_unit_id is not null and vehicle_id is not null and purchase_price_paise is not null and decided_by is not null))
);
-- The same car cannot wait in the queue twice.
create unique index intake_cars_open_registration_uq on inventory.intake_cars (registration_normalized) where status in ('submitted', 'sent_back');
create index intake_cars_inspector_idx on inventory.intake_cars (inspector_id, created_at desc);
create index intake_cars_status_idx on inventory.intake_cars (status, submitted_at);

create table inventory.intake_car_photos (
  intake_id   uuid not null references inventory.intake_cars (id),
  shot_code   text not null,
  media_id    uuid not null unique references media.media_objects (id),
  captured_at timestamptz not null,
  primary key (intake_id, shot_code)
);

-- The report behind an intake car is an ordinary inspection report, made from a five-question checklist.
alter table inspection.inspection_jobs drop constraint inspection_jobs_purpose_check;
alter table inspection.inspection_jobs add constraint inspection_jobs_purpose_check
  check (purpose in ('evaluation', 'certification', 'pickup_check', 'reinspection', 'intake'));

with t as (
  insert into inspection.checklist_templates (code, version, status, tyre_readings_required)
  values ('intake', 1, 'published', false)
  returning id
), s as (
  insert into inspection.checklist_sections (template_id, code, label, weight, position)
  select t.id, v.code, v.label, v.weight, v.pos from t, (values
    ('core', 'Engine and gearbox', 2.0, 1),
    ('exteriors', 'Body and paint', 1.0, 2),
    ('interiors', 'Inside the car', 1.0, 3),
    ('tyres', 'Tyres', 0.5, 4),
    ('supporting', 'AC, lights and electricals', 1.0, 5)
  ) as v(code, label, weight, pos)
  returning id, code, label, position, template_id
)
insert into inspection.checklist_items (template_id, section_id, code, label, input_type, required, weight, red_flag, requires_photo_on, position)
select s.template_id, s.id, s.code, s.label, 'condition', true, 2.0, false, '{}', s.position from s;

insert into inspection.shot_requirements (template_id, code, label, required, position)
select t.id, v.code, v.label, v.req, v.pos
from inspection.checklist_templates t, (values
  ('front', 'Front', true, 1),
  ('rear', 'Back', true, 2),
  ('left', 'Left side', true, 3),
  ('right', 'Right side', true, 4),
  ('dashboard', 'Dashboard', true, 5),
  ('odometer', 'Km reading', true, 6),
  ('engine_bay', 'Engine', true, 7),
  ('seats', 'Seats', false, 8),
  ('damage_1', 'Damage 1', false, 9),
  ('damage_2', 'Damage 2', false, 10),
  ('damage_3', 'Damage 3', false, 11)
) as v(code, label, req, pos)
where t.code = 'intake' and t.version = 1;
