# 07: Financial Architecture

All content is **[Proposed]**. Tax treatment items are flagged **[Needs CA]**: they must be confirmed
by a chartered accountant before Phase 3 (decision D2).

## 1. Is a ledger-based system required?

**Yes: a double-entry ledger from the first rupee.** Reasons:
- A used-car dealer's profit is thin (often a few percent). Per-vehicle profit must include purchase,
  refurb, logistics, RTO, commissions and refunds. Spreadsheet-style "amount" columns scattered across
  tables can't be reconciled or audited.
- Deposits, refunds and seller payouts create **liabilities**, which single-entry tracking hides.
- Immutability and traceability ("prevent silent edits") come naturally: entries are append-only,
  corrections are reversals.

**Scope boundary (important):** this is an **operational sub-ledger**, not a replacement for the
company's statutory accounting. Summarised journals are exported to Tally/Zoho Books (later) where
the CA files GST/ITR. This avoids building a full accounting package.

## 2. Building blocks

| Concept | Table | Notes |
|---|---|---|
| Chart of accounts | `ledger_accounts` | Small, stable list (below) |
| Journal entry | `journal_entries` | One business event; immutable; `source_type/source_id` link to the business record; `idempotency_key` = `{event_type}:{source_id}` so replays never double-post |
| Journal lines | `journal_lines` | Debit or credit in paise, **tagged with dimensions**: `vehicle_id`, `case_id`, `route`, `party_id`, `inventory_unit_id`, `sale_order_id`, `cost_centre_id` |
| Balance rule | deferred constraint trigger | Σdebit = Σcredit per entry, else the transaction fails |
| Reversal | new entry with `reverses_entry_id` | Original stays; reversal mirrors lines; both visible |
| Period lock | `fiscal_periods` | Entries can't be posted into a `closed` period; corrections go into the current period with a reference |
| Business documents | `payments`, `refunds`, `payouts`, `expenses`, `commission_postings` | Each posts exactly one entry (or one per state change) via events |

### 2.1 Chart of accounts (initial)

| Code | Account | Type |
|---|---|---|
| 1100 | Bank: Razorpay settlement (clearing) | Asset |
| 1110 | Bank: current account | Asset |
| 1200 | Vehicle inventory (at cost) | Asset |
| 1210 | Capitalised refurbishment | Asset |
| 1300 | Receivable: customers | Asset |
| 1310 | Receivable: dealers (commission, trade purchases) | Asset |
| 2100 | Customer deposits held (reservations) | Liability |
| 2200 | Payable: sellers | Liability |
| 2210 | Payable: lenders (loan payoffs) | Liability |
| 2300 | Payable: vendors | Liability |
| 2400 | Dealer security deposits held | Liability |
| 2500 | GST output payable **[Needs CA]** | Liability |
| 4100 | Vehicle sales revenue | Income |
| 4200 | Commission income: dealer auctions | Income |
| 4210 | Commission income: owner listings | Income |
| 4220 | Commission income: trade marketplace | Income |
| 4300 | Add-on revenue (warranty, RSA, service packs) | Income |
| 4400 | Penalty income (dealer defaults) | Income |
| 5100 | Cost of vehicles sold | Expense |
| 5200 | Inspection cost | Expense |
| 5300 | Logistics | Expense |
| 5400 | RTO / documentation | Expense |
| 5500 | Payment gateway fees | Expense |
| 6100 | Marketing | Expense |
| 6200 | Refund losses / write-offs | Expense |

## 3. Posting rules (event → journal entry)

Amounts symbolic. Every line carries `vehicle_id` + `route` + `party_id` where applicable.

| Event | Debit | Credit |
|---|---|---|
| `purchase.completed` (Route 1) | 1200 Inventory (price) | 2200 Payable seller (net) + 2210 Payable lender (loan payoff) |
| `payout.paid` (seller / lender) | 2200 / 2210 | 1110 Bank |
| `expense.approved` refurb (capitalised) | 1210 Capitalised refurb | 2300 Payable vendor |
| `expense.approved` inspection/logistics/RTO | 5200 / 5300 / 5400 (tagged vehicle) | 2300 Payable vendor (or 1110 if paid) |
| `payment.captured` reservation deposit | 1100 Razorpay clearing | 2100 Customer deposits held |
| Gateway fee on settlement | 5500 Gateway fees + 1110 Bank (net) | 1100 Razorpay clearing |
| `sale.completed` (retail) | 2100 Deposits held (deposit applied) + 1300/1100 (balance) | 4100 Sales revenue (+ 2500 GST **[Needs CA]**) |
| Same event: cost recognition | 5100 Cost of vehicles sold | 1200 Inventory + 1210 Capitalised refurb (for that vehicle) |
| `refund.processed` (reservation cancelled) | 2100 Deposits held | 1100 Razorpay clearing / 1110 |
| `sale.returned` (money-back) | Reversal of sale + COGS entries (new entries referencing originals) | — |
| `auction.completed` commission | 1310 Receivable dealer | 4200 Commission income (+ 2500 GST) |
| `trade.completed` commission | 1310 | 4220 |
| `owner_sale.confirmed` success fee | 1300 Receivable seller | 4210 |
| Dealer deposit received | 1110 | 2400 Dealer deposits |
| Dealer default penalty | 2400 Dealer deposits | 4400 Penalty income |
| Marketing spend (not vehicle-specific) | 6100 (cost centre = campaign/city) | 2300 / 1110 |

