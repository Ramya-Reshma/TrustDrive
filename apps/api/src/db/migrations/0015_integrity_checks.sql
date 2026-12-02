-- Inspection integrity checks (roadmap risk R4: wrong car, reused photos, odometer tampering). See ADR 0010.

-- 64-bit difference hash of an image (16 hex chars), computed on the server from the stored file.
alter table media.media_objects add column phash text check (phash ~ '^[0-9a-f]{16}$');
alter table media.media_objects add column phash_status text check (phash_status in ('done', 'not_an_image'));
create index media_objects_phash_idx on media.media_objects (phash) where phash is not null;
create index media_objects_sha_any_idx on media.media_objects (sha256);

alter table inspection.inspections add column integrity_checked_at timestamptz;

-- One row per signal per inspection (subject distinguishes e.g. which photo). Re-running the checks updates
-- open flags, marks ones no longer detected as resolved, and never reopens a flag someone cleared.
create table inspection.integrity_flags (
  id             uuid primary key default gen_random_uuid(),
  inspection_id  uuid not null references inspection.inspections (id),
  code           text not null,
  subject        text not null default '',
  severity       text not null check (severity in ('critical', 'warning', 'info')),
  message        text not null,
  detail         jsonb not null default '{}',
  status         text not null default 'open' check (status in ('open', 'cleared', 'resolved')),
  cleared_by     uuid references identity.users (id),
  cleared_reason text,
  cleared_at     timestamptz,
  first_seen_at  timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  unique (inspection_id, code, subject),
  check (status <> 'cleared' or (cleared_by is not null and cleared_reason is not null))
);
create index integrity_flags_open_idx on inspection.integrity_flags (inspection_id) where status = 'open';
