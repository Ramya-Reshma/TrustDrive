-- Phase 3: valuation, routing, direct purchase (offers + purchase orders), inventory, finance ledger.
-- See docs/architecture/03-lifecycle-and-routing.md §3–4, 05-data-model.md §3.4/3.7/3.10, 07-finance.md.

-- ---------------------------------------------------------------- step-up OTP bound to a user + action
alter table identity.otp_challenges add column user_id uuid references identity.users (id);
alter table identity.otp_challenges add column action text;

-- Trust Drive itself is a party (it owns stock between purchase and sale).
insert into identity.parties (id, type, display_name, kyc_status)
values ('7d000000-0000-4000-8000-000000000001', 'organisation', 'Trust Drive', 'verified');

-- ---------------------------------------------------------------- valuation & routing
create table acquisition.valuations (
  id                    uuid primary key default gen_random_uuid(),
  case_id               uuid not null references acquisition.acquisition_cases (id),
  vehicle_id            uuid not null references vehicle.vehicles (id),
  inspection_report_id  uuid references inspection.inspection_reports (id),
  model_version         text not null,
  source                text not null check (source in ('model', 'manual')),
  inputs                jsonb not null,
  retail_estimate_paise bigint not null check (retail_estimate_paise > 0),
  refurb_estimate_paise bigint not null check (refurb_estimate_paise >= 0),
  holding_cost_paise    bigint not null check (holding_cost_paise >= 0),
  target_margin_bps     int not null check (target_margin_bps between 0 and 5000),
  max_purchase_paise    bigint not null,
  notes                 text,
  created_by            uuid not null references identity.users (id),
  created_at            timestamptz not null default now()
);
create index valuations_case_idx on acquisition.valuations (case_id, created_at desc);

