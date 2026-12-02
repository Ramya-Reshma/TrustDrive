# ADR 0007: Phase 7 (scale & insight): what was built now and what waits for a trigger

- **Status:** accepted
- **Date:** 2026-12-02

## 1. Scope
The roadmap lists Phase 7 as "ongoing", a menu of items most of which are only worth doing once traffic or
the business demands them. Built now, because they pay off immediately and need no new external accounts:

| Item | Why now |
|---|---|
| **Management reports** | Funnel, route outcomes, income/contribution, sales by channel, auction health, stock ageing, dealer performance: needed to run the business from day one |
| **Predicted vs realised margin per car** | Risk R2 ("mispriced direct purchases lose money") is mitigated only if valuation accuracy is tracked per car |
| **Accounting export** | The chartered accountant (decision D2) needs a trial balance and journal; CSV opens in Excel and imports into Tally |
| **Inspector auto-assignment** | Roadmap item; removes a manual daily task as inspection volume grows |

Deferred, with the trigger that would justify each:

| Item | Trigger |
|---|---|
| Dedicated search engine | Postgres search over listings becomes slow (p95 > 300 ms) or needs typo-tolerant text search |
| Redis caching / distributed rate limits | More than one API instance, or rate-limit checks show up in DB load |
| Read replica | Reporting queries measurably slow the primary |
| pHash photo fraud checks | Exact-hash duplicate detection (Phase 2) is evaded in QC findings |
| Bluetooth OBD | Company inspector devices chosen (D6) and an OBD dongle standardised |
| RazorpayX payouts | Payout volume makes manual bank transfers + maker-checker the bottleneck |
| Data warehouse | Reports outgrow the operational database |
| Live auctions | Sealed-bid data shows dealers want live bidding |
| Customer native app | Mobile web conversion data justifies it |

## 2. Reports read the books, not counters
Every money figure comes from journal lines by **accounting date**: income accounts, cost of sales (5100), and
other expense accounts. The report therefore always agrees with the ledger and the trial balance. Operational
counts (funnel, auctions, sales by channel) come from the source tables by event time in India Standard Time
(ranges are `[from 00:00 IST, to + 1 day 00:00 IST)`). Nothing is cached or denormalised.

- **Predicted margin** = valuation retail − refurbishment − holding cost − agreed purchase price (direct
  purchases only; cars that arrived any other way show "—").
- **Realised contribution** = all income − all expense tagged to the car (the same figure as the per-car P&L,
  asserted by a test).
- **Access:** `reports.read` (admin, finance, pricing). The accounting export needs `finance.ledger.read`.

## 3. Accounting export
- Trial balance as of a date (JSON for the screen, CSV for the CA): per account debit, credit and balance on its
  normal side, with a balanced/not-balanced total.
- Journal CSV for a date range: one row per line with entry number, accounting date, narration, account, party,
  vehicle and the entry it reverses.
- CSVs are UTF-8 with a byte-order mark (Excel), RFC 4180 quoting, and cells starting with `= + - @` (other than
  plain numbers) prefixed so spreadsheets don't run them as formulas.

## 4. Inspector auto-assignment
A pure domain rule (`pickInspector`). An inspector is eligible when they:
- cover the job's city (hub city or city-scoped role; unrestricted inspectors cover any city);
- are under their daily cap (profile value, default 6);
- have no job within 30 minutes of the window.

The least-loaded eligible inspector wins, and the response lists every candidate with reasons. Assignment goes
through the normal `assign` path (state machine, audit, outbox notification). Bulk "auto-assign all" processes
unassigned upcoming jobs earliest first. It runs on demand from the Inspections screen; making it automatic on
job creation is a one-line change once ops trusts it.

## 5. Bugs found and fixed while building this
- **Accounting dates shown one day early** on a machine east of UTC (India). The pg driver reads a `date` column as
  local midnight, and `toISOString()` moved it back a day. This affected the journal view from Phase 3 and the new
  export. Fixed by formatting with local calendar parts / `to_char`; a test runs on an IST machine to guard it.
- **Order-dependent Phase 1 test**: it delivered only the 100 oldest queued notifications; other test files now
  leave more than that queued. The test now drains the queue, as the worker does.
