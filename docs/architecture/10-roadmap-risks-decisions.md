# 10: Roadmap, Risk Register & Open Decisions

## 1. Development roadmap

Organized by **architectural dependency**, each phase ending in a **working end-to-end workflow**,
not a set of screens. Durations are indicative for a team of ~3–4 engineers + 1 designer. [Proposed]

```mermaid
flowchart LR
  P0["P0 Foundations"] --> P1["P1 Vehicle registry +<br/>seller intake"]
  P1 --> P2["P2 Inspection + QC<br/>(Expo app)"]
  P2 --> P3["P3 Valuation, routing,<br/>direct purchase, inventory,<br/>ledger core"]
  P3 --> P4["P4 Retail marketplace,<br/>test drives, reservations,<br/>payments, sale"]
  P4 --> L1(("Launch 1<br/>Route 1"))
  P3 --> P5["P5 Dealers + auctions"]
  P5 --> L2(("Launch 2<br/>Routes 1+2"))
  L2 --> P6["P6 Owner + trade<br/>marketplaces"]
  P4 --> P7["P7 Scale & insight"]
  P6 --> P7
```

### Phase 0: Foundations (3–4 weeks)
- **Objective:** A deployable skeleton where every later module plugs into working auth, permissions, audit, jobs and uploads.
- **Modules:** platform, identity (users, OTP, sessions, roles, staff), media, notify (SMS/WhatsApp adapters), vehicle catalog + geography.
- **DB:** platform tables, identity tables, media tables, catalog/cities/hubs; DB roles + grants; migration pipeline with raw SQL support.
- **APIs:** auth (OTP request/verify, step-up, logout), `/me`, staff/roles admin, upload slots/complete, catalog.
- **Frontend:** Next.js shell (public layout with bottom nav, back-office layout), login flow; Expo app shell with login + device registration.
- **Backend:** NestJS module skeletons, authorization framework (permission + scope + policy), state-machine engine, outbox + pg-boss worker, idempotency middleware, error envelope, request ids, Sentry, structured logs.
- **Testing:** unit (state-machine engine, money utils), integration with Testcontainers Postgres, authorization test harness, CI gates (lint, typecheck, migrations, boundary rules).
- **Done when:** staff can log in with OTP+TOTP, an admin assigns roles, a file uploads directly to R2 and is verified, an outbox event triggers a WhatsApp/SMS sandbox message, and everything deploys to staging from CI.

### Phase 1: Vehicle registry & seller intake (2–3 weeks)
- **Objective:** A seller submits a car; ops sees and qualifies a deduplicated case.
- **Modules:** vehicle (vehicles, documents, ownership, odometer), acquisition (cases, submissions, assignment), ops tasks.
- **DB:** `vehicles` with normalized unique keys, `acquisition_cases` with open-case partial unique, `case_submissions`, `ops_tasks`, `status_transitions`.
- **APIs:** `POST /me/sell-requests`, ops case list/detail/qualify/reject, ops tasks.
- **Frontend:** mobile sell-car wizard; ops case inbox and detail.
- **Backend:** resolve-or-create vehicle, dedupe, assignment, notifications, optional registration-lookup adapter (fake until D8).
- **Testing:** dedupe races (parallel submissions of same reg), state transition tests, authorization (seller sees only own cases).
- **Done when:** submitting the same registration twice from two phones results in one vehicle and one case with two submissions and an ownership-conflict flag.

### Phase 2: Inspection & QC (5–6 weeks; the longest and riskiest)
- **Objective:** A field inspector completes an evaluation offline; QC approves; a versioned report exists.
- **Modules:** inspection (templates, jobs, inspections, answers, media, damage, tyres, OBD, QC, reports), media processing.
- **DB:** all inspection tables, quarantine, staff devices.
- **APIs:** `/inspector/sync` pull + mutations, upload slots, QC queue/claim/decision, template admin, report read.
- **Frontend:** **Expo inspector app** (jobs, check-in, identity, documents, guided camera with overlays, damage diagram, checklist, tyres, OBD, test drive, submit, sync status); back-office QC review screen; job scheduling board.
- **Backend:** sync protocol, device lease, idempotent upserts, completeness validation, scoring, report generation (JSON + PDF), plate blur pipeline.
- **Testing:** offline scenario tests (airplane mode, app killed mid-upload, duplicate retries, reassignment while offline), field pilot with 2–3 inspectors on real cars and poor networks, QC four-eyes rule.
- **Done when:** an inspection done fully offline syncs later without loss or duplicates, QC requests a targeted reshoot, approval produces report v1, and a reinspection produces v2 superseding v1.