## 4. Profit per vehicle

```
Gross profit (Route 1)  = Sales revenue(4100) + add-ons(4300)
                          − COGS(5100: purchase + capitalised refurb)
Contribution margin     = Gross profit − (5200 inspection + 5300 logistics + 5400 RTO
                          + 5500 gateway + 6200 refund losses) tagged to the vehicle
Net profit per vehicle  = Contribution − allocated overheads (marketing, hub rent, salaries)
```
- Gross and contribution margin are **exact** queries over `journal_lines WHERE vehicle_id = $1`.
- Net profit needs an **allocation method** for overheads (per vehicle sold in the month, per day in
  stock, or none). That's a business decision (D12). Allocations are posted as separate monthly
  entries with `entry_type = 'allocation'`, so they can be reversed and re-run without touching operational entries.
- For Routes 2–4 the per-vehicle result is commission income − vehicle-tagged costs (inspection, logistics).
- `reporting.vehicle_pnl` view materialises this per vehicle, route, city and month.

## 5. Traceability

Every journal line can be traced to:
- **vehicle** (`vehicle_id`), **business route** (`route`, `case_id`),
- **business transaction** (`journal_entries.source_type/source_id` → purchase order, sale order, payment, expense…),
- **party** (`party_id`: seller, buyer, dealer, vendor, lender),
- **actor** (`posted_by`, and the source record's audit trail).

## 6. Immutability controls

1. `app_rw` has INSERT/SELECT only on `journal_entries`/`journal_lines`; triggers block UPDATE/DELETE.
2. Business documents that drive postings (`payments`, `refunds`, `payouts`, `expenses` once `posted`)
   can only move forward in their state machines; amounts can't change after approval.
3. Manual journal entries (adjustments) need `finance` + a second approver, a reason and an attachment.
4. Nightly integrity job: every entry balances; Σ(account balances) consistent; every `posted`
   business document has exactly one entry (by `idempotency_key`); Razorpay settlement report reconciled
   against 1100 clearing. Any mismatch alerts finance.
5. Later: hash-chain over entries for tamper evidence.

## 7. Payments, refunds, payouts

- **Collections** (reservation deposit, balance, dealer payments) via Razorpay Orders; one open order per
  reservation; status driven by **webhooks + reconciliation polling** (never by the browser redirect alone).
- **Refunds**: `refunds` row (requested → processing → processed/failed), Razorpay refund API with an
  idempotency key; failures retried with backoff, then escalated to finance with manual bank-transfer
  fallback. Ledger is posted only on `processed`.
- **Payouts** to sellers/lenders: day 1 manual bank transfer recorded with UTR (approval by finance,
  maker-checker); later RazorpayX Payouts API.
- **Money in Routes 2–4** (decision D3): recommended launch model is that Trust Drive does **not**
  hold buyer funds for third-party sales; the dealer/buyer pays the seller directly, and Trust Drive
  invoices commission. Holding funds on behalf of others may need a payment-aggregator/escrow structure
  under RBI rules **[Needs legal]**.

## 8. Tax notes **[Needs CA]**
- Used-car sales by a registered dealer may use the **GST margin scheme** (GST on the margin between
  sale and purchase price where no input tax credit is claimed). This directly affects how 4100/2500
  postings are computed and needs per-vehicle purchase price, which the ledger already tracks.
- Commission/fees are services and attract GST on the full fee.
- TCS/TDS applicability on high-value vehicle sales and dealer payments must be confirmed.
- The posting engine computes tax lines via a versioned `tax_rules` config so CA-confirmed rules can be
  changed without code changes.


## Auction v2 postings (ADR 0017)

| Event | Entry |
|---|---|
| Dealer deposit top-up (gateway) | Dr 1100 gateway clearing / Cr 2400 dealer deposits (once per top-up) |
| Deposit refund paid | Dr 2400 / Cr 1110 bank, through the payouts module |
| Stock sold at auction: payment becomes due | Dr 1310 / Cr 4100, vehicle invoice issued |
| Dealer pays for stock (online or bank) | Dr 1100 or 1110 / Cr 1310, applied to that invoice |
| Re-price after a mismatch claim | premium and price recalculated from the snapshotted rule before payment is requested |
| Default after PDI or at payment | penalty Dr 2400 / Cr 4400; a stock sale already posted is reversed and its invoice cancelled |

Every posting is idempotent per event and balanced. GST lines stay off until decision D2.
