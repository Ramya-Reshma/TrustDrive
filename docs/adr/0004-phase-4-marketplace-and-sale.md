# ADR 0004: Phase 4 (retail marketplace, test drives, reservations, payments, sale) choices

- **Status:** accepted
- **Date:** 2026-12-01
- **Open business decisions this phase builds around:** D2 (GST, needs a CA), D14 (reservation and test-drive policy).

## 1. Defaults chosen while D14 is open
All in `COMMERCE_POLICY` (`packages/domain/src/commerce.ts`), one place to change:
- refundable reservation deposit **₹10,000**, payment hold **30 minutes**, at most **2** live reservations per customer;
- hub test drives only, hourly **10:00–18:00 IST**, bookable from **tomorrow up to 14 days** ahead.
Home test drives, partial refunds, and cancellation fees are not built.

## 2. A car is listed only after a certification inspection made after purchase
The evaluation report describes the car *before* we bought it. Retail customers see a **certification**
report: a new inspection job on the stock unit (`inspection_jobs.inventory_unit_id`), done with the same
inspector app, the same QC (four-eyes) process and the same report versioning. Listing creation refuses
a unit without one, or one with red flags or "not retail eligible".

## 3. Photos: copies, never originals; plates checked by a person
Publishing copies the chosen inspection photos from the private bucket to the public bucket
(`l/{listing}/{media}`), so public URLs never expose private keys and withdrawing a listing never touches
the evidence. Shots of the VIN plate, registration plate and keys are never offered. Automatic number-plate
blurring is **not built**; instead the publisher must confirm (`plates_checked: true`, recorded with their
user id) that no plate or document is readable. Replace with automatic blurring before scaling listings.

## 4. One sales channel per car, enforced by the database
`vehicle.vehicle_channel_locks` has a partial unique index (one unreleased lock per vehicle). Publishing a
listing takes the lock; withdrawing or delivering releases it. Future dealer auctions and owner listings use the
same table, so a car can never be live in two channels at once. Also database-enforced: one live listing per
vehicle, one live reservation per listing, one open gateway order per reservation, no overlapping test drives
for the same car (exclusion constraint), one non-cancelled sale order per vehicle.

## 5. Money: verified captures only, idempotent, refunds automatic
- Payment providers sit behind a `PaymentProvider` port: **Razorpay** (Orders API, Checkout signature,
  webhook signature over the raw body) and a **simulated** provider for development and tests (refused in
  production by config validation). The simulated provider signs results exactly like Razorpay, so the same
  verification code runs.
- Money is recorded only after a **server-side signature check** (checkout callback), a **signed webhook**,
  or **reconciliation** (the worker asks the gateway about every open order each minute). `capture()` locks
  the payment row and is idempotent, so all three paths can race safely. Webhooks are stored once per
  provider event id (`platform.webhook_events`); replays are acknowledged and ignored.
- A capture is honoured while the reservation is still `pending_payment`, even slightly after the
  displayed deadline: the hold only lapses when the job expires it (after reconciling). A capture that
  arrives for an expired or cancelled reservation is **recorded and then refunded in full automatically**.
- Refunds call the gateway outside any database transaction, then record the result; failures are retried
  by the job (up to 8 attempts) and stay visible as `requested` with the last error.
- The sale balance is paid by bank transfer and recorded by **finance** (`commerce.payment.record`) with its
  UTR; a reference can only be used once. A single person records receipts (incoming money); payouts keep
  maker-checker.

## 6. Ledger postings
| Event | Entry |
|---|---|
| Deposit captured | Dr 1100 Razorpay clearing / Cr 2100 customer deposits |
| Balance received | Dr 1110 bank / Cr 2100 customer deposits |
| Deposit refunded | Dr 2100 / Cr 1100 |
| Delivery: revenue | Dr 2100 agreed price / Cr 4100 vehicle sales |
| Delivery: cost of sale | Dr 5100 / Cr 1200 and 1210 (the car's whole capitalised cost) |

Revenue is recognised **at delivery** (control passes to the buyer), not at payment. All postings are in the
same transaction as the business change and carry the vehicle id, so per-vehicle P&L is complete after the
sale. **No GST, TCS or gateway-fee lines yet** (D2): gateway fees will be posted to 5500 from settlement
reports once the CA confirms the treatment.

## 7. Not built in this phase
Customer KYC and sale documents (Form 29/30 for the buyer, invoice PDF), financing/loan partners, sale-order
cancellation after the deposit is applied, home test drives, enquiry inbox screen (enquiries create ops tasks),
search by city via the UI (API supports it), SEO server rendering of car pages.
