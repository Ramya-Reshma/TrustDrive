# 03: Vehicle Lifecycle, Acquisition & Routing

All content here is **[Proposed]** unless labelled otherwise.

## 1. Vehicle lifecycle model

### 1.1 The core rule
A **vehicle row is created once per physical vehicle, ever.** Business workflows create their
*own* records that point at the vehicle. When the vehicle changes workflow, the old workflow
record is **closed** (with an outcome) and a new one is opened. History is never overwritten.

### 1.2 Record types and what each one answers

| Record | Table(s) | Answers | Mutability |
|---|---|---|---|
| **Vehicle identity** | `vehicle.vehicles` | *Which car is this?* VIN, reg no., engine no., variant, year | Identity fields locked after verification; corrections audited |
| **Documents** | `vehicle.vehicle_documents` | *What paperwork exists and is it verified?* | New version per upload; verification status transitions |
| **Ownership** | `vehicle.vehicle_ownerships` | *Who legally owned it, when?* | Append-only periods; closing a period is the only update |
| **Acquisition case** | `acquisition.acquisition_cases` (+ submissions, valuations, route decisions) | *A seller wants to sell; what did we decide and what happened?* | State machine; closes with an outcome |
| **Inspection** | `inspection.inspection_jobs`, `inspections`, `inspection_reports` | *What condition was it in, on what date, by whom?* | Inspections are immutable once approved; reports versioned |
| **Inventory unit** | `inventory.inventory_units` | *Trust Drive owns it: where is it, what did it cost?* | One per ownership period by Trust Drive |
| **Listing** | `listing.listings`, `listing_prices` | *It's offered to buyers on channel X at price Y* | State machine; prices append-only |
| **Offers & bids** | `acquisition.purchase_offers`, `auction.bids` | *Who offered what, when, valid until?* | Append-only; status transitions only |
| **Transactions** | `acquisition.purchase_orders`, `commerce.reservations`, `commerce.sale_orders`, `auction.auction_results` | *An agreed deal and its fulfilment* | State machine |
| **Financial records** | `finance.journal_entries/lines`, `commerce.payments`, `finance.expenses` | *Money that moved or is owed* | Append-only; reversals only |

### 1.3 Exclusivity guards (how duplicates and conflicts are prevented)

| Invariant | Enforcement |
|---|---|
| One vehicle row per physical car | `unique(vin_normalized)` and `unique(registration_normalized)` (partial, non-null) + dedupe on intake |
| At most **one open acquisition case** per vehicle | partial unique index on `acquisition_cases(vehicle_id) where status in (open states)` |
| At most **one active route** per case | partial unique on `route_decisions(case_id) where status = 'active'` |
| At most **one active sale channel** per vehicle (listing *or* auction *or* trade offer) | `vehicle_channel_locks(vehicle_id) unique where released_at is null`: every listing/auction must acquire it in the same transaction it goes live |
| At most **one open inventory unit** per vehicle | partial unique on `inventory_units(vehicle_id) where status <> 'closed'` |
| At most **one live reservation** per listing | partial unique on `reservations(listing_id) where status in ('pending_payment','confirmed')` |
| One **current owner** per vehicle | `btree_gist` exclusion: no overlapping ownership periods per vehicle |
| One **accepted** offer/bid per case | partial unique on `purchase_offers(case_id) where status='accepted'`; `auction_results.auction_id` unique |

`vehicle_channel_locks` is the critical guard for the requirement *"do not allow multiple routes to
create conflicting transactions."* Any code path that exposes the vehicle to buyers must acquire
it in the same transaction, so a second channel attempt fails at the database.

### 1.4 Vehicle lifecycle diagram

The vehicle's **commercial state is derived** from its active records. It is not stored as a
status column. This diagram is the composite view.