### Phase 3: Valuation, routing, direct purchase, inventory, ledger core (4–5 weeks)
- **Prerequisites:** D1, D2 (CA input on GST/accounts), D7 (price data).
- **Objective:** From an approved evaluation, admin decides Route 1, the seller accepts an offer, the car is bought and in stock with correct ledger entries.
- **Modules:** acquisition (valuation, routing rules, route decisions, offers, purchase orders), inventory (units, refurb), finance (accounts, journal, expenses, payouts, posting engine), vehicle ownership transfer.
- **DB:** valuations, routing rule sets/evaluations, route decisions (active partial unique), offers, purchase orders + document checklist, inventory units, refurb, ledger tables with balance trigger and append-only grants, expenses, payouts.
- **APIs:** routing view, route decisions, offers (send/approve/accept with step-up), PO workflow, inventory, expenses (maker-checker), payouts (mark paid), vehicle P&L.
- **Frontend:** admin routing decision screen, offer approval, seller offer acceptance page, PO document checklist, inventory board, finance screens (expenses, payouts, vehicle P&L).
- **Testing:** routing eligibility unit tests per rule; race tests (double accept, accept after expiry); ledger property tests (every entry balances, replaying events posts nothing new); reconciliation tests.
- **Done when:** one real car can go submission → inspection → valuation → route decision → offer accepted → documents → payout → inventory, and its P&L shows purchase cost and inspection/logistics costs.

### Phase 4: Retail marketplace & sale (5–6 weeks) → **Launch 1 (Route 1)**
- **Objective:** Customers find, test-drive, reserve, pay for and receive a Trust Drive car; profit per car is visible.
- **Modules:** listing (retail channel, prices, media, search read model, wishlist, enquiries), commerce (slots, test drives, reservations, payments, refunds, sale orders, delivery), finance postings for sales.
- **DB:** listings, listing prices, listing media, `listing_search`, wishlists, enquiries, test drives (exclusion constraint), reservations (partial unique), sale orders, payments, refunds, deliveries, channel locks.
- **APIs:** public search/detail/similar, EMI quote, wishlist, test drives, reservations + Razorpay order, Razorpay webhook, sale orders, refunds.
- **Frontend:** mobile-first customer site (home, listings with bottom-sheet filters, detail with gallery/report/EMI, test-drive booking, reservation checkout, account); back-office listing management, bookings, sale orders.
- **Backend:** publish preconditions, ISR revalidation, payment orchestration + reconciliation, hold expiry, refund flow, sale completion transaction (ownership, lock release, ledger).
- **Testing:** E2E (Playwright) for search → test drive → reserve → pay (Razorpay test mode) → sale; webhook loss/duplication simulations; concurrency tests (two reservations, slot overlap); Lighthouse mobile ≥ 90 performance on listing/detail; security review (ASVS L2 checklist); load test search at 10× expected traffic.
- **Done when:** a customer completes a reservation with a lost webhook and the system still confirms via reconciliation; per-vehicle gross margin report matches finance's manual calculation for pilot cars. **Launch 1.**

