-- Inspection & QC (Phase 2). See docs/architecture/04-inspection-qc-offline.md and 05-data-model.md §3.6.

create schema if not exists inspection;
grant usage on schema inspection to td_app;
alter default privileges in schema inspection grant select, insert, update, delete on tables to td_app;

-- ---------------------------------------------------------------- templates (versioned)
create table inspection.checklist_templates (
  id         uuid primary key default gen_random_uuid(),
  code       text not null,
  version    int not null,
  status     text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  created_at timestamptz not null default now(),
  unique (code, version)
);
-- At most one published version per template code.
create unique index checklist_templates_published_uq on inspection.checklist_templates (code) where status = 'published';

create table inspection.checklist_sections (
  id          uuid primary key default gen_random_uuid(),
  template_id uuid not null references inspection.checklist_templates (id),
  code        text not null,
  label       text not null,
  weight      numeric(4, 2) not null default 1,
  position    int not null,
  unique (template_id, code)
);

create table inspection.checklist_items (
  id                uuid primary key default gen_random_uuid(),
  template_id       uuid not null references inspection.checklist_templates (id),
  section_id        uuid not null references inspection.checklist_sections (id),
  code              text not null,
  label             text not null,
  -- condition: ok/minor/major/na · flag: yes/no red-flag question · number · text
  input_type        text not null check (input_type in ('condition', 'flag', 'number', 'text')),
  required          boolean not null default true,
  weight            numeric(4, 2) not null default 1,
  red_flag          boolean not null default false,
  requires_photo_on text[] not null default '{}',   -- severities that require a close-up photo
  position          int not null,
  unique (template_id, code)
);

create table inspection.shot_requirements (
  id          uuid primary key default gen_random_uuid(),
  template_id uuid not null references inspection.checklist_templates (id),
  code        text not null,
  label       text not null,
  required    boolean not null default true,
  position    int not null,
  unique (template_id, code)
);

