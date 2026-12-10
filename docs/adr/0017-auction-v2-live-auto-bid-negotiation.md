# ADR 0017: Dealer auction v2: live auctions, auto-bid, negotiation, post-win

Date: 2026-12-10 · Status: accepted · Builds on ADR 0005 (sealed-bid auctions) · Open decisions: D2 (GST), D3 (money flow, default kept)

## Context

ADR 0005 gave dealers sealed bids with a fixed deadline. Dealers expect what the large used-car partner platforms
offer: short live auctions, auto-bid, the inspection report before bidding, a deposit-backed buying limit, alerts for
wanted cars, negotiation when the price is short of the seller's target, payment after a physical check, delivery with
documents, and a named account manager. TrustDrive's own brand and wording are used; nothing is copied.

## The hard rule

**Dealers buy cars only by winning an auction.** There is no buy-now, no fixed-price dealer catalogue and no direct
dealer offer.

- Route 4 (the trade marketplace) is behind `TRADE_MARKETPLACE_ENABLED`, **off by default**. Off: the route is never
  eligible in routing; every `/dealer/trade*` and `/ops/trade-purchases*` endpoint answers 404; creating a trade
  listing is refused; the web hides the catalogue and the trade options (`GET /v1/features` tells it). The code and its
  tests stay (tests run with the flag on); `trade-disabled.test.ts` proves every path is closed when it is off.
- A car that did not sell, and aged stock, go back into **another auction** (re-auction), never to a fixed-price sale.

## Decisions and defaults (all in `AUCTION_POLICY`, `packages/domain/src/auction.ts`)

1. **Formats.** `auction.auctions.format` is `live` or `sealed`; **sealed when omitted**, so existing clients and tests
   are unchanged. Live: open ascending, 30 minutes by default (10–120). Sealed stays for special cases.
2. **Increment ladder** (snapshotted on each auction): ₹1,000 below ₹2 L, ₹2,000 to ₹5 L, ₹5,000 to ₹10 L, ₹10,000
   above. Bids stay whole thousands of rupees.
3. **Anti-sniping** (live only): a valid bid, manual or automatic, in the last 2 minutes extends the end to now + 2
   minutes, at most 10 times, never past `hard_end_at`. Decided with the database clock inside the bid transaction;
   broadcast to everyone.
4. **Lateness is the database's call.** Every bid transaction locks the auction row and checks `clock_timestamp()`
   first, before anything else (so a late bid is "closed" whatever else is wrong with it). The close loop
   (`closeDue`, every 5 s in the worker beside the minute cron) is idempotent and re-checks the end under the row lock,
   so a delayed or stopped loop can never let a late bid in.
