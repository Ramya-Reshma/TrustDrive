# ADR 0006: Phase 6 (owner listings and the dealer trade marketplace) choices

- **Status:** accepted
- **Date:** 2026-12-02
- **Open business decisions this phase builds around:** D3 (money flow), D9 (inspection for owner listings),
  D10 (meaning of "dealer marketplace"), D2 (GST).

## 1. Defaults chosen while D3 / D9 / D10 are open
- **D9:** owner listings require a Trust Drive inspection report (it is the brand promise). Route eligibility:
  score ≥ 6.0 and no red flags (routing rules v3).
- **D10:** the "dealer marketplace" is a **B2B fixed-price catalogue visible only to verified dealers**
  (`channel = 'trade'`, `audience = 'dealers'`), not dealers listing to consumers. Eligible when ≥ 1 active dealer
  operates in the city. It serves seller cars (e.g. after an auction with no sale) and Trust Drive's aged stock.
- **D3:** **no buyer money passes through Trust Drive for cars we do not own.**
  - Owner listings: buyers enquire and book test drives; reservations with a deposit are refused for owner
    listings (`LISTING_NOT_ELIGIBLE`). The buyer pays the owner directly.
  - Trade purchases of a seller's car: the dealer pays the seller directly; Trust Drive invoices its premium.
  - Trade purchases of our stock: the dealer owes Trust Drive (1310), cleared by finance receipts.
- **Fees (versioned `finance.commission_rules`, snapshotted on the agreement / purchase):**
  - owner success fee paid by the seller: 2% of the sale price, min ₹5,000, max ₹15,000;
  - trade buyer's premium paid by the dealer: the same slabs as the auction premium.
  GST rates are stored, **not posted**, until D2 is decided.
- **Durations:** owner listings run 30 days, trade listings 14 days, then expire (job `listings.expire`, every 5
  minutes) and release the car's sales channel. Renewal requires an inspection report ≤ 90 days old.

## 2. Owner listing agreement
The seller must accept the listing agreement (terms version `owner-listing-v1`: duration, fee, buyers pay the
owner, no fee if unsold) with a **step-up OTP bound to that listing**, before staff can publish. The acceptance
is an append-only record with the fee rule snapshot, IP and user agent.

## 3. Owner sale
Staff record the sale when the owner sells to a buyer met through Trust Drive. A signed transfer form (Form
29/30 upload) is required. One transaction:
- the listing is marked sold;
- an owner sale record with the fee is created;
- the fee is posted Dr 1300 seller receivable / Cr 4210 (plus a `commission_postings` row);
- ownership moves seller → buyer;
- the channel lock is released;
- the case route succeeds;
- live test drives are cancelled.

## 4. Trade "buy now"
- The dealer confirms with a step-up OTP bound to the listing. The purchase locks the listing row, so the first
  confirmed dealer wins; the second gets `ALREADY_RESERVED` / 404.
- Other dealers never learn who bought it (the listing disappears from their catalogue).
- Completion: premium Dr 1310 / Cr 4220; for our stock also the sale Dr 1310 / Cr 4100 and cost of sale; ownership
  moves to the dealer.
- Cancellation returns the car to the marketplace. If the dealer is at fault: a deposit penalty (Dr 2400 / Cr 4400)
  and a strike, as with auctions.

## 5. One car, one history
The roadmap's done-when — *Route 2 no sale → Route 4 trade listing → sold to a dealer without duplicate records,
with full history visible* — is an integration test. It checks:
- one vehicle row and one case;
- ownership ends with the dealer;
- the premium is posted once;
- `GET /v1/ops/vehicles/:id/history` builds a single timeline from leads, inspections, route decisions, auctions,
  listings, purchase/sale orders, trade purchases, owner sales and ownerships.

Guards added: a route cannot be ended while its owner/trade listing is live.

## 6. Test infrastructure: the real cause of Phase 5's "slow under load" timeouts
The test client opened a new HTTP listener and socket per request. Once the suite made a few thousand requests,
Windows ran out of ephemeral ports (`EADDRINUSE`) and requests stalled until tests timed out. ADR 0005 attributed
this to machine load; that was wrong. Tests now listen once and reuse connections (keep-alive agent). The API's
keep-alive settings now live in `createApp`, so tests and production share them.

## 7. Not built in this phase
- invoicing and collecting the seller's success fee (the receivable is posted; collection is manual);
- owner KYC beyond the existing OTP identity and documents on the case;
- seller self-service price changes or withdrawal (staff do it on request);
- buyer-side documents for owner sales;
- dealer-to-consumer listings (D10 alternative);
- automatic re-inspection booking on renewal.