### Phase 5: Dealers & auctions (4 weeks) → **Launch 2 (Routes 1+2)**
- **Prerequisites:** D3 (money flow), D4 (auction format, deposits).
- **Objective:** Route 2 end-to-end: dealer onboarding, sealed-bid auctions, seller acceptance, dealer completion, commission in ledger. Aged stock disposal through auctions.
- **Modules:** identity (organisations, dealer profiles, KYC, deposits), auction, commission rules, finance postings.
- **APIs:** dealer applications, ops dealer admin, auctions (ops), dealer auction list/detail/bid/confirm, seller result accept/reject.
- **Frontend:** dealer portal (mobile-first web, push via web or WhatsApp), ops auction management, seller decision page.
- **Testing:** concurrent bid load test (e.g. 50 dealers bidding in final minute), late-bid rejection, deadline expiry behavior, default → next bidder, commission calculation snapshots.
- **Done when:** a live pilot auction with real dealers completes, commission is posted, and no dealer can see another dealer's bid in any API response (verified by automated tests).

### Phase 6: Owner & trade marketplaces (4–5 weeks)
- **Prerequisites:** D3, D9, D10 (legal + product definition).
- **Objective:** Routes 3–4 with the same listing/search infrastructure.
- **Work:** owner KYC, listing agreements, owner listing management, trade listings visible to dealers only, buy-now with step-up, success-fee and trade commission postings, expiry/renewal.
- **Done when:** a vehicle can move Route 2 `no_sale` → Route 4 trade listing → sold to a dealer without duplicate records, with the full history visible on the vehicle.

### Phase 7: Scale & insight (ongoing)
Dedicated search engine (if triggered), Redis caching/rate limits, read replica, inspector auto-assignment by zone, Bluetooth OBD, pHash fraud checks, RazorpayX payouts, accounting export, warehouse, live auctions (if justified), customer native app (if justified by data).

## 2. Risk register

| # | Risk | Likelihood | Impact | Mitigation | Owner |
|---|---|---|---|---|---|
| R1 | Launching all four routes at once overwhelms team and ops | High | High | Launch Route 1, then Route 2; model supports all four from day 1 | Product |
| R2 | Mispriced direct purchases lose money | High | High | Valuation with human override, buy-box rules, second approval above threshold, track predicted vs realized margin per car | Pricing |
| R3 | Inspection data loss in poor connectivity | Medium | High | Expo offline-first, document-dir storage, idempotent sync, quarantine, field pilot before launch | Engineering |
| R4 | Inspection fraud (wrong car, reused photos, odometer) | Medium | High | In-app camera only, GPS/time, VIN photo, odometer history, pHash later, QC four-eyes, inspector metrics | Ops/QC |
| R5 | Regulatory exposure holding third-party funds (Routes 2–4) | Medium | High | Launch with direct dealer-to-seller payment; legal review before any escrow | Legal |
| R6 | Incorrect GST treatment | Medium | High | CA sign-off on posting rules; versioned tax rules; ledger keeps the purchase price per vehicle | Finance |
| R7 | Payment state mismatches (webhook loss, double charges) | Medium | High | Webhook dedupe, reconciliation job, one open order per reservation, idempotency keys, alerting | Engineering |
| R8 | Race conditions (double booking/reservation/route) | Medium | High | DB constraints + row locks + version checks + concurrency tests in CI | Engineering |
| R9 | SMS OTP abuse / cost spikes | Medium | Medium | Rate limits, +91 only, Cloudflare bot rules, spend alerts | Engineering |
| R10 | Registration-data provider unavailable/unreliable or legally unclear | Medium | Medium | Adapter + manual fallback; verify licensing before integrating (D8) | Product/Legal |
| R11 | Scope creep in back-office (every exception becomes a screen) | High | Medium | Generic ops task inbox + audited manual transitions; prioritize by frequency | Product |
| R12 | Small team builds three clients (web, dealer, Expo) | High | Medium | Dealer portal inside web app; shared contracts/domain packages; Expo only for inspectors | Engineering |
| R13 | Data privacy breach of seller documents | Low | High | Private bucket, short signed URLs, access logs, minimal PII exposure, DPDP processes | Security |
| R14 | Vendor lock-in / cost growth (hosting, images) | Low | Medium | Standard Postgres, S3-compatible storage, containers; avoid proprietary BaaS APIs | Engineering |
| R15 | Competitor-informed assumptions are wrong | Medium | Low | Treat competitor findings as inspiration only (labelled observed/inferred); validate with our own users | Product |
| R16 | Key-person dependency (one engineer knows the ledger/sync) | Medium | Medium | Docs (this set), ADRs, pair work on critical modules | Engineering |

