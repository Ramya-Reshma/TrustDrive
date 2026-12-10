-- Dealer auction v2, part 3: negotiation when the top bid is below the seller's reserve (ADR 0017).
-- Seller and dealer stay anonymous to each other; every step is an append-only event.

create table auction.negotiations (
  id                  uuid primary key default gen_random_uuid(),
  auction_id          uuid not null unique references auction.auctions (id),
  status              text not null default 'open'
                      check (status in ('open', 'countered', 'seller_asked', 'pending_approval', 'agreed', 'failed')),
  top_bid_paise       bigint not null check (top_bid_paise > 0),
  reserve_price_paise bigint not null check (reserve_price_paise > 0),
  -- Overall deadline (database clock): past it the negotiation fails.
  deadline            timestamptz not null,
  -- The offer currently on the table: a dealer (1st, 2nd or 3rd highest) and an amount.
  offer_rank          int check (offer_rank between 1 and 3),
  offer_bid_id        uuid references auction.bids (id),
  offer_dealer_org_id uuid references identity.organisations (id),
  offer_amount_paise  bigint check (offer_amount_paise > 0 and offer_amount_paise % 100000 = 0),
  offer_deadline      timestamptz,
  -- The staff member whose step led to pending_approval (the approver must be someone else).
  proposed_by         uuid references identity.users (id),
  approved_by         uuid references identity.users (id),
  approved_at         timestamptz,
  created_at          timestamptz not null default now(),
  version             int not null default 1,
  check (status not in ('countered', 'seller_asked', 'pending_approval', 'agreed') or (offer_dealer_org_id is not null and offer_amount_paise is not null))
);
create index negotiations_open_idx on auction.negotiations (deadline) where status not in ('agreed', 'failed');

create table auction.negotiation_events (
  id              uuid primary key default gen_random_uuid(),
  negotiation_id  uuid not null references auction.negotiations (id),
  event           text not null,
  actor_type      text not null check (actor_type in ('staff', 'seller', 'dealer', 'system')),
  actor_user_id   uuid references identity.users (id),
  dealer_org_id   uuid references identity.organisations (id),
  amount_paise    bigint,
  note            text check (char_length(note) <= 500),
  occurred_at     timestamptz not null default clock_timestamp()
);
create index negotiation_events_idx on auction.negotiation_events (negotiation_id, occurred_at);
revoke update, delete on auction.negotiation_events from td_app;
create trigger negotiation_events_append_only before update or delete on auction.negotiation_events
  for each row execute function platform.forbid_mutation();
