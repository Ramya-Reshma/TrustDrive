-- Notification centre (in-app inbox + preferences) and invoices for fees and stock sold to dealers.
-- See ADR 0009.

-- ---------------------------------------------------------------- in-app inbox
alter table notify.notifications drop constraint notifications_channel_check;
alter table notify.notifications add constraint notifications_channel_check
  check (channel in ('sms', 'whatsapp', 'push', 'email', 'in_app'));
alter table notify.notifications add column category text;
alter table notify.notifications add column title text;
alter table notify.notifications add column body text;
alter table notify.notifications add column link text;
alter table notify.notifications add column read_at timestamptz;
create index notifications_inbox_idx on notify.notifications (recipient_user_id, created_at desc) where channel = 'in_app';

-- Per-user channel choices. In-app is always on. WhatsApp when allowed; SMS when the person turned WhatsApp off
-- but kept SMS, and always for deadline-critical messages (decision windows, confirmations, overdue invoices).
create table notify.preferences (
  user_id    uuid primary key references identity.users (id),
  whatsapp   boolean not null default true,
  sms        boolean not null default true,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- invoices
create table finance.invoices (
  id               uuid primary key default gen_random_uuid(),
  invoice_number   text not null unique,
  kind             text not null check (kind in ('dealer_fee', 'seller_fee', 'vehicle_sale')),
  party_id         uuid not null references identity.parties (id),
  source_type      text not null,
  source_id        uuid not null,
  vehicle_id       uuid references vehicle.vehicles (id),
  description      text not null,
  amount_paise     bigint not null check (amount_paise > 0),
  paid_paise       bigint not null default 0 check (paid_paise >= 0),
  status           text not null default 'issued' check (status in ('issued', 'paid', 'cancelled')),
  issued_at        timestamptz not null default now(),
  due_at           timestamptz not null,
  paid_at          timestamptz,
  journal_entry_id uuid references finance.journal_entries (id),
  last_reminder_at timestamptz,
  version          int not null default 1,
  unique (source_type, source_id, kind),
  check (paid_paise <= amount_paise)
);
create index invoices_party_idx on finance.invoices (party_id, status, due_at);
create index invoices_open_idx on finance.invoices (due_at) where status = 'issued';

-- Money received from a person (e.g. an owner paying the success fee).
create table finance.customer_receipts (
  id               uuid primary key default gen_random_uuid(),
  receipt_number   text not null unique,
  party_id         uuid not null references identity.parties (id),
  amount_paise     bigint not null check (amount_paise > 0),
  bank_reference   text not null unique,
  recorded_by      uuid not null references identity.users (id),
  journal_entry_id uuid not null references finance.journal_entries (id),
  created_at       timestamptz not null default now()
);
revoke update, delete on finance.customer_receipts from td_app;
create trigger customer_receipts_append_only before update or delete on finance.customer_receipts
  for each row execute function platform.forbid_mutation();

-- Which receipt paid which invoice (append-only; invoice paid_paise is the sum of its allocations).
create table finance.invoice_allocations (
  id           uuid primary key default gen_random_uuid(),
  invoice_id   uuid not null references finance.invoices (id),
  receipt_type text not null check (receipt_type in ('dealer_receipt', 'customer_receipt')),
  receipt_id   uuid not null,
  amount_paise bigint not null check (amount_paise > 0),
  created_at   timestamptz not null default now()
);
create index invoice_allocations_invoice_idx on finance.invoice_allocations (invoice_id);
revoke update, delete on finance.invoice_allocations from td_app;
create trigger invoice_allocations_append_only before update or delete on finance.invoice_allocations
  for each row execute function platform.forbid_mutation();