create table acquisition.routing_rule_sets (
  id         uuid primary key default gen_random_uuid(),
  version    int not null unique,
  rules      jsonb not null,
  active     boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index routing_rule_sets_active_uq on acquisition.routing_rule_sets (active) where active;

create table acquisition.routing_evaluations (
  id                uuid primary key default gen_random_uuid(),
  case_id           uuid not null references acquisition.acquisition_cases (id),
  valuation_id      uuid not null references acquisition.valuations (id),
  rule_set_id       uuid not null references acquisition.routing_rule_sets (id),
  results           jsonb not null,
  recommended_route text,
  created_at        timestamptz not null default now()
);
create index routing_evaluations_case_idx on acquisition.routing_evaluations (case_id, created_at desc);

create table acquisition.route_decisions (
  id                    uuid primary key default gen_random_uuid(),
  case_id               uuid not null references acquisition.acquisition_cases (id),
  route                 text not null check (route in ('direct_purchase', 'dealer_auction', 'owner_listing', 'trade_listing')),
  routing_evaluation_id uuid not null references acquisition.routing_evaluations (id),
  overridden            boolean not null default false,
  reason                text,
  decided_by            uuid not null references identity.users (id),
  decided_at            timestamptz not null default now(),
  status                text not null default 'active' check (status in ('active', 'succeeded', 'failed', 'withdrawn')),
  ended_reason          text,
  ended_at              timestamptz
);
-- Core invariant: one active route per case.
create unique index route_decisions_active_uq on acquisition.route_decisions (case_id) where status = 'active';

-- ---------------------------------------------------------------- direct purchase
create table acquisition.purchase_offers (
  id                   uuid primary key default gen_random_uuid(),
  offer_number         text not null unique,
  case_id              uuid not null references acquisition.acquisition_cases (id),
  route_decision_id    uuid not null references acquisition.route_decisions (id),
  valuation_id         uuid not null references acquisition.valuations (id),
  amount_paise         bigint not null check (amount_paise > 0),
  valid_until          timestamptz not null,
  terms_version        text not null default 'purchase-terms-v1',
  conditions           jsonb not null default '[]'::jsonb,
  status               text not null default 'draft' check (status in (
                         'draft', 'pending_approval', 'sent', 'accepted', 'rejected', 'countered', 'expired', 'withdrawn')),
  supersedes_offer_id  uuid references acquisition.purchase_offers (id),
  seller_counter_paise bigint check (seller_counter_paise > 0),
  created_by           uuid not null references identity.users (id),
  approved_by          uuid references identity.users (id),
  approved_at          timestamptz,
  sent_at              timestamptz,
  responded_at         timestamptz,
  response_meta        jsonb,
  created_at           timestamptz not null default now(),
  version              int not null default 1
);
create unique index purchase_offers_live_uq on acquisition.purchase_offers (case_id) where status in ('draft', 'pending_approval', 'sent');
create unique index purchase_offers_accepted_uq on acquisition.purchase_offers (case_id) where status = 'accepted';
create index purchase_offers_expiry_idx on acquisition.purchase_offers (valid_until) where status = 'sent';

create table acquisition.purchase_orders (
  id                  uuid primary key default gen_random_uuid(),
  po_number           text not null unique,
  case_id             uuid not null unique references acquisition.acquisition_cases (id),
  offer_id            uuid not null unique references acquisition.purchase_offers (id),
  vehicle_id          uuid not null references vehicle.vehicles (id),
  seller_party_id     uuid not null references identity.parties (id),
  agreed_price_paise  bigint not null check (agreed_price_paise > 0),
  loan_payoff_paise   bigint not null default 0 check (loan_payoff_paise >= 0),
  lender_name         text,
  status              text not null default 'documents_pending' check (status in (
                        'documents_pending', 'ready_for_payment', 'paid', 'completed', 'cancelled')),
  handover_km         int check (handover_km >= 0),
  hub_id              uuid references vehicle.hubs (id),
  completed_at        timestamptz,
  created_at          timestamptz not null default now(),
  version             int not null default 1,
  check (loan_payoff_paise <= agreed_price_paise),
  check (loan_payoff_paise = 0 or lender_name is not null)
);

create table acquisition.po_document_checklist (
  po_id               uuid not null references acquisition.purchase_orders (id),
  doc_type            text not null check (doc_type in ('rc', 'insurance', 'seller_id', 'form29', 'form30', 'noc')),
  required            boolean not null default true,
  vehicle_document_id uuid references vehicle.vehicle_documents (id),
  status              text not null default 'missing' check (status in ('missing', 'uploaded', 'verified', 'rejected')),
  verified_by         uuid references identity.users (id),
  verified_at         timestamptz,
  note                text,
  primary key (po_id, doc_type)
);

-- Append-only history tables
revoke update, delete on acquisition.valuations, acquisition.routing_evaluations from td_app;
revoke update, delete on acquisition.route_decisions from td_app;
grant update (status, ended_reason, ended_at) on acquisition.route_decisions to td_app;
create trigger valuations_append_only before update or delete on acquisition.valuations
  for each row execute function platform.forbid_mutation();
create trigger routing_evaluations_append_only before update or delete on acquisition.routing_evaluations
  for each row execute function platform.forbid_mutation();

-- Routing rules v1 (docs/architecture/03-lifecycle-and-routing.md §3.4). Tunable by inserting a new version.
insert into acquisition.routing_rule_sets (version, active, rules) values (1, true, '{
  "direct_purchase": {
    "max_age_years": 10,
    "max_km": 120000,
    "min_overall_score": 6.0,
    "require_retail_eligible": true,
    "min_margin_bps": 800,
    "seller_expectation_tolerance_bps": 500
  },
  "dealer_auction": { "min_overall_score": 0, "available": false, "available_note": "Dealer auctions arrive in Phase 5" },
  "owner_listing": { "available": false, "available_note": "Owner marketplace arrives in Phase 6" },
  "trade_listing": { "available": false, "available_note": "Trade marketplace arrives in Phase 6" },
  "valuation": { "holding_cost_paise": 1500000, "target_margin_bps": 1000,
                 "refurb_paise": { "minor": 300000, "major": 1500000, "damage_1": 150000, "damage_2": 500000, "damage_3": 1500000,
                                   "tyre_below_4mm": 350000 } }
}'::jsonb);

-- ---------------------------------------------------------------- inventory
create schema if not exists inventory;
grant usage on schema inventory to td_app;
alter default privileges in schema inventory grant select, insert, update, delete on tables to td_app;

create table inventory.inventory_units (
  id                uuid primary key default gen_random_uuid(),
  unit_number       text not null unique,
  vehicle_id        uuid not null references vehicle.vehicles (id),
  purchase_order_id uuid unique references acquisition.purchase_orders (id),
  hub_id            uuid not null references vehicle.hubs (id),
  status            text not null default 'received' check (status in (
                      'received', 'refurbishing', 'ready', 'listed', 'reserved', 'sold', 'closed')),
  acquired_at       timestamptz not null default now(),
  ready_at          timestamptz,
  created_at        timestamptz not null default now(),
  version           int not null default 1
);
create unique index inventory_units_open_vehicle_uq on inventory.inventory_units (vehicle_id) where status <> 'closed';
create index inventory_units_status_idx on inventory.inventory_units (status, hub_id);

-- ---------------------------------------------------------------- finance: double-entry ledger
create schema if not exists finance;
grant usage on schema finance to td_app;
alter default privileges in schema finance grant select, insert, update, delete on tables to td_app;

create table finance.ledger_accounts (
  code        text primary key,
  name        text not null,
  type        text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
  normal_side text not null check (normal_side in ('debit', 'credit')),
  active      boolean not null default true
);
insert into finance.ledger_accounts (code, name, type, normal_side) values
  ('1100', 'Bank: Razorpay settlement (clearing)', 'asset', 'debit'),
  ('1110', 'Bank: current account', 'asset', 'debit'),
  ('1200', 'Vehicle inventory (at cost)', 'asset', 'debit'),
  ('1210', 'Capitalised refurbishment', 'asset', 'debit'),
  ('1300', 'Receivable: customers', 'asset', 'debit'),
  ('1310', 'Receivable: dealers', 'asset', 'debit'),
  ('2100', 'Customer deposits held', 'liability', 'credit'),
  ('2200', 'Payable: sellers', 'liability', 'credit'),
  ('2210', 'Payable: lenders (loan payoffs)', 'liability', 'credit'),
  ('2300', 'Payable: vendors', 'liability', 'credit'),
  ('2400', 'Dealer security deposits held', 'liability', 'credit'),
  ('2500', 'GST output payable', 'liability', 'credit'),
  ('4100', 'Vehicle sales revenue', 'income', 'credit'),
  ('4200', 'Commission income: dealer auctions', 'income', 'credit'),
  ('4210', 'Commission income: owner listings', 'income', 'credit'),
  ('4220', 'Commission income: trade marketplace', 'income', 'credit'),
  ('4300', 'Add-on revenue', 'income', 'credit'),
  ('4400', 'Penalty income', 'income', 'credit'),
  ('5100', 'Cost of vehicles sold', 'expense', 'debit'),
  ('5200', 'Inspection cost', 'expense', 'debit'),
  ('5300', 'Logistics', 'expense', 'debit'),
  ('5400', 'RTO / documentation', 'expense', 'debit'),
  ('5500', 'Payment gateway fees', 'expense', 'debit'),
  ('6100', 'Marketing', 'expense', 'debit'),
  ('6200', 'Refund losses / write-offs', 'expense', 'debit'),
  ('6900', 'Other operating expenses', 'expense', 'debit');

create table finance.journal_entries (
  id                uuid primary key default gen_random_uuid(),
  entry_number      text not null unique,
  fiscal_date       date not null default (now() at time zone 'Asia/Kolkata')::date,
  entry_type        text not null,
  source_type       text not null,
  source_id         uuid not null,
  description       text not null,
  reverses_entry_id uuid unique references finance.journal_entries (id),
  posted_by         uuid references identity.users (id),
  posted_at         timestamptz not null default now(),
  idempotency_key   text not null unique
);
create index journal_entries_source_idx on finance.journal_entries (source_type, source_id);

create table finance.journal_lines (
  id                uuid primary key default gen_random_uuid(),
  entry_id          uuid not null references finance.journal_entries (id),
  account_code      text not null references finance.ledger_accounts (code),
  debit_paise       bigint not null default 0 check (debit_paise >= 0),
  credit_paise      bigint not null default 0 check (credit_paise >= 0),
  vehicle_id        uuid references vehicle.vehicles (id),
  case_id           uuid references acquisition.acquisition_cases (id),
  route             text,
  party_id          uuid references identity.parties (id),
  inventory_unit_id uuid references inventory.inventory_units (id),
  memo              text,
  check ((debit_paise = 0) <> (credit_paise = 0))
);
create index journal_lines_entry_idx on finance.journal_lines (entry_id);
create index journal_lines_vehicle_idx on finance.journal_lines (vehicle_id) where vehicle_id is not null;
create index journal_lines_account_idx on finance.journal_lines (account_code);

-- Every entry must balance (checked at commit, after all lines are inserted).
create or replace function finance.assert_entry_balanced() returns trigger
language plpgsql as $$
declare d bigint; c bigint; n int;
begin
  select coalesce(sum(debit_paise), 0), coalesce(sum(credit_paise), 0), count(*)
    into d, c, n from finance.journal_lines where entry_id = new.entry_id;
  if n < 2 or d <> c then
    raise exception 'Journal entry % is not balanced (debits %, credits %, lines %)', new.entry_id, d, c, n
      using errcode = 'check_violation';
  end if;
  return null;
end $$;
create constraint trigger journal_lines_balanced after insert on finance.journal_lines
  deferrable initially deferred for each row execute function finance.assert_entry_balanced();

revoke update, delete on finance.journal_entries, finance.journal_lines from td_app;
create trigger journal_entries_append_only before update or delete on finance.journal_entries
  for each row execute function platform.forbid_mutation();
create trigger journal_lines_append_only before update or delete on finance.journal_lines
  for each row execute function platform.forbid_mutation();

create table finance.expenses (
  id                uuid primary key default gen_random_uuid(),
  expense_number    text not null unique,
  category          text not null check (category in ('inspection', 'refurb', 'logistics', 'rto', 'marketing', 'other')),
  vehicle_id        uuid references vehicle.vehicles (id),
  inventory_unit_id uuid references inventory.inventory_units (id),
  vendor_name       text not null,
  description       text not null,
  amount_paise      bigint not null check (amount_paise > 0),
  invoice_media_id  uuid references media.media_objects (id),
  status            text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected')),
  created_by        uuid not null references identity.users (id),
  approved_by       uuid references identity.users (id),
  approved_at       timestamptz,
  rejected_reason   text,
  journal_entry_id  uuid references finance.journal_entries (id),
  created_at        timestamptz not null default now(),
  version           int not null default 1,
  check (approved_by is null or approved_by <> created_by)
);
create index expenses_status_idx on finance.expenses (status, created_at desc);
create index expenses_vehicle_idx on finance.expenses (vehicle_id);

create table finance.payouts (
  id                uuid primary key default gen_random_uuid(),
  payout_number     text not null unique,
  purpose           text not null check (purpose in ('seller_payment', 'loan_payoff', 'vendor')),
  purchase_order_id uuid references acquisition.purchase_orders (id),
  expense_id        uuid references finance.expenses (id),
  payee_party_id    uuid references identity.parties (id),
  payee_name        text not null,
  amount_paise      bigint not null check (amount_paise > 0),
  status            text not null default 'pending_approval' check (status in ('pending_approval', 'approved', 'paid', 'cancelled')),
  method            text not null default 'bank_transfer',
  utr               text unique,
  created_by        uuid references identity.users (id),
  approved_by       uuid references identity.users (id),
  approved_at       timestamptz,
  paid_by           uuid references identity.users (id),
  paid_at           timestamptz,
  journal_entry_id  uuid references finance.journal_entries (id),
  created_at        timestamptz not null default now(),
  version           int not null default 1,
  check (approved_by is null or created_by is null or approved_by <> created_by),
  check (num_nonnulls(purchase_order_id, expense_id) = 1)
);
create unique index payouts_po_purpose_uq on finance.payouts (purchase_order_id, purpose) where status <> 'cancelled';

-- ---------------------------------------------------------------- permissions
insert into identity.permissions (code) values
  ('vehicle.manage'), ('valuation.manage'), ('acquisition.offer.manage'), ('acquisition.offer.approve'),
  ('acquisition.po.manage'), ('inventory.manage'), ('finance.ledger.read'), ('finance.expense.create'),
  ('finance.expense.approve'), ('finance.payout.manage'), ('finance.journal.adjust');

insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from (values
  ('ops', 'vehicle.manage'), ('ops', 'acquisition.offer.manage'), ('ops', 'acquisition.po.manage'),
  ('ops', 'inventory.manage'), ('ops', 'finance.expense.create'),
  ('pricing_manager', 'valuation.manage'), ('pricing_manager', 'acquisition.offer.manage'),
  ('pricing_manager', 'acquisition.offer.approve'), ('pricing_manager', 'vehicle.manage'),
  ('admin', 'vehicle.manage'), ('admin', 'valuation.manage'), ('admin', 'acquisition.offer.manage'),
  ('admin', 'acquisition.offer.approve'), ('admin', 'acquisition.po.manage'), ('admin', 'inventory.manage'),
  ('admin', 'finance.ledger.read'), ('admin', 'finance.expense.create'),
  ('finance', 'finance.ledger.read'), ('finance', 'finance.expense.create'), ('finance', 'finance.expense.approve'),
  ('finance', 'finance.payout.manage'), ('finance', 'finance.journal.adjust')
) as m(role_code, perm_code)
join identity.roles r on r.code = m.role_code
join identity.permissions p on p.code = m.perm_code;
