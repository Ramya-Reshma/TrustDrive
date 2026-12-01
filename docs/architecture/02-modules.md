# 02: Module Architecture

The 20 business capabilities in the brief map onto **12 code modules** (one NestJS module + one
Postgres schema each). Some capabilities are sub-domains inside a module, because splitting them
would force constant cross-module transactions. [Proposed]

## 1. Capability → code module map

| # | Capability (brief) | Code module | Schema |
|---|---|---|---|
| 15 | User accounts & authentication | **identity** | `identity` |
| 8 | Dealer management | **identity** (party/organisation sub-domain) | `identity` |
| 12 | Inspector management | **identity** (staff profile) + **inspection** (assignment, capacity) | `identity`, `inspection` |
| — | Vehicle identity, documents, ownership | **vehicle** (registry) | `vehicle` |
| 3 | Vehicle acquisition & seller leads | **acquisition** | `acquisition` |
| 4 | Vehicle evaluation & valuation | **acquisition** (valuation sub-domain) | `acquisition` |
| 5 | Acquisition routing engine | **acquisition** (routing sub-domain) | `acquisition` |
| 6 | Direct vehicle purchase workflow | **acquisition** (purchase sub-domain) | `acquisition` |
| 7 | Dealer bidding system | **auction** | `auction` |
| 11 | Vehicle inspection system | **inspection** | `inspection` |
| 13 | Quality control & approval | **inspection** (QC sub-domain) | `inspection` |
| 2 | Vehicle inventory management | **inventory** | `inventory` |
| 1 | Customer marketplace | **listing** (+ web app) | `listing` |
| 9 | Owner-to-customer marketplace | **listing** (channel = `owner`) | `listing` |
| 10 | Dealer marketplace | **listing** (channel = `dealer`) | `listing` |
| 14 | Test-drive & booking management | **commerce** | `commerce` |
| — | Reservations, sale orders, payments | **commerce** | `commerce` |
| 17 | Financial ledger & transactions | **finance** | `finance` |
| 18 | Notification system | **notify** | `notify` |
| 20 | Media & document management | **media** | `media` |
| 16 | Admin & operations | **ops** (task queue, configuration) + back-office UI | `ops` |
| 19 | Analytics & reporting | **reporting** (read-only views) + PostHog | `reporting` |
| — | Audit, outbox, idempotency, status history | **platform** (shared kernel) | `platform` |

**Why owner and dealer marketplaces are not separate modules:** they're the same thing, a
priced offer of a vehicle to buyers with photos, a report, enquiries and a sale. Only the
**seller party, commission rule and allowed audience** differ. One `listing` module with a
`channel` column and per-channel policies avoids three copies of search, detail pages and enquiries.

## 2. Dependency graph

Arrows mean "calls the public interface of" or "subscribes to events of". There are no cycles;
higher modules depend on lower ones.

```mermaid
flowchart TD
  platform["platform<br/>audit · outbox · status history · idempotency"]
  identity["identity<br/>users · roles · parties · dealers · staff"]
  media["media<br/>files · documents"]
  notify["notify"]
  vehicle["vehicle<br/>identity · documents · ownership"]
  inspection["inspection<br/>jobs · checklists · QC · reports"]
  acquisition["acquisition<br/>cases · valuation · routing · offers · purchase"]
  auction["auction<br/>dealer bidding"]
  inventory["inventory<br/>stock units · refurb"]
  listing["listing<br/>retail · owner · dealer channels · search"]
  commerce["commerce<br/>test drives · reservations · sale orders · payments"]
  finance["finance<br/>ledger · expenses · commissions"]
  ops["ops<br/>tasks · config"]
  reporting["reporting<br/>read-only views"]

  identity --> platform
  media --> platform
  notify --> identity
  vehicle --> media
  vehicle --> identity
  inspection --> vehicle
  inspection --> media
  acquisition --> vehicle
  acquisition --> inspection
  acquisition --> auction
  auction --> identity
  inventory --> vehicle
  listing --> vehicle
  listing --> inspection
  listing --> inventory
  commerce --> listing
  finance --> identity
  acquisition -. events .-> finance
  commerce -. events .-> finance
  inventory -. events .-> finance
  auction -. events .-> notify
  commerce -. events .-> notify
  inspection -. events .-> notify
  reporting -. reads views .-> finance
  reporting -. reads views .-> listing
  ops --> identity
```

