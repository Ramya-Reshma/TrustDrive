-- Dealer auction v2, part 5: the dealer's wallet — deposit top-ups online and refund requests (ADR 0017).
-- The deposit held stays derived from the ledger (account 2400 per dealer party).

create table finance.deposit_topups (
  id                  uuid primary key default gen_random_uuid(),
  topup_number        text not null unique,
  organisation_id     uuid not null references identity.organisations (id),
  amount_paise        bigint not null check (amount_paise > 0 and amount_paise % 100 = 0),
  provider            text not null check (provider in ('razorpay', 'simulated')),
  provider_order_id   text not null unique,
  provider_payment_id text unique,
  status              text not null default 'created' check (status in ('created', 'captured', 'failed')),
  created_by          uuid not null references identity.users (id),
  journal_entry_id    uuid references finance.journal_entries (id),
  created_at          timestamptz not null default now(),
  captured_at         timestamptz,
  version             int not null default 1
);
create index deposit_topups_open_idx on finance.deposit_topups (created_at) where status = 'created';

create table finance.deposit_refunds (
  id               uuid primary key default gen_random_uuid(),
  refund_number    text not null unique,
  organisation_id  uuid not null references identity.organisations (id),
  amount_paise     bigint not null check (amount_paise > 0),
  status           text not null default 'requested' check (status in ('requested', 'approved', 'paid', 'rejected')),
  requested_by     uuid not null references identity.users (id),
  requested_at     timestamptz not null default now(),
  decided_by       uuid references identity.users (id),
  decided_at       timestamptz,
  note             text check (char_length(note) <= 500),
  payout_id        uuid references finance.payouts (id),
  created_at       timestamptz not null default now(),
  version          int not null default 1
);
create unique index deposit_refunds_open_uq on finance.deposit_refunds (organisation_id) where status in ('requested', 'approved');

-- Refunds are paid through the existing payouts module (RazorpayX or manual bank transfer with a UTR).
alter table finance.payouts drop constraint payouts_purpose_check;
alter table finance.payouts add constraint payouts_purpose_check check (purpose in ('seller_payment', 'loan_payoff', 'vendor', 'deposit_refund'));
alter table finance.payouts add column deposit_refund_id uuid unique references finance.deposit_refunds (id);
alter table finance.payouts drop constraint payouts_check1;
alter table finance.payouts add constraint payouts_source_ck check (num_nonnulls(purchase_order_id, expense_id, deposit_refund_id) = 1);
