-- Number-plate masking (docs/plate-masking/). Originals are never changed: each masked copy is a new private media
-- object, recorded here per original photo and version. Nothing becomes public_approved automatically.
-- Undo: apps/api/src/db/migrations-down/0035_plate_masking.down.sql (tested, never run automatically).

create table media.photo_masks (
  id                 uuid primary key default gen_random_uuid(),
  original_media_id  uuid not null references media.media_objects (id),
  version            int not null check (version >= 1),
  status             text not null default 'pending'
                     check (status in ('pending', 'processing', 'processed', 'manual_review', 'failed', 'public_approved', 'superseded')),
  -- 'model': made by the automatic pipeline; 'manual': regions drawn or corrected by a person.
  source             text not null check (source in ('model', 'manual')),
  masked_media_id    uuid references media.media_objects (id),
  model_version      text,
  outcome            text check (outcome in ('masked', 'masked_review', 'review', 'failed')),
  review_reasons     text[] not null default '{}',
  -- Boxes, confidences and polygons: staff only, never in a buyer or dealer response.
  detection          jsonb,
  regions            jsonb,
  attempts           int not null default 0,
  last_error_code    text,
  next_attempt_at    timestamptz,
  decided_by         uuid references identity.users (id),
  decided_at         timestamptz,
  decision_note      text,
  created_by         uuid references identity.users (id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  row_version        int not null default 1,
  unique (original_media_id, version),
  check (status <> 'public_approved' or (masked_media_id is not null and decided_by is not null and decided_at is not null))
);
-- At most one approved version per original, and one version being worked on.
create unique index photo_masks_one_approved on media.photo_masks (original_media_id) where status = 'public_approved';
create unique index photo_masks_one_open on media.photo_masks (original_media_id) where status in ('pending', 'processing', 'processed', 'manual_review');
create index photo_masks_queue_idx on media.photo_masks (status, next_attempt_at) where status in ('pending', 'processing');

-- A published photo that shows a plate is public only through an approved masked copy.
alter table listing.listing_media add column mask_id uuid references media.photo_masks (id);

-- Who may review masked photos (the API checks the same list in packages/domain permissions.ts).
insert into identity.permissions (code) values ('media.plate_mask.review') on conflict do nothing;
insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from (values ('qc_reviewer'), ('qc_lead'), ('admin'), ('super_admin')) as m(role_code)
join identity.roles r on r.code = m.role_code
join identity.permissions p on p.code = 'media.plate_mask.review'
on conflict do nothing;