## 3. Decisions to finalize before development

| ID | Decision | Recommendation | Blocks | Owner |
|---|---|---|---|---|
| **D1** | Which routes at launch | Route 1 at Launch 1, Route 2 at Launch 2, Routes 3–4 later | Phase 3 scope | Founders |
| **D2** | GST scheme (margin scheme?), chart of accounts, TCS/TDS | Engage CA; approve posting rules in [07-finance.md](07-finance.md) | Phase 3 ledger | Finance + CA |
| **D3** | Money flow for Routes 2–4: does Trust Drive ever hold buyer/dealer funds for a seller? | No at launch; dealer pays seller directly; Trust Drive invoices commission | Phase 5–6 | Legal |
| **D4** | Auction format, durations, reserve, dealer deposits, penalties, buyer's premium | Sealed bid, 24–48h auctions, 24h seller window, refundable deposit, slab premium | Phase 5 | Business |
| **D5** | Auth library and hosting provider/region | Better Auth + MSG91 (DLT); Postgres + API in Mumbai region (AWS ap-south-1, or Fly.io `bom` + managed Postgres in Mumbai); web on Vercel | Phase 0 | Engineering |
| **D6** | Inspector devices: company Android vs BYOD incl. iOS | Company-issued mid-range Android with MDM | Phase 2 | Ops |
| **D7** | Price data source for valuation | Start with own data + one licensed price-guide provider; manual pricing desk at launch | Phase 3 | Pricing |
| **D8** | Registration (RC) lookup provider and its legality | Use a licensed aggregator; manual document verification as fallback | Phase 1 (optional) | Legal/Product |
| **D9** | Is a Trust Drive inspection mandatory for owner listings? | Yes (it's the brand promise); seller pays an inspection fee or it's netted from the success fee | Phase 6 | Business |
| **D10** | Meaning of "dealer marketplace": B2B trade catalogue vs dealers listing to consumers | B2B trade catalogue first (as designed); dealer-to-consumer listings are a separate later product | Phase 6 | Founders |
| **D11** | Can a car be listed before RTO transfer to Trust Drive completes? | Allowed with valid Form 29/30 + NOC on file; sale completion blocked until transfer done or delivery docs ready (confirm with legal/RTO agent) | Phase 4 | Ops/Legal |
| **D12** | Overhead allocation method for net profit per car | Start with gross + contribution margin only; allocate monthly per vehicle sold later | Phase 4 reporting | Finance |
| **D13** | Launch cities and hubs | One city, 1–2 hubs | All ops config | Founders |
| **D14** | Customer refund/money-back policy, reservation amount and hold time | e.g. ₹10,000 refundable deposit, 72h hold, 5-day return | Phase 4 | Business |
| **D15** | Backend framework: NestJS vs lighter Fastify | NestJS (module structure matches modular monolith) | Phase 0 | Engineering |

**Not blocking (decide during build):** UI component library for Expo, BI tool, email provider, image transform service (Cloudflare Images vs imgproxy).

## 4. Final readiness statement

- **Architecture:** complete for Phases 0–4 and structurally complete for Phases 5–6 (the data model and invariants already accommodate all four routes).
- **Ready to start now:** **Phase 0 (foundations)**, once **D5** and **D15** are confirmed (engineering-only decisions, can be made this week).
- **Not ready to start:** Phases 3+ until **D1, D2, D3, D7, D13, D14** are decided. These are business, legal and tax decisions that change money flows and constraints; building before them risks the expensive rewrites this review is meant to prevent.
- **Recommended next step:** a 1–2 hour decision session with founders (D1, D4, D6, D9, D10, D13, D14), a CA consultation (D2), and a legal consultation (D3, D8, D11). Run Phase 0 in parallel.
