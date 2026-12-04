-- Automated payouts (RazorpayX) with verified bank accounts. See ADR 0011.

-- ---------------------------------------------------------------- bank accounts
-- The account number is stored encrypted (AES-256-GCM, BANK_ACCOUNT_KEY); only the last four digits are ever
-- shown. The fingerprint (HMAC of IFSC + number) finds the same account used by different payees.
create table finance.bank_accounts (
  id                       uuid primary key default gen_random_uuid(),
  party_id                 uuid references identity.parties (id),
  holder_name              text not null,
  ifsc                     text not null check (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  account_enc              text not null,
  account_last4            text not null check (account_last4 ~ '^\d{4}$'),
  fingerprint              text not null,
  status                   text not null default 'pending' check (status in ('pending', 'verified', 'name_mismatch', 'failed', 'disabled')),
  registered_name          text,
  name_score               numeric(3, 2),
  failure_reason           text,
  verified_at              timestamptz,
  provider_contact_id      text,
  provider_fund_account_id text,
  provider_validation_id   text,
  added_via                text not null check (added_via in ('self', 'staff')),
  added_by                 uuid not null references identity.users (id),
  override_by              uuid references identity.users (id),
  override_reason          text,
  created_at               timestamptz not null default now(),
  disabled_at              timestamptz,
  version                  int not null default 1,
  check (override_by is null or override_by <> added_by)
);
-- One active account per payee party.
create unique index bank_accounts_active_party_uq on finance.bank_accounts (party_id) where party_id is not null and disabled_at is null;
create index bank_accounts_fingerprint_idx on finance.bank_accounts (fingerprint);
create index bank_accounts_validation_idx on finance.bank_accounts (status) where status = 'pending';

-- ---------------------------------------------------------------- payouts
alter table finance.payouts drop constraint payouts_status_check;
alter table finance.payouts add constraint payouts_status_check
  check (status in ('pending_approval', 'approved', 'processing', 'paid', 'failed', 'reversed', 'cancelled'));
alter table finance.payouts add column bank_account_id uuid references finance.bank_accounts (id);
alter table finance.payouts add column provider text;
alter table finance.payouts add column provider_payout_id text unique;
alter table finance.payouts add column attempts int not null default 0;
alter table finance.payouts add column failure_reason text;
alter table finance.payouts add column sent_by uuid references identity.users (id);
alter table finance.payouts add column sent_at timestamptz;
alter table finance.payouts add column reversed_at timestamptz;
alter table finance.payouts add column fees_paise bigint;
-- A reversed payout no longer settles the purchase: a new one may be created.
drop index finance.payouts_po_purpose_uq;
create unique index payouts_po_purpose_uq on finance.payouts (purchase_order_id, purpose) where status not in ('cancelled', 'reversed');
create index payouts_processing_idx on finance.payouts (sent_at) where status = 'processing';

-- Every attempt to send a payout through the provider (append-only).
create table finance.payout_attempts (
  id                 uuid primary key default gen_random_uuid(),
  payout_id          uuid not null references finance.payouts (id),
  attempt            int not null,
  idempotency_key    text not null unique,
  provider           text not null,
  provider_payout_id text,
  status             text not null,
  detail             jsonb not null default '{}',
  created_by         uuid references identity.users (id),
  created_at         timestamptz not null default now(),
  unique (payout_id, attempt)
);
revoke update, delete on finance.payout_attempts from td_app;
create trigger payout_attempts_append_only before update or delete on finance.payout_attempts
  for each row execute function platform.forbid_mutation();