```mermaid
stateDiagram-v2
  [*] --> Registered: first seen (seller submission, trade-in, dealer upload)
  Registered --> InAcquisition: case opened

  state InAcquisition {
    [*] --> Lead
    Lead --> Evaluating: contact + schedule evaluation
    Evaluating --> AwaitingDecision: valuation + routing evaluation ready
    AwaitingDecision --> RouteActive: admin selects route
    RouteActive --> AwaitingDecision: route failed or withdrawn (re-route)
  }

  InAcquisition --> OwnedByTrustDrive: Route 1 purchase completed
  InAcquisition --> SoldToDealer: Route 2 auction awarded + completed
  InAcquisition --> OwnerListed: Route 3 owner listing published
  InAcquisition --> TradeListed: Route 4 trade listing published
  InAcquisition --> Dormant: case closed lost (seller declined / ineligible)

  state OwnedByTrustDrive {
    [*] --> Received
    Received --> Refurbishing
    Refurbishing --> CertificationInspection
    CertificationInspection --> RetailListed: QC approved + listing published
    RetailListed --> Reserved: deposit captured
    Reserved --> RetailListed: reservation expired/cancelled
    Reserved --> SoldRetail: sale completed
    RetailListed --> DisposalAuction: aged stock sent to dealers
  }

  OwnerListed --> SoldByOwner: sale confirmed
  OwnerListed --> Dormant: listing withdrawn/expired
  TradeListed --> SoldToDealer: dealer buys
  TradeListed --> Dormant: withdrawn/expired
  DisposalAuction --> SoldToDealer
  SoldRetail --> OwnedByTrustDrive: returned within money-back window

  SoldRetail --> Dormant
  SoldToDealer --> Dormant
  SoldByOwner --> Dormant
  Dormant --> InAcquisition: same vehicle submitted again later (new case, same vehicle row)
```

### 1.5 How one vehicle record links to each workflow

```mermaid
flowchart LR
  V(("vehicles<br/>identity"))
  V --- D["vehicle_documents"]
  V --- O["vehicle_ownerships<br/>(append-only periods)"]
  V --- ODO["odometer_readings"]
  V --- C["acquisition_cases<br/>(0..n over time, ≤1 open)"]
  C --- S["case_submissions"]
  C --- VAL["valuations"]
  C --- RD["route_decisions<br/>(≤1 active)"]
  RD --- PO["purchase_offers → purchase_orders"]
  RD --- AU["auctions → bids → auction_results"]
  RD --- L1["listings (owner / trade)"]
  V --- IJ["inspection_jobs → inspections → reports"]
  V --- IU["inventory_units (≤1 open)"]
  IU --- RF["refurb_jobs"]
  IU --- L2["listings (retail)"]
  V --- LK["vehicle_channel_locks (≤1 active)"]
  L2 --- R["reservations → sale_orders → payments"]
  V --- JL["journal_lines tagged vehicle_id"]
```

---

## 2. Status models (one per aggregate)

| Aggregate | Statuses | Terminal |
|---|---|---|
| `acquisition_cases` | `new → qualifying → evaluation_scheduled → evaluated → awaiting_decision → route_active → completed` ; side exits `closed_lost`, `rejected`, `duplicate` | completed, closed_lost, rejected, duplicate |
| `route_decisions` | `active → succeeded \| failed \| withdrawn` | all except active |
| `purchase_offers` | `draft → pending_approval → sent → accepted \| rejected \| countered \| expired \| withdrawn` | all except draft/pending/sent |
| `purchase_orders` | `created → documents_pending → ready_for_payment → paid → handed_over → completed`; `cancelled` | completed, cancelled |
| `auctions` | `draft → scheduled → live → closed → awaiting_seller → awarded → completed`; `no_sale`, `cancelled` | completed, no_sale, cancelled |
| `bids` | `active → outbid \| withdrawn \| won \| lost \| expired` | all except active |
| `inspection_jobs` | `unassigned → assigned → in_progress → submitted → in_qc → approved`; `reshoot_requested → in_progress`; `cancelled` | approved, cancelled |
| `inventory_units` | `incoming → received → refurbishing → ready → listed → reserved → sold → closed`; `returned` | closed |
| `listings` | `draft → pending_review → published → reserved → sold`; `paused`, `withdrawn`, `expired` | sold, withdrawn, expired |
| `reservations` | `pending_payment → confirmed → converted \| cancelled \| expired \| refunded` | converted, cancelled, expired, refunded |
| `sale_orders` | `created → payment_pending → paid → delivered → completed`; `returned`, `cancelled` | completed, returned, cancelled |
| `test_drives` | `requested → confirmed → completed \| no_show \| cancelled` | all except requested/confirmed |

Every transition goes through the state-machine engine, which writes
`platform.status_transitions(entity_type, entity_id, from_status, to_status, event, actor_id, reason, metadata, occurred_at)`.

---

## 3. Acquisition and routing engine

### 3.1 Acquisition case lifecycle

