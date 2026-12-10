-- Dealer auction v2, part 4: after the award — confirm, pre-delivery inspection (PDI), payment, delivery (ADR 0017).

alter table auction.auction_results drop constraint auction_results_status_check;
alter table auction.auction_results add constraint auction_results_status_check check (status in ('awarded', 'completed', 'defaulted', 'cancelled'));
-- Negotiated deals: the result can be at a price other than the winning bid (a counter-price).
alter table auction.auction_results add column via_negotiation boolean not null default false;

create table auction.post_win (
  id                    uuid primary key default gen_random_uuid(),
  result_id             uuid not null unique references auction.auction_results (id),
  auction_id            uuid not null references auction.auctions (id),
  dealer_org_id         uuid not null references identity.organisations (id),
  status                text not null default 'awarded' check (status in (
                          'awarded', 'pdi_scheduled', 'mismatch_claimed', 'pdi_done', 'payment_pending', 'paid', 'delivered',
                          'completed', 'defaulted', 'cancelled')),
  -- Deadlines are set from the database clock as each step starts.
  confirm_deadline      timestamptz not null,
  pdi_deadline          timestamptz,
  payment_deadline      timestamptz,
  pdi_at                timestamptz,
  pdi_by                uuid references identity.users (id),
  pdi_notes             text check (char_length(pdi_notes) <= 1000),
  -- Price after any re-price from a mismatch claim; the premium is recalculated from it with the snapshotted rule.
  final_price_paise     bigint not null check (final_price_paise > 0),
  buyer_premium_paise   bigint not null check (buyer_premium_paise >= 0),
  payment_method        text check (payment_method in ('direct_to_seller', 'razorpay', 'bank_transfer')),
  payment_reference     text,
  gateway_order_id      text unique,
  paid_at               timestamptz,
  paid_recorded_by      uuid references identity.users (id),
  delivery_mode         text check (delivery_mode in ('hub', 'doorstep')),
  delivery_slot_at      timestamptz,
  delivery_address      text check (char_length(delivery_address) <= 500),
  delivery_person       text check (char_length(delivery_person) <= 120),
  delivery_phone        text,
  handover_checklist    jsonb,
  documents_handed      text[] not null default '{}',
  handover_photo_ids    uuid[] not null default '{}',
  handover_km           int check (handover_km >= 0),
  delivered_at          timestamptz,
  delivered_by          uuid references identity.users (id),
  completed_at          timestamptz,
  created_at            timestamptz not null default now(),
  version               int not null default 1
);
create index post_win_status_idx on auction.post_win (status);
create index post_win_dealer_idx on auction.post_win (dealer_org_id, status);

create table auction.mismatch_claims (
  id                        uuid primary key default gen_random_uuid(),
  post_win_id               uuid not null references auction.post_win (id),
  raised_by                 uuid not null references identity.users (id),
  -- Inspection report items the dealer disputes: [{code, label, note}].
  items                     jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 30),
  description               text not null check (char_length(description) between 10 and 2000),
  requested_reduction_paise bigint check (requested_reduction_paise > 0),
  status                    text not null default 'open' check (status in ('open', 'rejected', 'repriced', 'deal_cancelled')),
  decided_by                uuid references identity.users (id),
  decided_at                timestamptz,
  decision_note             text check (char_length(decision_note) <= 1000),
  new_price_paise           bigint check (new_price_paise > 0 and new_price_paise % 100000 = 0),
  created_at                timestamptz not null default now(),
  version                   int not null default 1,
  check (status <> 'repriced' or new_price_paise is not null)
);
create unique index mismatch_claims_open_uq on auction.mismatch_claims (post_win_id) where status = 'open';

create table auction.mismatch_claim_media (
  claim_id  uuid not null references auction.mismatch_claims (id),
  media_id  uuid not null references media.media_objects (id),
  primary key (claim_id, media_id)
);
revoke update, delete on auction.mismatch_claim_media from td_app;