`finance` never calls business modules. It only consumes events (`purchase.completed`,
`payment.captured`, `expense.approved`…) and posts journal entries. That keeps the ledger
independent and auditable.

---

## 3. Module specifications

Format per module: **Purpose · Key entities · Responsibilities · Depends on · Key workflows · Events emitted**.

### 3.1 identity (accounts, auth, parties, dealers, staff)
- **Purpose:** Who someone is, what organisation they act for, and what they may do.
- **Entities:** `users`, `sessions`, `otp_challenges`, `roles`, `permissions`, `role_permissions`,
  `role_assignments` (user, role, scope: global/city/hub/organisation), `parties` (person or
  organisation, the counterparty for money and ownership), `organisations` (dealer firms),
  `dealer_profiles` (GSTIN, trade licence, KYC status, deposit, credit limit, tier, cities),
  `staff_profiles` (employee code, hub, inspector skills, capacity), `kyc_records`.
- **Responsibilities:** OTP login, sessions, role assignment, dealer onboarding + KYC approval,
  staff onboarding, deactivation (revoke sessions), consent records (DPDP).
- **Depends on:** platform, notify (OTP via SMS adapter, not via the event bus).
- **Workflows:** login → OTP verify → session; dealer apply → KYC docs → ops verify → deposit → active;
  role change → session refresh.
- **Events:** `user.registered`, `dealer.activated`, `dealer.suspended`, `role.changed`.
- **Design note:** a single person can be a customer, seller and dealer staff member. Roles are
  assignments, not user types. `parties` decouple "who is paid/owns" from "who logs in".

### 3.2 vehicle (registry)
- **Purpose:** The single source of truth for *which physical vehicle* this is and its paperwork.
- **Entities:** `vehicles` (VIN, reg no., engine no., catalog variant, mfg year/month, fuel,
  transmission, colour), `vehicle_documents` (type, media, verified status, expiry),
  `vehicle_ownerships` (party, from/to, evidence, source transaction), `vehicle_odometer_readings`
  (km, source, at), `vehicle_encumbrances` (hypothecation/loan, NOC status), catalog
  (`makes`, `models`, `variants`, `variant_specs`, `variant_features`), geography (`cities`, `hubs`).
- **Responsibilities:** dedupe by normalized VIN/reg no., identity verification status,
  ownership timeline, odometer history (detects rollback: a new reading lower than a previous one
  raises a flag), document verification.
- **Depends on:** media, identity.
- **Workflows:** resolve-or-create vehicle on submission; verify documents; transfer ownership on
  purchase/sale completion.
- **Events:** `vehicle.created`, `vehicle.ownership_transferred`, `vehicle.odometer_anomaly`.

### 3.3 acquisition (leads, valuation, routing, offers, direct purchase)
- **Purpose:** Turn a seller's submission into exactly one business outcome.
- **Entities:** `acquisition_cases` (the lead, one open per vehicle), `case_submissions`
  (immutable seller-provided snapshot + photos), `valuations` (model version, inputs, range, adjustments),
  `routing_evaluations` (eligibility per route + recommendation + rule version), `route_decisions`
  (chosen route, by whom, reason, superseded_by), `purchase_offers` (Trust Drive offers to seller),
  `purchase_orders` (agreed acquisition: price, payment schedule, handover, document checklist),
  `commission_rules` (versioned).
- **Responsibilities:** lead intake + dedupe, lead assignment to ops, evaluation scheduling (asks
  inspection to create a job), valuation, routing evaluation, admin decision, offer lifecycle,
  seller acceptance, purchase completion (handover, payment, ownership transfer request).