```mermaid
stateDiagram-v2
  [*] --> new: seller submits (web / ops on phone call / walk-in)
  new --> duplicate: matches open case for same vehicle
  new --> qualifying: ops task created, seller contacted
  qualifying --> rejected: out of service area / not a car / fraud
  qualifying --> closed_lost: seller unreachable / not interested
  qualifying --> evaluation_scheduled: inspection job created (purpose=evaluation)
  evaluation_scheduled --> evaluated: inspection approved by QC + valuation computed
  evaluated --> awaiting_decision: routing evaluation produced
  awaiting_decision --> route_active: admin selects route
  route_active --> awaiting_decision: route failed/withdrawn and re-route allowed
  route_active --> completed: route succeeded (purchase completed / auction completed / listing published*)
  awaiting_decision --> closed_lost: seller declines all options
  completed --> [*]
```

\* For Routes 3–4 the **case** completes when the listing is published (the acquisition job is done).
The sale itself is tracked by the listing and commerce records.

### 3.2 Intake and dedupe
1. Seller enters registration number (required), plus km, city, photos (optional at intake), contact.
2. Normalize the reg number (uppercase, strip spaces/hyphens). If a VIN is known later, normalize it too.
3. `resolve_vehicle(reg, vin)` finds the existing vehicle or creates one with
   `identity_status = unverified`.
4. If the vehicle has an **open case**: don't create a new one. Attach the submission to the
   existing case as a new `case_submission`, notify the case owner, and tell the seller "we already
   have this car; your request is linked". If the submitter's phone differs from the existing case's
   seller, flag `ownership_conflict` for ops.
5. Optional: call the registration-lookup provider (D8) to auto-fill variant, owner count and
   hypothecation, and to check the owner name against the submitter.

### 3.3 Evaluation and valuation
Two stages, both versioned:
- **Indicative valuation** (no inspection): from variant, year, km, city and owners →
  wide range shown to the seller as "estimated ₹X–Y, final after inspection". Optional for launch.
- **Final valuation** (after QC-approved evaluation inspection): inputs snapshot (variant, km,
  condition section scores, damage cost estimate, refurb estimate, documents, market comparables
  from our own sales and auction results, plus external price guide), model version, outputs:
  - `retail_price_estimate`
  - `refurb_cost_estimate`
  - `max_purchase_price` = retail − refurb − holding/logistics − target margin
  - `expected_dealer_bid_range`
  - `confidence`
- Ops can **override** with a reason; the override is a new valuation row (`source = manual`), never an edit.

### 3.4 Routing: rule-based, admin-driven, or both?

**Both.** The rules engine decides **eligibility** (hard constraints) and **recommends**
(soft ranking); a human with `acquisition.route.decide` permission **decides**. Reasons:
- Pure rules would be brittle at launch. There's no data yet, and seller relationships need judgement.
- Pure admin choice is inconsistent and hard to audit, and it lets ineligible routes through (e.g. a car
  with a loan sent to owner listing).
- Rules are **versioned config** (`routing_rule_sets`) so every decision records which rule version
  was used. Later, high-confidence cases can be auto-routed by turning on `auto_route` per rule.

**Eligibility rules (initial set, configurable):**

| Route | Hard eligibility (all must pass) | Soft score inputs |
|---|---|---|
| **1. Direct purchase** | In buy-box (age ≤ N yrs, km ≤ X, make/model on demand list); condition score ≥ T; no flood/structural damage; documents clean or loan clearable; serviceable city with hub capacity; `max_purchase_price ≥ seller expectation − tolerance` | Expected margin %, days-to-sell estimate, stock mix |
| **2. Dealer auction** | QC-approved inspection; basic documents present; ≥ K active eligible dealers for the city; seller consents to auction terms | Expected bid vs seller expectation, dealer demand for model |
| **3. Owner listing** | Seller is RC owner (name match / document verified); seller KYC done; QC-approved inspection; no unresolved hypothecation (or disclosed); seller accepts listing fee terms | Retail demand, price realism |
| **4. Trade (dealer marketplace)** | QC-approved inspection; seller consents; ≥ 1 eligible dealer | Fallback when retail/owner unfit (age, condition) |

Output saved as `routing_evaluations`: `{route, eligible, failed_rules[], score, recommended}` per
route, plus `rule_set_version`.