5. **Auto-bid** (`resolveProxyBids`, pure, in `packages/domain`): a private maximum; the system bids one increment at a
   time, only as needed, never above it. Two maximums: price = lower + one increment, capped at the higher; equal
   maximums: the earlier one wins. A manual bid is resolved against every auto-bid in the same transaction. Steps are
   real bids (`source = 'auto'`). Raise freely, lower only above the current price, cancel while live. A maximum is
   visible only to its dealer (the API shape has no field for anyone else's). Only the top few maximums are evaluated
   per bid (widened when a left-out one could matter), which keeps a bid cheap with hundreds of auto-bidders.
6. **Buying power.** The refundable deposit (₹25,000, derived from the ledger) × 40 = ₹10 L. The sum of a dealer's
   leading bids and awarded-but-unpaid cars must stay within it ("Top up your deposit to bid more"); auto-bid steps are
   capped by it. A per-dealer multiplier override exists. Top-up goes through the payment gateway (signature checked,
   webhook and reconciliation, posted once: Dr 1100 / Cr 2400). A refund is requested by the dealer, decided by finance,
   paid through the payouts module (Dr 2400 / Cr bank), and refused while the dealer has open bids, awards or unpaid
   invoices.
7. **Reserve and negotiation.** Each auction has a hidden `reserve_price`. Top bid ≥ reserve: to the seller as before
   (OTP). Below: the auction waits in `negotiation`. Staff with `auction.negotiate` send a counter-price (above the
   dealer's bid, up to the reserve) to the 1st, 2nd or 3rd bidder, who answers within 2 hours; ask the seller to accept
   a bid; or, for our own stock, propose accepting one. **Anything agreed below the reserve needs a second staff member**
   (`SINGLE_OPERATOR_MODE` lets the admin, as everywhere). The negotiation has a 24-hour deadline; every step is an
   append-only event. Seller and dealer never learn who the other is. An award at a negotiated price records
   `via_negotiation`, with the buyer's premium from the rule snapshotted at award.
8. **Post-win** (live auctions; state machine `post_win`): `awarded → pdi_scheduled → pdi_done → payment_pending → paid →
   delivered → completed`, with `mismatch_claimed` and `defaulted`.
   - Confirm within 24 h (existing). Pre-delivery inspection (PDI) within 24 h by the dealer or by staff for them.
   - A **mismatch claim** (items from the report, description, photos) is reviewed by a QC lead: reject, re-price
     (the premium is recalculated from the final price with the snapshotted rule; the seller's car raises an ops task
     to tell the seller; the seller's consent to a re-price is not automated) or cancel the deal **without penalty**.
     A claim under review is never defaulted.
   - Payment within 48 h. D3 is kept: for a seller's car the dealer pays the seller and ops record the reference; for
     our stock the dealer pays TrustDrive (online or by bank transfer with a UTR). **The stock sale is posted and
     invoiced when payment becomes due** (Dr 1310 / Cr 4100), not at completion. A default after that reverses it and
     cancels the invoice.
   - Delivery at the hub or at the doorstep (slot, address, person, checklist, photos, documents: RC, insurance, keys,
     service book, NOC, Form 35). Delivery completes the deal through the same code as sealed completion: buyer's
     premium posted and invoiced, **ownership moves and the RTO transfer starts with the dealer as new owner**, cost of
     sale for stock. Every posting is idempotent per result.
   - A missed confirm, PDI or payment deadline defaults the dealer through the existing penalty (₹10,000 from the
     deposit), strike (3 suspend) and next-bidder logic. Job `auctions.postwin` also sends one reminder per deadline.
9. **Re-auction.** `no_sale` (no bids, seller rejects, negotiation fails, every bidder defaults) → ops relaunch with a
   suggested start (the last top bid, else the previous start less 5%), `attempt_number` and `previous_auction_id`, at
   most 3 attempts, one relaunch per auction. A seller's car is also offered the other routes (TrustDrive buys, owner
   listing) through the existing route decision; a relaunch needs the auction route chosen again. Stock: re-auction only.
10. **Runs.** Ops group cars into a run (name, start, city or pan-India, stagger): all start together, the n-th ends n ×
    120 s later.
11. **Discovery and alerts.** The dealer feed (Live now, Upcoming, My bids, Won, Lost, Watching; filters for make, model,
    year, km, fuel, transmission, body type, price, city, score; sorts) is filtered and sorted in SQL. **Price filters
    and sorts use the start price for sealed auctions**, so a sealed auction's secret price cannot be probed. Watchlist;
    saved wanted-car alerts (max 10); job `auctions.alerts`: matches (under the daily cap of 5), watched auctions starting
    in 15 minutes, auctions ending in 2 minutes. The car's page adds the challan check (a simulated provider in
    development, same adapter pattern as the registration lookup), registration facts, and the vehicle timeline; owner
    names are never included; service history is "not on file" (not captured yet).
12. **Real-time updates.** Server-Sent Events: `GET /v1/dealer/auctions/stream?ids=`, `/v1/me/auctions/:id/stream`,
    `/v1/ops/auctions/:id/stream`. `NOTIFY auction_events` is issued **inside** the bid/status transaction (delivered
    only after commit, never for a rolled-back bid), carries no names or amounts, and reaches every API instance
    listening; each instance builds **per-audience events** (dealers through `dealerViewOfAuction`, the single function
    that decides what a dealer may see; sellers get price and count; staff get names). Events: `bid_placed`, `extended`,
    `closed`, `result`, `hello` (reconnect: the client re-fetches), `ping`; all carry the server time. Polling every 5 s
    is the fallback. Sealed bids are never broadcast. The Next.js proxy needs `no-transform` and no buffering: the API
    sends both.
13. **Integrity.** A dealer who is the seller, shares the seller's phone (same account) or belongs to the seller's
    organisation is **blocked** (left out of the invitations and refused at the bid). A shared PAN last-4 or GSTIN, two
    dealers who only ever bid against each other, repeated win-then-default, and win-then-claim are **flags for ops
    review** (nightly job `auctions.integrity`); nothing is punished automatically. Per-dealer bid rate limit (30 a
    minute); every live bid and auto-bid carries an `Idempotency-Key`.
14. **Notifications** through the outbox and the notification centre, each person's channel preferences applying,
    deadlines also by SMS: outbid, auto-bid maximum reached, ending in 2 minutes, won / lost, counter-offer, PDI and
    payment due and reminders, delivery booked, claim decided, deposit low and topped up; for sellers: live,
    negotiating, decision needed, sold.
15. **Back office.** `/ops/auctions` (list and runs), `/new` (with guidance: valuation, how similar cars did, who is
    invited and why others are not), `/[id]` (live monitor), `/negotiations`, `/post-win`, `/integrity`; dealer cards
    show buying limit, record at auction and the key account manager (role `dealer_kam`; the dealer sees their name and
    phone); the reports page gains the auction report.

## Where the spec and the code differ on purpose

- Counter-offers are addressed by auction id (`/dealer/counter-offers/:auctionId/accept|decline`), not result id: there
  is no result yet. Post-win endpoints are addressed by result id (`/dealer/results/:id/...`) as specified.
- The `Idempotency-Key` is optional for **sealed** bids (existing clients and tests send none) and required for live
  bids, auto-bids and every other new mutating endpoint.
- The "linked dealer" PAN check compares only the last 4 characters (all that is stored).
- Claim photos use the existing `dealer_document` upload context.

## Not built (deliberately)

Seller consent to a re-price after a claim (an ops task instead); service-history capture; a real challan provider
(adapter and simulator only); GST lines (still off, decision D2); push notifications to phones (WhatsApp/SMS/in-app only);
the dealer mobile app (web only); per-auction increment ladders beyond the default in the web form.

## Performance (measured locally, one process for server and client)

Spread over the final window, 200 dealers: p50 11 ms, p95 72 ms. 20 auctions in parallel, 10 bidders each: p95 58 ms.
A one-second burst of 200 bids on **one** auction queues on its row lock by design (about 10 ms each): p95 about 1.6 s;
correctness (no lost or doubled bid, right winner, anti-sniping within limits, no late bid) is asserted there too.