- **Depends on:** vehicle, inspection, auction, identity, media.
- **Workflows:** see [03-lifecycle-and-routing.md](03-lifecycle-and-routing.md).
- **Events:** `case.created`, `case.routed`, `offer.sent`, `offer.accepted`, `purchase.completed`,
  `case.closed`.

### 3.4 auction (dealer bidding)
- **Purpose:** Get competitive dealer prices for a vehicle on behalf of a seller (or for Trust Drive's
  own stock disposal).
- **Entities:** `auctions` (case or inventory unit, type, reserve, start/end, decision deadline,
  status), `auction_invitations` (dealer eligibility snapshot), `bids` (append-only history),
  `auction_results` (winning bid, seller decision, dealer confirmation).
- **Responsibilities:** dealer eligibility (KYC, deposit, city, credit), bid validation (minimum
  increment, above reserve, before end per server clock), close + rank, seller decision window,
  winner confirmation, fallback to next bidder, dealer penalties for backing out.
- **Depends on:** identity (dealer status), notify (events).
- **Events:** `auction.opened`, `bid.placed`, `auction.closed`, `auction.awarded`, `auction.no_sale`.

### 3.5 inspection (jobs, checklists, inspectors, QC, reports)
- **Purpose:** Produce trustworthy, versioned condition evidence for a vehicle.
- **Entities:** `inspection_jobs` (purpose, vehicle, case/unit, schedule, assignee, lock),
  `inspections` (one attempt; template version; device; timestamps), `checklist_templates`/
  `checklist_sections`/`checklist_items` (versioned), `shot_requirements` (per template),
  `inspection_answers`, `inspection_media` (link to media), `damage_marks`, `tyre_readings`,
  `obd_codes`, `odometer_capture`, `qc_reviews`, `qc_findings` (per item/shot: approve/reshoot/reject),
  `inspection_reports` (generated, immutable, versioned), `inspector_availability`.
- **Responsibilities:** scheduling + assignment (manual day 1; auto by zone/capacity later), job
  locking, offline sync endpoint, completeness validation, scoring, QC loop, report generation.
- **Depends on:** vehicle, media, identity.
- **Events:** `inspection.submitted`, `inspection.reshoot_requested`, `inspection.approved`,
  `report.published`.

### 3.6 inventory (Trust Drive-owned stock)
- **Purpose:** Track vehicles **Trust Drive owns** from purchase to sale: location, refurbishment,
  costs and readiness.
- **Entities:** `inventory_units` (vehicle, purchase_order, hub, status, acquired_at, sold_at),
  `refurb_jobs` + `refurb_tasks` (estimate vs actual, vendor), `unit_movements` (hub transfers,
  logistics), `unit_cost_allocations` (links to finance expenses).
- **Responsibilities:** receive car at hub, refurbishment workflow, readiness for listing, aging
  report (days in stock), move to dealer auction if aging.
- **Depends on:** vehicle; emits events consumed by finance.
- **Events:** `unit.received`, `refurb.completed`, `unit.ready_for_listing`, `unit.sold`.
- **Note:** owner/dealer-marketplace vehicles are **not** inventory. Trust Drive doesn't own them.

### 3.7 listing (retail, owner and dealer marketplaces + search)
- **Purpose:** Offer a vehicle to buyers through a channel.
- **Entities:** `listings` (vehicle, channel `retail|owner|trade`, seller party, inventory unit
  (retail only), audience `public|dealers`, status, published report version, slug), `listing_prices` (append-only price
  history, current = latest effective), `listing_media` (ordered selection of approved media),
  `listing_highlights`, `listing_search` (denormalized read model), `wishlists`, `enquiries`,
  `price_alerts`.
