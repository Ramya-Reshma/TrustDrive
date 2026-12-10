-- Dealer auction v2, part 6: integrity flags for ops review (ADR 0017). Flags never punish automatically.

create table auction.integrity_flags (
  id                  uuid primary key default gen_random_uuid(),
  kind                text not null check (kind in ('linked_dealer', 'bid_pair', 'win_then_default', 'bid_then_claim')),
  dealer_org_id       uuid not null references identity.organisations (id),
  other_dealer_org_id uuid references identity.organisations (id),
  auction_id          uuid references auction.auctions (id),
  details             jsonb not null,
  -- Same finding is recorded once (e.g. 'bid_pair:<org a>:<org b>').
  fingerprint         text not null unique,
  status              text not null default 'open' check (status in ('open', 'dismissed', 'actioned')),
  reviewed_by         uuid references identity.users (id),
  reviewed_at         timestamptz,
  note                text check (char_length(note) <= 500),
  created_at          timestamptz not null default now(),
  version             int not null default 1
);
create index integrity_flags_open_idx on auction.integrity_flags (created_at desc) where status = 'open';