### 3.5 Admin decision process
1. Case reaches `awaiting_decision`; an ops task "Decide route" is created with an SLA.
2. Decision screen shows: inspection report, valuation (with comparables), eligibility per route
   with failed rules, recommendation, seller expectation and notes.
3. Admin selects an **eligible** route. Choosing an ineligible route requires the
   `acquisition.route.override` permission + a mandatory reason, is audited, and is flagged in reporting.
4. In one transaction: insert `route_decisions(status='active')` (partial unique ensures only one),
   transition case → `route_active`, create the route's first artefact (draft offer, draft auction,
   draft listing), and emit `case.routed`.
5. Decisions above a value threshold (e.g. purchase offers > ₹15L) require **second approval**
   (`pending_approval` state on the offer) [Proposed; threshold is config].

### 3.6 Changing route (re-routing)
- Allowed only when the active route ends: offer rejected/expired, auction `no_sale`, listing
  withdrawn. The route decision becomes `failed`/`withdrawn` with a reason, and the case goes back
  to `awaiting_decision`.
- If the inspection is older than the configured freshness (e.g. 30 days) or km changed
  > 1,000, the new route requires a **re-inspection** first.
- `case.route_attempts` is counted; > 3 triggers manager review.
- Open artefacts of the old route are closed in the same transaction (e.g. outstanding offers
  withdrawn, channel lock released) before the new route can be activated.

### 3.7 Routing overview diagram

```mermaid
flowchart TD
  A["Seller submits car"] --> B{"Vehicle exists?<br/>open case?"}
  B -- open case --> B2["Attach submission<br/>to existing case"]
  B -- no --> C["Create/resolve vehicle<br/>Create case: new"]
  C --> D["Ops qualifies lead"]
  D --> E["Evaluation inspection<br/>(inspector app)"]
  E --> F["QC approval"]
  F --> G["Final valuation"]
  G --> H["Routing evaluation<br/>eligibility + recommendation"]
  H --> I{"Admin decision"}
  I -- "Route 1" --> R1["Purchase offer → seller accepts<br/>→ purchase order → inventory"]
  I -- "Route 2" --> R2["Dealer auction → bids<br/>→ seller accepts → dealer buys"]
  I -- "Route 3" --> R3["Owner listing on marketplace"]
  I -- "Route 4" --> R4["Trade listing to dealers"]
  R1 -- "rejected/expired" --> I
  R2 -- "no sale" --> I
  R3 -- "withdrawn" --> I
  R4 -- "withdrawn" --> I
  I -- "seller declines all" --> X["Case closed_lost"]
```

---

## 4. Route 1: Direct purchase workflow

### 4.1 Offer lifecycle
- An offer has `amount`, `valid_until`, `terms_version`, `conditions` (e.g. "subject to loan NOC"),
  `valuation_id` and `created_by`. Offers are **append-only**: a revised price is a new offer
  (`supersedes_offer_id`) and the old one becomes `withdrawn`/`countered`.
- Seller response happens through a link (WhatsApp/SMS) to a page that needs OTP re-confirmation.
  Acceptance stores timestamp, IP/device, terms version and the exact amount.
- Only one offer can be `sent` at a time per case (partial unique).
- Counter-offers from the seller are recorded (`countered` + `seller_counter_amount`). Ops may issue a new offer.
- Expiry is set by a scheduled job at `valid_until`. Acceptance after expiry is rejected by the API
  (server time), and the seller is offered "request a fresh offer".

### 4.2 Purchase order (after acceptance)

```mermaid
sequenceDiagram
  participant S as Seller
  participant API as API (acquisition)
  participant OPS as Ops staff
  participant FIN as Finance
  participant INV as Inventory
  S->>API: Accept offer (OTP)
  API->>API: Tx: offer=accepted, create purchase_order, other sent offers withdrawn
  API-->>OPS: Task: collect documents + schedule pickup
  OPS->>API: Upload RC, insurance, ID, loan NOC/foreclosure letter, signed transfer forms
  API->>API: Verify documents → PO ready_for_payment
  OPS->>API: Pickup check (quick re-inspection: km, damage delta)
  alt condition differs materially
    API->>S: New offer (supersedes), PO back to documents_pending
  end
  FIN->>API: Approve payment (loan payoff to lender + balance to seller)
  API->>API: Tx: payments recorded, PO=paid → handed_over
  API->>INV: create inventory_unit (incoming → received)
  API->>API: ownership period: seller closed, Trust Drive opened (pending RTO transfer)
  API-->>FIN: event purchase.completed → journal entries
```

