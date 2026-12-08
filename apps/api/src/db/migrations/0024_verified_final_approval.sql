-- TrustDrive verified listings, phase 5: the admin's final approval and automatic publishing (ADR 0016).
--  * a fifth listing channel, 'verified': the seller's car, listed by TrustDrive at the agreed amount
--  * the submission keeps what the admin approved for buyers (remarks, highlights, photo choice) and its listing

-- ---------------------------------------------------------------- listings: the 'verified' channel
alter table listing.listings drop constraint listings_channel_check;
alter table listing.listings add constraint listings_channel_check check (channel in ('retail', 'owner', 'trade', 'verified'));
-- Like an owner listing, it belongs to the seller's lead and is never Trust Drive stock; it is always public.
alter table listing.listings add constraint listings_verified_ck
  check (channel <> 'verified' or (case_id is not null and seller_party_id is not null and inventory_unit_id is null and audience = 'public'));

-- ---------------------------------------------------------------- submissions: what was approved and where it is listed
alter table acquisition.listing_submissions add column inspection_report_id uuid references inspection.inspection_reports (id);
alter table acquisition.listing_submissions add column listing_id uuid references listing.listings (id);
alter table acquisition.listing_submissions add column approved_at timestamptz;
alter table acquisition.listing_submissions add column approved_by uuid references identity.users (id);
-- Shown to buyers: the admin's final wording (starting from the inspector's proposal). Plain text.
alter table acquisition.listing_submissions add column public_remarks text check (char_length(public_remarks) <= 1000);
alter table acquisition.listing_submissions add column highlights text[] not null default '{}' check (cardinality(highlights) <= 6);
-- The photos the admin chose for buyers, in order (seller originals and/or inspector photos). Public copies are
-- made without file metadata; the originals are never changed.
alter table acquisition.listing_submissions add column public_photo_media_ids uuid[] not null default '{}';
alter table acquisition.listing_submissions add constraint listing_submissions_approved_ck
  check (status not in ('approved', 'published', 'sold') or (approved_at is not null and approved_by is not null and inspection_report_id is not null and final_price_paise is not null));
alter table acquisition.listing_submissions add constraint listing_submissions_published_ck
  check (status <> 'published' or listing_id is not null);
create index listing_submissions_listing_idx on acquisition.listing_submissions (listing_id) where listing_id is not null;