-- ---------------------------------------------------------------- jobs
create table inspection.inspection_jobs (
  id              uuid primary key default gen_random_uuid(),
  job_number      text not null unique,
  purpose         text not null check (purpose in ('evaluation', 'certification', 'pickup_check', 'reinspection')),
  vehicle_id      uuid not null references vehicle.vehicles (id),
  case_id         uuid references acquisition.acquisition_cases (id),
  city_id         uuid not null references vehicle.cities (id),
  template_code   text not null default 'standard',
  address         text not null,
  scheduled_start timestamptz not null,
  scheduled_end   timestamptz not null,
  assignee_id     uuid references identity.users (id),
  status          text not null default 'unassigned' check (status in (
                    'unassigned', 'assigned', 'in_progress', 'submitted', 'approved', 'cancelled')),
  lock_device_id  uuid references identity.staff_devices (id),
  lock_expires_at timestamptz,
  cancel_reason   text,
  created_by      uuid references identity.users (id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  version         int not null default 1,
  check (scheduled_end > scheduled_start)
);
-- One active job per case and purpose.
create unique index inspection_jobs_active_case_uq on inspection.inspection_jobs (case_id, purpose)
  where case_id is not null and status not in ('approved', 'cancelled');
create index inspection_jobs_assignee_idx on inspection.inspection_jobs (assignee_id, status);
create index inspection_jobs_queue_idx on inspection.inspection_jobs (status, city_id, scheduled_start);

-- ---------------------------------------------------------------- inspections (one attempt; id generated on the device)
create table inspection.inspections (
  id                       uuid primary key,
  job_id                   uuid not null references inspection.inspection_jobs (id),
  template_id              uuid not null references inspection.checklist_templates (id),
  inspector_id             uuid not null references identity.users (id),
  device_id                uuid not null references identity.staff_devices (id),
  status                   text not null default 'in_progress' check (status in (
                             'in_progress', 'submitted_pending_media', 'submitted', 'in_qc',
                             'reshoot_requested', 'approved', 'rejected')),
  started_at               timestamptz not null,               -- device clock
  received_at              timestamptz not null default now(), -- server clock
  device_submitted_at      timestamptz,
  submitted_at             timestamptz,                        -- server clock
  checkin_at               timestamptz,
  checkin_lat              double precision,
  checkin_lng              double precision,
  checkin_accuracy_m       double precision,
  registration_seen        text,
  vin_entered              text,
  odometer_km              int check (odometer_km >= 0),
  test_drive_skipped_reason text,
  notes                    text,
  flags                    text[] not null default '{}',
  qc_lease_user_id         uuid references identity.users (id),
  qc_lease_expires_at      timestamptz,
  version                  int not null default 1
);
-- One live attempt per job.
create unique index inspections_live_job_uq on inspection.inspections (job_id) where status <> 'rejected';
create index inspections_qc_queue_idx on inspection.inspections (status, submitted_at);

create table inspection.inspection_answers (
  id                uuid primary key,
  inspection_id     uuid not null references inspection.inspections (id),
  item_id           uuid not null references inspection.checklist_items (id),
  severity          text check (severity in ('ok', 'minor', 'major', 'na')),
  value             jsonb,
  note              text,
  device_updated_at timestamptz not null,
  updated_at        timestamptz not null default now(),
  unique (inspection_id, item_id)
);

create table inspection.damage_marks (
  id                    uuid primary key,
  inspection_id         uuid not null references inspection.inspections (id),
  panel_code            text not null,
  x                     numeric(5, 4) check (x between 0 and 1),
  y                     numeric(5, 4) check (y between 0 and 1),
  damage_type           text not null check (damage_type in ('scratch', 'dent', 'crack', 'rust', 'repaint', 'missing', 'other')),
  severity              int not null check (severity between 1 and 3),
  repair_estimate_paise bigint check (repair_estimate_paise >= 0),
  note                  text,
  deleted               boolean not null default false,
  device_updated_at     timestamptz not null
);
create index damage_marks_inspection_idx on inspection.damage_marks (inspection_id);

create table inspection.tyre_readings (
  inspection_id uuid not null references inspection.inspections (id),
  position      text not null check (position in ('fl', 'fr', 'rl', 'rr', 'spare')),
  tread_mm      numeric(3, 1) not null check (tread_mm between 0 and 20),
  brand         text,
  dot_week_year text,
  condition     text,
  primary key (inspection_id, position)
);

create table inspection.obd_codes (
  id            uuid primary key,
  inspection_id uuid not null references inspection.inspections (id),
  code          text not null,
  description   text,
  status        text not null default 'stored' check (status in ('stored', 'pending', 'permanent'))
);

create table inspection.inspection_media (
  id             uuid primary key default gen_random_uuid(),
  inspection_id  uuid not null references inspection.inspections (id),
  media_id       uuid not null unique references media.media_objects (id),
  shot_code      text,
  item_code      text,
  damage_mark_id uuid references inspection.damage_marks (id),
  captured_at    timestamptz not null,
  lat            double precision,
  lng            double precision,
  created_at     timestamptz not null default now(),
  check (num_nonnulls(shot_code, item_code, damage_mark_id) = 1)
);
create index inspection_media_inspection_idx on inspection.inspection_media (inspection_id);

-- ---------------------------------------------------------------- QC
create table inspection.qc_reviews (
  id            uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references inspection.inspections (id),
  reviewer_id   uuid not null references identity.users (id),
  outcome       text not null check (outcome in ('approved', 'reshoot', 'rejected')),
  notes         text,
  created_at    timestamptz not null default now()
);

create table inspection.qc_findings (
  id             uuid primary key default gen_random_uuid(),
  qc_review_id   uuid not null references inspection.qc_reviews (id),
  inspection_id  uuid not null references inspection.inspections (id),
  target_type    text not null check (target_type in ('shot', 'item', 'damage')),
  target_ref     text not null,
  finding        text not null check (finding in ('reshoot', 'adjust')),
  reason_code    text not null,
  original_value jsonb,
  adjusted_value jsonb,
  resolved_at    timestamptz
);
create index qc_findings_open_idx on inspection.qc_findings (inspection_id) where resolved_at is null;

-- ---------------------------------------------------------------- reports (generated, immutable, versioned per vehicle)
create table inspection.inspection_reports (
  id              uuid primary key default gen_random_uuid(),
  vehicle_id      uuid not null references vehicle.vehicles (id),
  inspection_id   uuid not null unique references inspection.inspections (id),
  job_id          uuid not null references inspection.inspection_jobs (id),
  case_id         uuid references acquisition.acquisition_cases (id),
  version         int not null,
  overall_score   numeric(3, 1) not null,
  section_scores  jsonb not null,
  red_flags       text[] not null default '{}',
  retail_eligible boolean not null,
  public_payload  jsonb not null,
  internal_payload jsonb not null,
  generated_at    timestamptz not null default now(),
  superseded_by   uuid references inspection.inspection_reports (id),
  unique (vehicle_id, version)
);
revoke update, delete on inspection.inspection_reports from td_app;
grant update (superseded_by) on inspection.inspection_reports to td_app;
revoke update, delete on inspection.qc_reviews from td_app;
create trigger qc_reviews_append_only before update or delete on inspection.qc_reviews
  for each row execute function platform.forbid_mutation();

-- Field data that arrived for a job the device no longer holds (never discarded; ops resolves it).
create table inspection.inspection_quarantine (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid,
  inspection_id uuid,
  user_id       uuid not null references identity.users (id),
  device_id     uuid,
  mutation      jsonb not null,
  reason        text not null,
  created_at    timestamptz not null default now(),
  resolved_by   uuid references identity.users (id),
  resolution    text,
  resolved_at   timestamptz
);

-- ---------------------------------------------------------------- permissions
insert into identity.permissions (code) values
  ('inspection.job.read'), ('inspection.job.manage'), ('inspection.perform'), ('inspection.qc.review');

insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from (values
  ('inspector', 'inspection.perform'), ('senior_inspector', 'inspection.perform'),
  ('qc_reviewer', 'inspection.job.read'), ('qc_reviewer', 'inspection.qc.review'),
  ('qc_lead', 'inspection.job.read'), ('qc_lead', 'inspection.qc.review'), ('qc_lead', 'inspection.job.manage'),
  ('ops', 'inspection.job.read'), ('ops', 'inspection.job.manage'),
  ('pricing_manager', 'inspection.job.read'),
  ('admin', 'inspection.job.read'), ('admin', 'inspection.job.manage'), ('admin', 'inspection.qc.review')
) as m(role_code, perm_code)
join identity.roles r on r.code = m.role_code
join identity.permissions p on p.code = m.perm_code;

-- ---------------------------------------------------------------- seed: 'standard' template v1
with t as (
  insert into inspection.checklist_templates (code, version, status) values ('standard', 1, 'published') returning id
), s as (
  insert into inspection.checklist_sections (template_id, code, label, weight, position)
  select t.id, v.code, v.label, v.weight, v.pos from t, (values
    ('core', 'Engine, transmission & chassis', 1.5, 1),
    ('supporting', 'Fuel, ignition, battery & cooling', 1.0, 2),
    ('interiors', 'Interiors & AC', 1.0, 3),
    ('exteriors', 'Exteriors & lights', 1.0, 4),
    ('wear', 'Brakes, clutch & suspension', 1.0, 5),
    ('test_drive', 'Test drive', 1.0, 6)
  ) as v(code, label, weight, pos)
  returning id, code, template_id
)
insert into inspection.checklist_items (template_id, section_id, code, label, input_type, required, weight, red_flag, requires_photo_on, position)
select s.template_id, s.id, i.code, i.label, i.input_type, i.required, i.weight, i.red_flag, i.photo::text[], i.pos
from s join (values
  ('core', 'engine_condition', 'Engine condition and noise', 'condition', true, 1.5, false, '{major}', 1),
  ('core', 'engine_oil_leak', 'Engine oil leakage', 'condition', true, 1.0, false, '{minor,major}', 2),
  ('core', 'transmission', 'Gearbox operation', 'condition', true, 1.5, false, '{major}', 3),
  ('core', 'chassis', 'Chassis and structure', 'condition', true, 1.5, false, '{minor,major}', 4),
  ('core', 'flood_damage', 'Signs of flood damage', 'flag', true, 1.0, true, '{}', 5),
  ('core', 'structural_damage', 'Structural / accident damage', 'flag', true, 1.0, true, '{}', 6),
  ('core', 'odometer_tampered', 'Odometer tampering suspected', 'flag', true, 1.0, true, '{}', 7),
  ('supporting', 'battery', 'Battery health', 'condition', true, 1.0, false, '{}', 1),
  ('supporting', 'cooling', 'Cooling system / radiator', 'condition', true, 1.0, false, '{major}', 2),
  ('supporting', 'fuel_system', 'Fuel system', 'condition', true, 1.0, false, '{major}', 3),
  ('supporting', 'warning_lights', 'Dashboard warning lights', 'condition', true, 1.0, false, '{minor,major}', 4),
  ('interiors', 'ac_cooling', 'AC cooling', 'condition', true, 1.0, false, '{}', 1),
  ('interiors', 'seats', 'Seats and upholstery', 'condition', true, 1.0, false, '{major}', 2),
  ('interiors', 'infotainment', 'Infotainment / audio', 'condition', false, 0.5, false, '{}', 3),
  ('interiors', 'power_windows', 'Power windows and locks', 'condition', true, 1.0, false, '{}', 4),
  ('exteriors', 'body_panels', 'Body panels', 'condition', true, 1.0, false, '{minor,major}', 1),
  ('exteriors', 'glass', 'Windshield and glass', 'condition', true, 1.0, false, '{minor,major}', 2),
  ('exteriors', 'lights', 'Head / tail lights', 'condition', true, 1.0, false, '{major}', 3),
  ('exteriors', 'mirrors', 'Mirrors', 'condition', false, 0.5, false, '{}', 4),
  ('wear', 'brakes', 'Brakes', 'condition', true, 1.5, false, '{}', 1),
  ('wear', 'clutch', 'Clutch', 'condition', true, 1.0, false, '{}', 2),
  ('wear', 'suspension', 'Suspension', 'condition', true, 1.0, false, '{}', 3),
  ('test_drive', 'steering', 'Steering', 'condition', false, 1.0, false, '{}', 1),
  ('test_drive', 'braking_drive', 'Braking on road', 'condition', false, 1.0, false, '{}', 2),
  ('test_drive', 'gear_shift', 'Gear shifts while driving', 'condition', false, 1.0, false, '{}', 3),
  ('test_drive', 'noises', 'Unusual noises', 'condition', false, 1.0, false, '{}', 4)
) as i(section_code, code, label, input_type, required, weight, red_flag, photo, pos) on i.section_code = s.code;

insert into inspection.shot_requirements (template_id, code, label, required, position)
select t.id, v.code, v.label, v.req, v.pos
from inspection.checklist_templates t, (values
  ('front', 'Front', true, 1), ('front_left', 'Front left 45°', true, 2), ('left', 'Left side', true, 3),
  ('rear_left', 'Rear left 45°', true, 4), ('rear', 'Rear', true, 5), ('rear_right', 'Rear right 45°', true, 6),
  ('right', 'Right side', true, 7), ('front_right', 'Front right 45°', true, 8), ('roof', 'Roof', false, 9),
  ('dashboard', 'Dashboard', true, 10), ('odometer', 'Odometer close-up', true, 11), ('front_seats', 'Front seats', true, 12),
  ('rear_seats', 'Rear seats', true, 13), ('boot', 'Boot', true, 14), ('engine_bay', 'Engine bay', true, 15),
  ('tyre_fl', 'Tyre front left', true, 16), ('tyre_fr', 'Tyre front right', true, 17), ('tyre_rl', 'Tyre rear left', true, 18),
  ('tyre_rr', 'Tyre rear right', true, 19), ('spare', 'Spare tyre', false, 20), ('keys', 'Keys', false, 21),
  ('vin_plate', 'Chassis / VIN plate', true, 22), ('reg_plate', 'Registration plate', true, 23)
) as v(code, label, req, pos)
where t.code = 'standard' and t.version = 1;
