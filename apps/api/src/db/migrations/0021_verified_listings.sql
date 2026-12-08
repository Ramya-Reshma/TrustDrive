-- TrustDrive verified listings: seller submissions with 20 original photos, permanent TrustDrive vehicle ids,
-- and the agreed-price history. See ADR 0016.

-- ---------------------------------------------------------------- permanent TrustDrive vehicle id
-- Every vehicle, ever, gets one internal id (TD-000001…), kept apart from its registration number.
-- Neither leaves the back office: public listings and PDF reports use make, model and a report id.
create sequence vehicle.td_number_seq;

create function vehicle.format_td_number(n bigint) returns text
language sql immutable as $$ select 'TD-' || case when n < 1000000 then lpad(n::text, 6, '0') else n::text end $$;

alter table vehicle.vehicles add column td_number text;
with ordered as (select id, row_number() over (order by created_at, id) as n from vehicle.vehicles)
update vehicle.vehicles v set td_number = vehicle.format_td_number(o.n) from ordered o where o.id = v.id;
select setval('vehicle.td_number_seq', greatest((select count(*) from vehicle.vehicles), 1), (select count(*) from vehicle.vehicles) > 0);
alter table vehicle.vehicles alter column td_number set default vehicle.format_td_number(nextval('vehicle.td_number_seq'));
alter table vehicle.vehicles alter column td_number set not null;
create unique index vehicles_td_number_uq on vehicle.vehicles (td_number);

-- The id is permanent: nobody, including the application, may change it.
create function vehicle.keep_td_number() returns trigger
language plpgsql as $$
begin
  if new.td_number is distinct from old.td_number then
    raise exception 'td_number is permanent' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger vehicles_td_number_permanent before update of td_number on vehicle.vehicles
  for each row execute function vehicle.keep_td_number();

-- ---------------------------------------------------------------- seller submissions
create table acquisition.listing_submissions (
  id                    uuid primary key default gen_random_uuid(),
  vehicle_id            uuid not null references vehicle.vehicles (id),
  case_id               uuid not null references acquisition.acquisition_cases (id),
  seller_user_id        uuid not null references identity.users (id),
  seller_party_id       uuid not null references identity.parties (id),
  seller_name           text not null check (length(seller_name) between 2 and 80),
  seller_phone_e164     text not null,
  make_id               uuid not null references vehicle.makes (id),
  model_id              uuid not null references vehicle.models (id),
  mfg_year              int not null check (mfg_year between 1980 and 2100),
  km_driven             int not null check (km_driven between 0 and 2000000),
  owner_number          int not null check (owner_number between 1 and 4),
  fuel                  text not null check (fuel in ('petrol', 'diesel', 'cng', 'electric', 'hybrid')),
  city_id               uuid not null references vehicle.cities (id),
  expected_price_paise  bigint not null check (expected_price_paise > 0),
  final_price_paise     bigint check (final_price_paise > 0),
  status                text not null default 'pending_admin_review' check (status in (
                          'pending_admin_review', 'under_admin_review', 'inspector_assigned', 'inspection_in_progress',
                          'inspection_completed', 'correction_required', 'pending_final_approval', 'approved',
                          'published', 'rejected', 'sold')),
  correction_note       text,
  rejection_reason      text,
  submitted_at          timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  version               int not null default 1
);
-- One unfinished submission per car: the same vehicle can't be in two verified-listing workflows at once.
create unique index listing_submissions_active_vehicle_uq on acquisition.listing_submissions (vehicle_id)
  where status not in ('rejected', 'sold');
create index listing_submissions_status_idx on acquisition.listing_submissions (status, submitted_at);
create index listing_submissions_seller_idx on acquisition.listing_submissions (seller_user_id, created_at);
create index listing_submissions_case_idx on acquisition.listing_submissions (case_id);

-- The seller's 20 original photos. Files are never altered; a replaced photo keeps its row (replaced_at) so the
-- original stays on record. At most one current photo per slot.
create table acquisition.submission_photos (
  id             uuid primary key default gen_random_uuid(),
  submission_id  uuid not null references acquisition.listing_submissions (id),
  slot           text not null check (slot in (
                   'front', 'front_left', 'left', 'rear_left', 'rear', 'rear_right', 'right', 'front_right',
                   'dashboard', 'odometer', 'steering', 'infotainment', 'front_seats', 'rear_seats', 'boot', 'engine_bay',
                   'tyre_front_left', 'tyre_front_right', 'tyre_rear_left', 'tyre_rear_right')),
  media_id       uuid not null unique references media.media_objects (id),
  uploaded_by    uuid not null references identity.users (id),
  created_at     timestamptz not null default now(),
  replaced_at    timestamptz
);
create unique index submission_photos_current_uq on acquisition.submission_photos (submission_id, slot) where replaced_at is null;

-- Every change to the expected (seller) or final (agreed) price: before, after, who, when, why. Append-only.
create table acquisition.submission_price_history (
  id              uuid primary key default gen_random_uuid(),
  submission_id   uuid not null references acquisition.listing_submissions (id),
  field           text not null check (field in ('expected', 'final')),
  previous_paise  bigint,
  new_paise       bigint not null check (new_paise > 0),
  changed_by      uuid not null references identity.users (id),
  remark          text,
  changed_at      timestamptz not null default now()
);
create index submission_price_history_idx on acquisition.submission_price_history (submission_id, changed_at);
revoke update, delete on acquisition.submission_price_history from td_app;
create trigger submission_price_history_append_only before update or delete on acquisition.submission_price_history
  for each row execute function platform.forbid_mutation();

-- ---------------------------------------------------------------- permissions
insert into identity.permissions (code) values ('verified_listing.manage'), ('verified_listing.price');
insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from identity.roles r, identity.permissions p
where p.code in ('verified_listing.manage', 'verified_listing.price') and r.code = 'admin';