- **Responsibilities:** publish rules per channel (retail requires approved inspection + ready unit;
  owner requires seller KYC + approved inspection; trade listings are visible only to active
  dealers, see [03 §7](03-lifecycle-and-routing.md#7-route-4-trade-listing-dealer-marketplace)), price changes,
  search/filters, SEO slugs, wishlist, enquiries, unpublish on reservation/sale.
- **Depends on:** vehicle, inspection (report), inventory (retail readiness), identity.
- **Events:** `listing.published`, `listing.price_changed`, `listing.unpublished`, `listing.sold`.

### 3.8 commerce (test drives, reservations, sale orders, payments)
- **Purpose:** Turn buyer interest into a completed, paid sale.
- **Entities:** `test_drive_slots` (hub capacity), `test_drives` (listing, customer, type home/hub,
  time range, status, assigned staff), `reservations` (listing, customer, price snapshot, deposit,
  hold expiry), `sale_orders` (buyer, listing, agreed price, add-ons, financing, delivery),
  `sale_order_items`, `payments` (Razorpay order/payment ids, amount, status), `refunds`,
  `payment_webhook_events`, `deliveries`.
- **Responsibilities:** slot availability, booking conflicts, reservation holds, payment
  orchestration and reconciliation, refunds, sale completion, delivery and RC-transfer tracking,
  money-back / return window.
- **Depends on:** listing, identity, vehicle (ownership transfer on completion).
- **Events:** `test_drive.booked`, `reservation.confirmed`, `reservation.expired`,
  `payment.captured`, `refund.processed`, `sale.completed`, `sale.returned`.

### 3.9 finance (ledger, expenses, commissions, payouts)
- **Purpose:** The financial source of truth; per-vehicle and per-route profitability.
- **Entities:** `ledger_accounts`, `journal_entries`, `journal_lines`, `expenses` (approval flow),
  `vendors`, `payouts`, `commission_postings`, `fiscal_periods` (close/lock), `cost_centres`.
- **Responsibilities:** post entries from events, expense approval, payouts, commission calculation
  posting, period close, P&L views, reconciliation with Razorpay settlements.
- **Depends on:** identity (parties). Consumes events from acquisition, auction, commerce, inventory.
- See [07-finance.md](07-finance.md).

### 3.10 notify
- **Purpose:** Reliable, auditable outbound communication.
- **Entities:** `notification_templates` (channel, DLT template id, WhatsApp template name, version),
  `notification_preferences`, `notifications` (status, provider id, attempts), `device_tokens`.
- **Responsibilities:** template rendering, channel fallback, quiet hours, retries, delivery receipts,
  opt-out handling.

### 3.11 media (files & documents)
- **Purpose:** Store, secure, process and serve all binary content.
- **Entities:** `media_objects` (bucket, key, mime, bytes, sha256, width/height, exif, uploaded_by,
  client_media_id, status `pending|uploaded|processed|quarantined|deleted`, sensitivity
  `public|internal|restricted`), `media_variants`, `media_access_log`.
- **Responsibilities:** presigned upload slots, completion verification, dedupe by
  (owner context, sha256), virus/type checks for documents, derived variants, plate blurring before
  public publish, signed GET URLs with access logging, retention/deletion.
- **Used by:** acquisition (seller photos), inspection, vehicle (documents), listing, finance (invoices).

### 3.12 ops (admin & operations)
- **Purpose:** Run the business day to day.
- **Entities:** `ops_tasks` (work queue: "call new lead", "verify documents", "decide route", SLA,
  assignee), `system_settings` (versioned business config: buy-box limits, auction durations,
  hold times), `holidays`, `service_areas`.
- **Responsibilities:** unified task inbox for staff, SLA timers, configuration with audit, manual
  overrides (always through the owning module's use cases, never raw table edits).

### 3.13 reporting (analytics)
- **Purpose:** Business reporting without hurting the OLTP database.
- **Implementation:** SQL views/materialized views in the `reporting` schema (funnel, stock aging,
  per-vehicle P&L, inspector productivity, auction conversion, dealer performance), refreshed by
  jobs; product analytics in PostHog. Read replica / warehouse later.

### 3.14 platform (shared kernel)
- `audit_log`, `status_transitions`, `outbox_events`, `idempotency_keys`, `webhook_events`,
  `sequences` (human-readable numbers like `TD-CASE-2026-000123`), money/time utilities, and the
  state-machine engine.
