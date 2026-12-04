# ADR 0003: Phase 3 (valuation, routing, direct purchase, ledger) choices

- **Status:** accepted
- **Date:** 2026-12-01
- **Open business decisions this phase builds around:** D1 (launch routes), D2 (GST, needs a CA), D7 (price data).

## 1. Defaults chosen while D1 / D2 / D7 are open
- **D1, routes:** only *direct purchase* can be selected. Dealer auction, owner listing and trade listing are
  evaluated and shown with "not available yet" (rule set v1, `available: false`), so turning them on later is
  a configuration change plus their own workflows (Phases 5–6).
- **D7, price data:** valuation model `v1-manual-retail`. A pricing manager enters the expected retail price;
  the system derives refurbishment from the inspection report, then
  `max purchase = retail − refurbishment − holding cost − retail × target margin`. Cost tables, holding cost
  and target margin live in the versioned routing rule set, not in code. Replace the manual retail input
  when a price-data provider is chosen.
- **D2, tax:** the ledger posts **no GST lines**. Account 2500 exists; once a chartered accountant confirms the
  treatment (likely the used-goods margin scheme), tax lines are added to the posting rules. Purchases
  already carry everything needed (purchase price per vehicle).

## 2. Ledger posts in the business transaction (not via the outbox)
`docs/architecture/07-finance.md` described finance as an outbox consumer. Implemented instead: business
services call `LedgerService.post()` inside their own database transaction. A money record therefore exists
**if and only if** the business change committed, with no window where a purchase exists without its entry.
The dependency direction stays business → finance; finance never calls business modules. Posting is
idempotent per business event (`idempotency_key`, e.g. `purchase.committed:<po>`).
The database enforces the rest: a deferred constraint trigger rejects any entry whose debits ≠ credits; grants
and triggers make journal tables append-only; corrections are reversal entries.

## 3. When the purchase is recognised
The purchase is posted (Dr 1200 inventory / Cr 2200 seller, 2210 lender) when **all required documents are
verified** (`ready_for_payment`): that is when the deal is firm and payables exist. Payouts then settle the
payables (Dr 22xx / Cr 1110 bank). Cancelling before payment reverses the entry; cancelling after any payout
is blocked until finance recovers the money.

## 4. Four-eyes controls
- Offer approval: approver ≠ creator (offers above the maximum purchase price or ₹15 L).
- Document verification: verifier ≠ uploader.
- Expense approval and payout approval: approver ≠ creator (also a database CHECK).
- Route overrides need `acquisition.route.override` and a written reason.

## 5. Seller acceptance
Acceptance requires a fresh OTP **bound to the user and to `offer.accept:<id>`**; it cannot be used to log in or
to accept a different offer. Validity is checked against database time inside the transaction; an expired
offer is marked expired and the seller gets `410 OFFER_EXPIRED`. A worker job expires the rest every minute.
Step-up codes have their own cooldown and hourly cap, separate from login codes.

## 6. Row locks scoped to the target table
`SELECT … FOR UPDATE` on a join locks every joined table, which fails on append-only tables (e.g. valuations)
where the app role has no UPDATE right. Locks name their table (`FOR UPDATE OF o`).

## 7. Not in this phase
Refurbishment job tracking (tasks, vendors) beyond expenses; bank payout API (payouts are recorded manually
with a UTR); RTO transfer tracking beyond `rto_transfer_status = pending`; accounting export; overhead
allocation for net profit (D12).
