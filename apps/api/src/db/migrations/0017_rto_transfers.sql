-- RTO (registration) transfer tracking after every change of ownership. See ADR 0012.

create table vehicle.rto_transfers (
  id                 uuid primary key default gen_random_uuid(),
  transfer_number    text not null unique,
  vehicle_id         uuid not null references vehicle.vehicles (id),
  ownership_id       uuid not null unique references vehicle.vehicle_ownerships (id),
  from_party_id      uuid not null references identity.parties (id),
  to_party_id        uuid not null references identity.parties (id),
  source_type        text not null,
  source_id          uuid not null,
  responsible        text not null check (responsible in ('trust_drive', 'dealer', 'buyer')),
  hypothecated       boolean not null default false,
  status             text not null default 'documents_pending'
                     check (status in ('documents_pending', 'submitted', 'approved', 'rejected', 'cancelled')),
  rto_office         text,
  application_number text,
  fees_paise         bigint check (fees_paise >= 0),
  submitted_at       timestamptz,
  submitted_by       uuid references identity.users (id),
  new_rc_number      text,
  rc_issued_on       date,
  rc_media_id        uuid references media.media_objects (id),
  approved_at        timestamptz,
  approved_by        uuid references identity.users (id),
  rejection_reason   text,
  cancel_reason      text,
  due_at             timestamptz not null,
  last_reminder_at   timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  version            int not null default 1
);
create index rto_transfers_open_idx on vehicle.rto_transfers (status, due_at) where status in ('documents_pending', 'submitted', 'rejected');
create index rto_transfers_vehicle_idx on vehicle.rto_transfers (vehicle_id, created_at);
create index rto_transfers_to_party_idx on vehicle.rto_transfers (to_party_id);

create table vehicle.rto_transfer_documents (
  id           uuid primary key default gen_random_uuid(),
  transfer_id  uuid not null references vehicle.rto_transfers (id),
  doc_type     text not null check (doc_type in ('form_29', 'form_30', 'rc_original', 'insurance', 'puc', 'buyer_id', 'buyer_address', 'noc_financier', 'form_35')),
  media_id     uuid not null references media.media_objects (id),
  status       text not null default 'uploaded' check (status in ('uploaded', 'verified', 'rejected')),
  note         text,
  uploaded_by  uuid not null references identity.users (id),
  verified_by  uuid references identity.users (id),
  verified_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (transfer_id, doc_type),
  check (verified_by is null or verified_by <> uploaded_by)
);

insert into identity.permissions (code) values ('rto.transfer.manage');
insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from identity.roles r, identity.permissions p
where p.code = 'rto.transfer.manage' and r.code in ('ops', 'admin');

-- Decision D11: may a car Trust Drive bought be listed before its RC is in our name? Default: yes.
insert into ops.system_settings (key, version, value) values ('rto.allow_listing_before_transfer', 1, 'true'::jsonb);
