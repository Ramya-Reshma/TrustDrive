# Trust Drive: Architecture

Trust Drive is a mobile-first used-car marketplace and vehicle acquisition platform.
These documents refine the original plan ([../APP_OVERVIEW.md](../APP_OVERVIEW.md)) into
an architecture for a real business. No application code exists yet.

**Labels used throughout**
- **[Observed]**: seen directly (e.g. the rea network capture of a competitor's public site, or the original plan's text).
- **[Inferred]**: a reasonable conclusion from observations, not verified.
- **[Proposed]**: our design decision.

Anything about competitor internals is at most *inferred*. None of the design depends on it.

---

## Document map

| # | Deliverable | File |
|---|---|---|
| 1 | Executive architecture summary | this file, section 1 |
| — | Critical review of the original plan | this file, section 2 |
| 2 | Final recommended technology stack | [01-system-and-stack.md](01-system-and-stack.md#2-technology-stack-review) |
| 3 | System architecture diagram | [01-system-and-stack.md](01-system-and-stack.md#3-system-architecture) |
| 4 | Module architecture | [02-modules.md](02-modules.md) |
| 5 | Vehicle lifecycle diagram | [03-lifecycle-and-routing.md](03-lifecycle-and-routing.md#1-vehicle-lifecycle-model) |
| 6 | Acquisition routing diagram | [03-lifecycle-and-routing.md](03-lifecycle-and-routing.md#3-acquisition-and-routing-engine) |
| 7 | Dealer bidding workflow | [03-lifecycle-and-routing.md](03-lifecycle-and-routing.md#5-dealer-bidding-auction) |
| 8 | Inspection workflow | [04-inspection-qc-offline.md](04-inspection-qc-offline.md#2-inspection-workflow) |
| 9 | QC approval workflow | [04-inspection-qc-offline.md](04-inspection-qc-offline.md#5-qc-approval-workflow) |
| 10 | Offline synchronization architecture | [04-inspection-qc-offline.md](04-inspection-qc-offline.md#6-offline-synchronization-architecture) |
| 11 | Role-permission matrix | [06-security.md](06-security.md#2-role-permission-matrix) |
| 12 | Database entity definitions | [05-data-model.md](05-data-model.md) |
| 13 | Mermaid ER diagram | [05-data-model.md](05-data-model.md#4-er-diagram) |
| 14 | API structure and endpoint examples | [08-api-and-flows.md](08-api-and-flows.md) |
| 15 | Financial architecture | [07-finance.md](07-finance.md) |
| 16 | Security architecture | [06-security.md](06-security.md) |
| 17 | Edge-case handling | [09-edge-cases.md](09-edge-cases.md) |
| 18 | Development roadmap | [10-roadmap-risks-decisions.md](10-roadmap-risks-decisions.md#1-development-roadmap) |
| 19 | Risk register | [10-roadmap-risks-decisions.md](10-roadmap-risks-decisions.md#2-risk-register) |
| 20 | Decisions to finalize before development | [10-roadmap-risks-decisions.md](10-roadmap-risks-decisions.md#3-decisions-to-finalize-before-development) |

---

## 1. Executive architecture summary

**Shape: a modular monolith.** One TypeScript backend (NestJS) is split into strictly bounded
modules that each own their own Postgres schema. Three clients use it:
1. **Customer + back-office web**: Next.js, responsive and mobile-first.
2. **Inspector app**: React Native / Expo, offline-first.
3. **Dealer portal**: part of the web app, behind its own role.

The team splits services out only when a module has a measured, independent scaling or
release need. Microservices on day 1 would add distributed transactions, and transactional
integrity is the core risk here (one vehicle, one live route, a correct ledger).

**Six architectural pillars** [Proposed]
1. **One vehicle, many records.** `vehicles` holds only identity (VIN, registration, make/model/variant/year).
   Acquisition cases, inspections, listings, offers, bids, ownership periods and money each live in
   their own tables and reference the vehicle. The database enforces it with partial unique
   indexes. Never create a second vehicle row, and never create a second active route or listing.
2. **Explicit state machines per aggregate.** There is no overloaded `status` column on the vehicle.
   Each aggregate (case, auction, listing, reservation, inspection) has its own status, and every
   transition is validated and written to `status_transitions`.
3. **Admin-decided, rule-assisted routing.** A rules engine computes which routes are eligible and
   recommends one. A human chooses, and the choice is recorded with a reason. One route is
   active per case at a time.
4. **Double-entry, append-only ledger.** Every rupee is a journal entry tagged with vehicle, case,
   route and party. Corrections are reversing entries; nothing is updated or deleted. Per-vehicle
   P&L is a query, not a spreadsheet.
5. **Offline-first field operations.** The inspector app writes to local SQLite and the file system
   first, then syncs through an idempotent queue that retries uploads and survives restarts.
   This is why we recommend **Expo over a PWA** for inspectors (a change from the original plan).
6. **Security in the API and the database, not the UI.** Permissions use role-based access plus
   scoping rules (an inspector sees only assigned jobs, a dealer only their own bids). Documents
   sit in private storage behind short-lived signed URLs. Ledger tables are append-only through
   DB grants and triggers. Every privileged action is audited.

**Day-1 infrastructure (deliberately small)** [Proposed]
- Postgres: one managed instance in Mumbai, with point-in-time recovery.
- Background jobs: pg-boss, a Postgres-backed queue, so no Redis on day 1.
- Storage: Cloudflare R2 + CDN.
- Messaging: MSG91 (SMS/OTP), a WhatsApp Business provider, and Expo push.
- Payments: Razorpay.
- Monitoring and analytics: Sentry and PostHog.

**Launch-scope recommendation.** Launch with **Route 1 (direct purchase)** and
**Route 2 (dealer auction)** only. The data model supports all four routes from day 1. The owner
marketplace and dealer marketplace (Routes 3–4) bring legal, payment-flow and trust problems
(see decision D3) and should follow in a later phase. All four at launch is the biggest
avoidable risk in the current plan.

**Readiness verdict:** see section 3.

---

## 2. Critical review of the original plan

The original plan ([APP_OVERVIEW.md](../APP_OVERVIEW.md)) is a good product sketch, but as
an architecture it has gaps that would cause expensive rewrites. What we keep: the mobile-first
screens, the inspection checklist sections, the guided shot list, the QC step, phone OTP, the
SEO URL strategy, Razorpay and the build-order principle.

| # | Finding in original plan [Observed] | Problem | Change [Proposed] |
|---|---|---|---|
| 1 | `Car` table holds identity, price, status, hub, highlights together | Re-listing, re-acquiring or moving between channels duplicates the car or overwrites history | Split into `vehicles` (identity), `inventory_units` (our stock), `listings` (offer to market, with price history) |
| 2 | `Car.status = available/reserved/sold` | One overloaded status can't express "in auction", "owner-listed", "under refurb", "sold by dealer" | Per-aggregate state machines plus derived vehicle availability |
| 3 | `SellLead` stores make/model/year/km as text | Same car submitted twice becomes two unrelated leads; no link to the vehicle that later gets listed | `acquisition_cases` reference a deduplicated `vehicles` row; a submission snapshot is kept as JSON |
| 4 | Separate `User` and `StaffUser` | Two identity systems, duplicated auth, and one person can't be both seller and dealer | One `users` table plus `role_assignments` (scoped) and `party` profiles (dealer org, etc.) |
| 5 | `InspectionReport` with scores typed in | Scores can drift from answers; no versioning when reinspected | Report is **generated** from approved answers, immutable and versioned |
| 6 | Inspector app as PWA "enough for v1" | iOS evicts PWA storage, Background Sync isn't supported in Safari, camera control is limited. Losing an inspector's 40 photos is an operational failure | Expo (React Native) inspector app from the start; customer side stays web |
| 7 | Supabase (DB + Auth + Storage + RLS) **and** Prisma | Prisma connects as a privileged role, so RLS gives a false sense of security; three Supabase products overlap with our own API | Own API is the single enforcement point; Postgres used as plain managed Postgres; DB-level protection via grants and triggers |
| 8 | "Supabase Storage / Cloudinary" | Cloudinary cost grows fast with ~40 inspection photos per car; private documents need different handling from public listing images | Cloudflare R2 (private + public buckets) and on-the-fly image resizing |
| 9 | No background jobs, outbox, webhooks or idempotency | Payment callbacks, notifications and auction closing would be unreliable | pg-boss, transactional outbox, `idempotency_keys`, `webhook_events` |
| 10 | No financial design | Profit per car impossible to trust; GST margin-scheme accounting impossible | Double-entry ledger (see [07-finance.md](07-finance.md)) |
| 11 | No concurrency rules | Double-booked test drives, two reservations on one car, conflicting routes | DB constraints (partial unique, exclusion), row locks, optimistic versioning |
| 12 | Dealers, routing, auctions, owner/dealer marketplaces not designed | The core differentiator has no architecture | Designed in [03-lifecycle-and-routing.md](03-lifecycle-and-routing.md) |
| 13 | Compliance not mentioned | India needs DLT-registered SMS templates, DPDP Act 2023 consent and retention, RC-transfer paperwork, GST margin scheme | Covered in security, finance and decisions |
| 14 | "Pricing rule (depreciation)" for sell estimates | A naive formula will mis-price and lose money on direct purchases | Valuation module with versioned models and a human override; price-data provider decision D7 |

Things we **challenge** in the brief itself:
- **20 modules ≠ 20 services.** They're grouped into about 12 code modules ([02-modules.md](02-modules.md)).
- **Four acquisition routes at launch.** Too much for the first release, as argued above.
- **Real-time live auctions.** Sealed bids with a deadline are recommended first (decision D4).
  Live English auctions bring race conditions and websocket infrastructure for little early value.

---

## 3. Readiness verdict

**The architecture is complete enough to start Phase 0 (foundations), but not complete enough
to start the business modules.** Several decisions are **business, legal or tax decisions that
engineering cannot make alone**. They change the data model and money flows, so they must be
settled before Phase 1–3 work begins.

Blocking before Phase 1 (full list in [10-roadmap-risks-decisions.md](10-roadmap-risks-decisions.md#3-decisions-to-finalize-before-development)):
- **D1** Launch routes (recommendation: Routes 1+2 only).
- **D2** GST treatment (margin scheme) and chart of accounts: needs a chartered accountant.
- **D3** For owner/dealer marketplace sales: does Trust Drive ever collect buyer money on a
  seller's behalf? This is an RBI payment-aggregator question that needs legal review.
- **D4** Auction format: sealed bid vs live, reserve price, dealer deposits.
- **D5** Auth approach (Better Auth + MSG91 recommended) and hosting region/provider.
- **D6** Inspector devices: company-issued Android only, or bring-your-own including iOS.

Phase 0 (repo, CI, auth, RBAC, audit, media pipeline, catalog) depends on none of these except D5.
