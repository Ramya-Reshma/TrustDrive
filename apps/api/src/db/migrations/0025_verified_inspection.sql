-- TrustDrive verified listings, phase 4: the inspector's side (ADR 0016).
--  * the spec's 10-item checklist as its own template ('verified'), answered Good / Average / Poor / Not verified
--  * inspections recorded in the web inspector portal (no phone, so no device)
--  * remarks the inspector writes for buyers, kept apart from private notes

-- ---------------------------------------------------------------- templates: tyre tread readings become a template choice
alter table inspection.checklist_templates add column tyre_readings_required boolean not null default true;

-- ---------------------------------------------------------------- inspections from the web portal
alter table inspection.inspections alter column device_id drop not null;
alter table inspection.inspections add column channel text not null default 'app' check (channel in ('app', 'web'));
alter table inspection.inspections add constraint inspections_device_for_app_ck check (channel = 'web' or device_id is not null);
-- Shown to buyers only after the admin's final approval; private notes stay in `notes`.
alter table inspection.inspections add column public_remarks text check (char_length(public_remarks) <= 1000);

-- ---------------------------------------------------------------- seed: 'verified' template v1
with t as (
  insert into inspection.checklist_templates (code, version, status, tyre_readings_required)
  values ('verified', 1, 'published', false)
  returning id
), s as (
  insert into inspection.checklist_sections (template_id, code, label, weight, position)
  select t.id, v.code, v.label, v.weight, v.pos from t, (values
    ('exteriors', 'Exterior and tyres', 1.0, 1),
    ('interiors', 'Interior', 1.0, 2),
    ('core', 'Engine and mechanicals', 1.5, 3),
    ('records', 'Odometer, documents and history', 1.0, 4),
    ('other', 'Other observations', 0.5, 5)
  ) as v(code, label, weight, pos)
  returning id, code, template_id
)
insert into inspection.checklist_items (template_id, section_id, code, label, input_type, required, weight, red_flag, requires_photo_on, position)
select s.template_id, s.id, i.code, i.label, 'condition', true, i.weight, false, i.photo::text[], i.pos
from s join (values
  ('exteriors', 'exterior_condition', 'Exterior condition', 1.0, '{major}', 1),
  ('interiors', 'interior_condition', 'Interior condition', 1.0, '{major}', 2),
  ('core', 'engine_condition', 'Engine condition', 1.5, '{major}', 3),
  ('exteriors', 'tyre_condition', 'Tyre condition', 1.0, '{major}', 4),
  ('records', 'odometer_reading', 'Odometer reading', 1.0, '{}', 5),
  ('records', 'document_verification', 'Document verification', 1.0, '{}', 6),
  ('records', 'ownership_verification', 'Ownership verification', 1.0, '{}', 7),
  ('records', 'accident_history', 'Accident history verification', 1.0, '{}', 8),
  ('core', 'mechanical_condition', 'Mechanical condition', 1.5, '{major}', 9),
  ('other', 'additional_observations', 'Additional observations', 0.5, '{}', 10)
) as i(section_code, code, label, weight, photo, pos) on i.section_code = s.code;

-- The inspector's own odometer photo is required; any number of further photos may be added as 'extra'.
insert into inspection.shot_requirements (template_id, code, label, required, position)
select t.id, v.code, v.label, v.req, v.pos
from inspection.checklist_templates t, (values
  ('odometer', 'Odometer close-up', true, 1),
  ('extra', 'Additional inspection photo', false, 2)
) as v(code, label, req, pos)
where t.code = 'verified' and t.version = 1;

-- Jobs already booked for a verified submission and not yet started use the new checklist.
update inspection.inspection_jobs j
set template_code = 'verified'
from acquisition.listing_submissions s
where s.inspection_job_id = j.id and j.status in ('unassigned', 'assigned')
  and not exists (select 1 from inspection.inspections i where i.job_id = j.id);
