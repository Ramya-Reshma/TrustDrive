-- Groundwork for more vehicle categories (docs/architecture/12-vehicle-categories.md). Only passenger cars exist:
-- everything already stored, and everything new, is `passenger` unless said otherwise.
create table vehicle.categories (
  code       text primary key,
  label_en   text not null,
  label_ta   text not null,
  usage_unit text not null check (usage_unit in ('km', 'hours')),
  enabled    boolean not null default false
);
insert into vehicle.categories (code, label_en, label_ta, usage_unit, enabled) values ('passenger', 'Cars', 'கார்கள்', 'km', true);

alter table vehicle.vehicles                add column category_code text not null default 'passenger' references vehicle.categories (code);
alter table vehicle.models                  add column category_code text not null default 'passenger' references vehicle.categories (code);
alter table inspection.checklist_templates  add column category_code text not null default 'passenger' references vehicle.categories (code);
alter table acquisition.routing_rule_sets   add column category_code text not null default 'passenger' references vehicle.categories (code);
alter table finance.commission_rules        add column category_code text not null default 'passenger' references vehicle.categories (code);
alter table listing.listings                add column category_code text not null default 'passenger' references vehicle.categories (code);

-- What a category records beyond the common columns; values live in vehicles.specs.
create table vehicle.attribute_definitions (
  id            uuid primary key default gen_random_uuid(),
  category_code text not null references vehicle.categories (code),
  code          text not null,
  label_en      text not null,
  label_ta      text not null,
  type          text not null check (type in ('number', 'choice', 'boolean', 'text')),
  unit          text,
  min           numeric,
  max           numeric,
  options       text[],
  required      boolean not null default false,
  searchable    boolean not null default false,
  is_filter     boolean not null default false,
  on_card       boolean not null default false,
  on_report     boolean not null default false,
  version       int not null default 1,
  unique (category_code, code, version)
);
insert into vehicle.attribute_definitions (category_code, code, label_en, label_ta, type, unit, min, max, options) values
  ('passenger', 'body_type', 'Body type', 'வாகன வகை', 'choice', null, null, null, '{hatchback,sedan,suv,muv,coupe,convertible}'),
  ('passenger', 'seats', 'Seats', 'இருக்கைகள்', 'number', null, 1, 12, null),
  ('passenger', 'engine_cc', 'Engine size', 'என்ஜின் அளவு', 'number', 'cc', 50, 10000, null);

alter table vehicle.vehicles add column specs jsonb not null default '{}';
alter table vehicle.vehicles add column specs_version int not null default 1;
alter table vehicle.vehicle_odometer_readings add column unit text not null default 'km' check (unit in ('km', 'hours'));

-- Which tyres an inspection template has, instead of a fixed car layout.
create table inspection.template_tyre_positions (
  template_id uuid not null references inspection.checklist_templates (id),
  position    text not null check (char_length(position) between 1 and 20),
  required    boolean not null,
  sort        int not null,
  primary key (template_id, position)
);
insert into inspection.template_tyre_positions (template_id, position, required, sort)
  select t.id, v.position, v.required, v.sort from inspection.checklist_templates t,
  (values ('fl', true, 1), ('fr', true, 2), ('rl', true, 3), ('rr', true, 4), ('spare', false, 5)) as v(position, required, sort);

alter table inspection.tyre_readings drop constraint tyre_readings_position_check;
create function inspection.check_tyre_position() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from inspection.template_tyre_positions p join inspection.inspections i on i.template_id = p.template_id
                 where i.id = new.inspection_id and p.position = new.position) then
    raise exception 'tyre position "%" is not part of this inspection''s template', new.position using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger tyre_position_in_template before insert or update on inspection.tyre_readings
  for each row execute function inspection.check_tyre_position();