RTO transfer is tracked as a document task with its own status. A vehicle may be listed before
the RTO transfer completes only if config allows it [Decision D11].

---

## 5. Dealer bidding (auction)

> **Superseded in part by ADR 0017 (auction v2).** Live (open, ascending, anti-sniping) auctions are now the default;
> sealed bids remain as an option. Below-reserve results go to a negotiation desk, and a won car goes through confirm →
> pre-delivery inspection → payment → delivery → RTO transfer. Dealers buy only through an auction. §5.1 below describes
> the original sealed design.

### 5.1 Format recommendation
**Sealed-bid with a fixed deadline, with re-bids allowed (a dealer can raise only their own bid),
no visibility of others' amounts, and optionally the dealer's rank shown ("you are highest / not
highest").**
- Simpler and race-free compared to live English auctions; works with plain HTTP and push notifications.
- Live auctions can be added later as a different `auction_type` using the same tables. *Decision D4.*

### 5.2 Auction lifecycle

```mermaid
stateDiagram-v2
  [*] --> draft: route 2 selected (or aged inventory disposal)
  draft --> scheduled: ops sets reserve, start, end, decision window, invitations snapshot eligible dealers
  scheduled --> live: start_at reached (job) + vehicle_channel_lock acquired
  live --> closed: end_at reached (job, server clock)
  live --> cancelled: ops cancels (reason) → all bids void
  closed --> no_sale: no valid bids or none ≥ reserve and seller declines
  closed --> awaiting_seller: top bid presented to seller
  awaiting_seller --> awarded: seller accepts within decision window
  awaiting_seller --> no_sale: seller rejects or window expires
  awarded --> completed: dealer pays + handover done
  awarded --> awaiting_seller: winner defaults → next bidder offered (if seller agrees)
  no_sale --> [*]: lock released, route failed, case back to awaiting_decision
  completed --> [*]
```

### 5.3 Rules
| Topic | Rule |
|---|---|
| Eligibility | Dealer `active`, KYC verified, deposit ≥ required, operating in vehicle's city, not suspended, under credit limit (open awarded-but-unpaid amount) |
| Bid validity | `now() < end_at` (DB time, inside the transaction), amount ≥ `max(start_price, own_previous + min_increment)`, multiple of ₹1,000 |
| Concurrency | `SELECT … FROM auctions WHERE id=$1 FOR UPDATE` on bid insert; one *current* bid per dealer (`unique(auction_id, dealer_org_id) where status='active'`), older bids → `outbid` by self; history kept |
| Late bids | Rejected at server; network delays are not honoured. Optional anti-sniping: a bid in last 2 min extends `end_at` by 2 min (max N times). Only for live type |
| Ranking | Highest amount; tie → earliest `placed_at` (DB timestamp, microseconds) |
| Bid validity period | A dealer's bid is binding until `decision_deadline` (end_at + seller window, e.g. 24h). Shown to dealers before bidding |
| Reserve | Hidden reserve. If the top bid is below reserve, the seller may still accept (with ops approval) |
| Seller decision | Seller sees top bid (not the dealer's identity) and accepts/rejects via OTP-confirmed link before `decision_deadline` |
| Bid expires while seller is responding | Acceptance is checked in a transaction against `decision_deadline`. If expired: API returns `OFFER_EXPIRED`; ops may ask the winning dealer to **reconfirm** (new binding confirmation) rather than silently honouring |
| Winner confirmation | Dealer must confirm and pay within X hours of award. Default → deposit penalty per terms, dealer strike, offer to next bidder if their bid is still within validity and seller agrees |
| Commission | Buyer's premium on winning dealer (slab/percent with min/max, GST extra) + optional seller fee, from `commission_rules` version snapshotted on `auction_results` |
| Visibility | Dealers never see other dealers' identities or amounts; seller never sees dealer identity before award |

### 5.4 Bidding sequence

```mermaid
sequenceDiagram
  participant OPS as Ops
  participant API as API (auction)
  participant D1 as Dealer A
  participant D2 as Dealer B
  participant S as Seller
  OPS->>API: Schedule auction (reserve, start, end, window)
  API-->>D1: Push/WhatsApp: new car (report link)
  API-->>D2: Push/WhatsApp: new car
  D1->>API: POST bid 4,10,000 (Idempotency-Key)
  D2->>API: POST bid 4,25,000
  Note over API: Each bid: lock auction row, validate time/amount, insert, mark own previous outbid
  D1->>API: POST bid 4,40,000
  API->>API: end_at reached → closed → rank → awaiting_seller
  API-->>S: "Best offer ₹4,40,000, valid until …" (OTP link)
  S->>API: Accept
  API->>API: Tx: auction awarded, result row, bids won/lost, case route succeeded? (after completion)
  API-->>D1: You won, confirm and pay by …
  D1->>API: Confirm + payment (or pay seller directly per D3)
  API->>API: completed → ownership seller→dealer, lock released, case completed
  API-->>API: event auction.completed → finance posts commission
```

**Money flow in Route 2 depends on D3:** either (a) the dealer pays the seller directly and Trust
Drive invoices the dealer for commission (simplest, no aggregator issue), or (b) Trust Drive collects
and remits (needs legal/escrow structure). Recommendation: **(a) for launch.**

---

## 6. Route 3: Owner listing

- Listing `channel = 'owner'`, `seller_party_id = seller`, no inventory unit.
- Requires an approved inspection (report shown on listing), seller KYC, documents and an accepted listing agreement.
- Buyers enquire and book test drives (at seller location or hub, per policy). Trust Drive may
  offer a **token reservation**, which raises D3 again: whose money is the deposit?
  Recommendation for first owner-listing release: **no buyer payments through Trust Drive**; the
  platform charges the seller a listing/success fee only.
- Sale confirmation: seller marks sold (or ops confirms). Ownership is updated when transfer
  evidence is uploaded. Commission (success fee) is invoiced.
- Listing expires after N days. Seller can renew (re-inspection if the report is stale).

## 7. Route 4: Trade listing (dealer marketplace)

> **Disabled by default (ADR 0017).** `TRADE_MARKETPLACE_ENABLED=false`: Route 4 is never eligible, its endpoints answer
> 404 and no trade listing can be created. Cars that do not sell at auction are re-auctioned instead. The description
> below is kept for when the flag is turned on.


**Interpretation used here:** the "dealer marketplace" is a **B2B fixed-price catalogue visible
only to verified dealers** ("buy now"). It's used when a seller prefers a quick fixed price over an
auction, and for Trust Drive's own aged stock. *The alternative interpretation (dealers listing
their own cars to consumers) is a different product: decision D10.*
- `channel = 'trade'`, audience = active dealers only, price set by seller/ops.
- First dealer to click "Buy" (OTP confirm) wins. The transaction locks the listing row; a second
  buyer gets `409 ALREADY_SOLD`.
- Same commission/payment approach as auctions.

---

## 8. Listing creation (all channels)

| Channel | Created when | Preconditions (checked in one transaction) |
|---|---|---|
| `retail` | Inventory unit `ready` | Approved **certification** inspection (post-refurb) with report published; price set by pricing role; ≥ required media approved and plate-blurred; channel lock acquired |
| `owner` | Route 3 active | Approved inspection ≤ freshness; seller KYC; listing agreement accepted; channel lock acquired |
| `trade` | Route 4 active or aged retail stock moved | Approved inspection; price; channel lock acquired (retail listing must be unpublished first) |

Publishing writes `listing_search`, revalidates the ISR pages and emits `listing.published`.

## 9. Commission calculation

- `commission_rules(id, version, route, payer_side buyer|seller, basis percent|flat|slab,
  rate_bps, flat_amount, slabs jsonb, min_amount, max_amount, gst_rate_bps, effective_from, effective_to)`.
- Calculated **once at deal time** (auction award, trade purchase, owner sale confirmation) and stored
  as `commission_postings` with the rule id+version, base amount and computed amounts. It is never
  recomputed from current rules.
- Route 1 has no commission. Profit is margin, computed in the ledger.

## 10. Audit history

Three complementary trails:
1. `platform.status_transitions`: every state change (who, when, from, to, why).
2. `platform.audit_log`: every privileged command (price change, override, document view, role change)
   with before/after JSON diff, actor, IP and request id. Append-only (no UPDATE/DELETE grant).
3. Domain records are append-only by design (offers, bids, prices, valuations, route decisions, journal lines).

Together these reconstruct the full story of any vehicle: "who decided what, based on which
inspection/valuation version, and what money moved".
