-- TrustDrive verified listings, phase 7: the branded PDF report buyers download (ADR 0016).
-- One row per generated version. A new version is made only when what buyers see changes (content_hash), e.g. the
-- price. The file is kept in private storage and served through the API while the listing is live.
create table listing.listing_report_pdfs (
  id            uuid primary key default gen_random_uuid(),
  listing_id    uuid not null references listing.listings (id),
  version       int not null check (version >= 1),
  -- Public report reference printed on the PDF (R-XXXXXXXX). Random, the same for every version of a listing;
  -- never the registration, the TrustDrive vehicle id or the listing number.
  reference     text not null check (reference ~ '^R-[0-9A-F]{8}$'),
  object_key    text not null,
  bytes         int not null check (bytes > 0),
  sha256        text not null,
  content_hash  text not null,
  reason        text not null check (reason in ('published', 'price_changed', 'manual')),
  generated_by  uuid references identity.users (id),
  generated_at  timestamptz not null default now(),
  unique (listing_id, version)
);
create index listing_report_pdfs_latest_idx on listing.listing_report_pdfs (listing_id, version desc);
-- Versions are history: the application adds rows, never changes or removes them.
revoke update, delete on listing.listing_report_pdfs from td_app;
create trigger listing_report_pdfs_append_only before update or delete on listing.listing_report_pdfs
  for each row execute function platform.forbid_mutation();
