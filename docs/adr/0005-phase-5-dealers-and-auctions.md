# ADR 0005: Phase 5 (dealers & sealed-bid auctions) choices

- **Status:** accepted
- **Date:** 2026-12-02
- **Open business decisions this phase builds around:** D3 (money flow for Routes 2–4), D4 (auction format,
  deposits, penalties, premium), D2 (GST).

## 1. Defaults chosen while D3 / D4 are open
All tunable in one place (`AUCTION_POLICY` in `packages/domain/src/auction.ts`, and the versioned
`finance.commission_rules` table):
- **Format:** sealed bid with a fixed deadline. Re-bids allowed (a dealer can only raise their own bid by the
  minimum increment, default ₹2,000). Bids are whole thousands of rupees. No anti-sniping extension.
- **Duration:** 1–72 hours, chosen by ops. **Seller decision window:** 24 hours after bidding ends. Bids are
  binding until then (shown to dealers before they bid).
- **Dealer security deposit:** ₹25,000, refundable. **Default penalty:** ₹10,000 from the deposit plus a strike;
  3 strikes suspend the dealer automatically.
- **Winner confirmation:** within 24 hours of the award, else the winner defaults and the next bidder is
  offered to the seller (new 24-hour window).
- **Buyer's premium v1 (paid by the dealer):** up to ₹3 L → ₹5,000; up to ₹6 L → ₹8,000; up to ₹10 L → ₹12,000;
  above → 1.5% capped at ₹25,000. GST rate is stored on the rule (18%) but **not posted** until D2 is decided.
- **Money flow (D3 default):** for a seller's car the **dealer pays the seller directly** at handover. Ops record
  the payment reference; Trust Drive never holds the seller's money and invoices only the premium. For Trust
  Drive's own stock the dealer pays Trust Drive (receivable 1310, cleared by finance receipts).
- **Route eligibility:** dealer auction is available in routing rules v2 when the report score ≥ 4.0 and at least
  **2 eligible dealers** operate in the case's city.

## 2. Sealed means sealed: enforced in the API shape, verified by tests
- A dealer's view contains only their own bid, their minimum next bid and a rank flag (`highest` /
  `not_highest`). Never another dealer's amount or identity. Tests assert the competing amount and name never
  appear in the dealer's responses.
- The seller sees the top amount and the number of bidders only after bidding closes, never a dealer's identity.
- Staff (`auction.manage`) see every bid with the dealer's name.

## 3. Bid integrity
- Each bid locks the auction row and validates against the **database clock** (`clock_timestamp()`), so a late
  bid is refused whatever the client's clock says. The client shows a countdown corrected by the server time.
- One current bid per dealer (partial unique index); earlier bids stay as history with status `outbid`. Bid
  amounts and times are immutable (only `status` is updatable by the application role).
- Bids carry an `Idempotency-Key`; a retried request does not create a second bid.
- Invitations are frozen at scheduling with an eligibility snapshot; only invited dealers can see or bid. At bid
  time the dealer must still be active with a full deposit.

## 4. Time-driven lifecycle
A worker job (`auctions.tick`, every minute) moves auctions by the clock: scheduled → live → closed → awaiting
seller (or no sale), lapses unanswered seller decisions, and defaults unconfirmed winners. No sale releases the
sales-channel lock, returns stock to `ready`, and ends the seller's route so the case goes back to a route decision.

## 5. Dealer KYC and identity
- Dealers are organisations (`identity.organisations` + party + members). Self-service application with GSTIN
  certificate, PAN and cancelled cheque (restricted media). Staff verify each document (not the uploader),
  then activate. Activation grants members the **organisation-scoped** `dealer_member` role.
- Deposit held and amount owed are **derived from the ledger** (2400 and 1310 balances per dealer party). No
  counters to drift.

## 6. Ledger postings
| Event | Entry |
|---|---|
| Dealer deposit received | Dr 1110 bank / Cr 2400 dealer deposits |
| Award completed (premium) | Dr 1310 dealer receivable / Cr 4200 commission income (+ `commission_postings` row with rule snapshot) |
| Stock sold to dealer | Dr 1310 / Cr 4100 sale price; Dr 5100 / Cr 1200, 1210 cost of sale |
| Commission / vehicle payment received | Dr 1110 / Cr 1310 |
| Winner default penalty | Dr 2400 / Cr 4400 penalty income |

## 7. Found and fixed in this phase: scheduled jobs never ran
pg-boss 10 sends cron jobs through an internal queue (`__pgboss__send-it`) that it creates when the worker
starts. It swallows the error if creation fails. The worker runs as the restricted `td_app` role, which cannot
create tables, so the queue never existed and **no scheduled job had ever run** (offer expiry, payment
reconciliation, notification sweeps). Integration tests call the job services directly, so they did not catch it.
Fix: the migrator creates the internal queue. The test database is now installed exactly like production, and a
test asserts every queue exists. Also fixed: the API keeps idle connections open longer than the proxy in front
(65 s), removing intermittent "socket hang up" 500s through the Next.js proxy.

## 8. Not built in this phase
Live (English) auctions and anti-sniping, dealer deposit refunds and withdrawal, push/WhatsApp notifications to
dealers (events are emitted on the outbox), seller consent to auction terms before scheduling, ops approval for
accepting below reserve, multi-city dealer onboarding in the UI (the API supports several operating cities),
dealer invoices (PDF).
