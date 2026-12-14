-- Dealer onboarding in the Trust Drive Partners app (docs/dealer-onboarding/README.md).
-- A dealer signs up on the web (mobile, name, state, city), then completes five steps in the app:
-- business information, owner selfie + place-of-business photo, Aadhaar and PAN, security deposit
-- (or "pay later"), business documents; then signs the dealer agreement with Aadhaar eSign.
-- While onboarding, a 48-hour free trial lets the dealer browse and bid within a small limit.
-- Aadhaar numbers are never stored: only the last four digits.

-- ---------------------------------------------------------------- dealer status + trial
alter table identity.dealer_profiles drop constraint dealer_profiles_status_check;
alter table identity.dealer_profiles add constraint dealer_profiles_status_check
  check (status in ('onboarding', 'applied', 'active', 'suspended', 'rejected'));
alter table identity.dealer_profiles add column trial_ends_at timestamptz;

-- ---------------------------------------------------------------- KYC photos and the signed agreement
alter table identity.dealer_documents drop constraint dealer_documents_doc_type_check;
alter table identity.dealer_documents add constraint dealer_documents_doc_type_check
  check (doc_type in ('gstin_certificate', 'pan_card', 'trade_licence', 'cancelled_cheque',
                      'aadhaar_front', 'aadhaar_back', 'owner_selfie', 'shop_photo', 'signed_agreement'));

-- ---------------------------------------------------------------- onboarding progress
create table identity.dealer_onboarding (
  organisation_id      uuid primary key references identity.organisations (id),
  first_name           text not null,
  last_name            text not null,
  -- Step 1: business information
  business_done_at     timestamptz,
  -- Step 2: owner selfie + place of business (with where the photo was taken)
  shop_lat             double precision check (shop_lat is null or shop_lat between -90 and 90),
  shop_lng             double precision check (shop_lng is null or shop_lng between -180 and 180),
  shop_accuracy_m      double precision,
  photos_done_at       timestamptz,
  -- Step 3: Aadhaar front/back and PAN
  kyc_done_at          timestamptz,
  -- Step 4: security deposit: paid, or "I'll pay later"
  deposit_deferred_at  timestamptz,
  -- Step 5: business documents
  documents_done_at    timestamptz,
  -- Agreement, signed with Aadhaar eSign
  agreement_version    text,
  esign_provider       text,
  esign_txn_id         text,
  esign_aadhaar_last4  text check (esign_aadhaar_last4 is null or esign_aadhaar_last4 ~ '^[0-9]{4}$'),
  agreement_signed_at  timestamptz,
  submitted_at         timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check ((agreement_signed_at is null) = (esign_txn_id is null))
);

-- One eSign attempt per row: the OTP challenge lives with the provider; we keep its id and state.
create table identity.dealer_esign_requests (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references identity.organisations (id),
  provider         text not null,
  provider_txn_id  text not null,
  agreement_version text not null,
  aadhaar_last4    text not null check (aadhaar_last4 ~ '^[0-9]{4}$'),
  status           text not null default 'otp_sent' check (status in ('otp_sent', 'signed', 'failed', 'expired')),
  attempts         int not null default 0,
  expires_at       timestamptz not null,
  created_by       uuid not null references identity.users (id),
  created_at       timestamptz not null default now(),
  completed_at     timestamptz,
  unique (provider, provider_txn_id)
);
create index dealer_esign_requests_org_idx on identity.dealer_esign_requests (organisation_id, created_at desc);
