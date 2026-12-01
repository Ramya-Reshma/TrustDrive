# 08: API Structure & Data Flows

All content is **[Proposed]**.

## 1. Conventions

| Topic | Convention |
|---|---|
| Style | REST over HTTPS, JSON, base path `/v1`. Resource nouns, plural. Commands that are state transitions use explicit action sub-resources: `POST /v1/offers/{id}/accept` (clearer than PATCH status, maps to the state machine) |
| Audiences | Path prefixes per audience with different serializers and guards: `/v1/public/*` (anonymous), `/v1/me/*` (customer/seller), `/v1/dealer/*`, `/v1/inspector/*`, `/v1/ops/*` (back-office), `/v1/webhooks/*` |
| Contracts | Zod schemas in `packages/contracts` → OpenAPI 3.1 → typed clients for web and Expo. Breaking changes need a new version or an additive field |
| IDs | UUIDs in paths; human numbers (`CASE-2026-000123`) for display/search only |
| Money | `{ "amount_paise": 84000000, "currency": "INR" }`, always integers |
| Time | ISO-8601 UTC in API; UI renders IST |
| Validation | Zod on body/query/params; unknown fields rejected; 422 with field errors |
| Concurrency | Mutable resources return `version` (and an `ETag`); updates send `If-Match` or `version`; mismatch → `409 VERSION_CONFLICT` |
| Idempotency | `Idempotency-Key` header **required** on: payments/orders, reservations, bids, offer/bid acceptance, seller submission, inspector sync mutations, refunds, payouts. Stored in `idempotency_keys(scope=user/device, key)` with request hash; replays return the original response; same key + different body → `422 IDEMPOTENCY_MISMATCH` |
| Auth | Session cookie (web) or `Authorization: Bearer` (Expo); step-up OTP token in `X-Action-Confirmation` for sensitive actions |
| Request ID | `X-Request-Id` accepted/generated, returned, logged, included in errors |

### 1.1 Response shapes

```json
// success (single)
{ "data": { "id": "…", "status": "published", "version": 3 } }

// success (list)
{ "data": [ … ], "page": { "next_cursor": "eyJwIjoiMjAyNi0…", "has_more": true },
  "meta": { "facets": { "fuel": { "petrol": 512, "diesel": 301 } } } }

// error
{ "error": { "code": "BID_TOO_LOW", "message": "Bid must be at least ₹4,41,000",
  "details": { "min_amount_paise": 44100000 }, "request_id": "req_01J…" } }
```

### 1.2 Error codes
HTTP status gives the class; `error.code` is a stable machine code the clients switch on.

| HTTP | Examples |
|---|---|
| 400 | `MALFORMED_REQUEST` |
| 401 | `UNAUTHENTICATED`, `SESSION_EXPIRED`, `STEP_UP_REQUIRED` |
| 403 | `FORBIDDEN` (has role, lacks permission/scope) |
| 404 | `NOT_FOUND` (also used when the resource exists but belongs to someone else, so ids aren't leaked) |
| 409 | `VERSION_CONFLICT`, `INVALID_TRANSITION`, `VEHICLE_CHANNEL_LOCKED`, `ALREADY_RESERVED`, `SLOT_TAKEN`, `CASE_ALREADY_OPEN`, `ALREADY_SOLD` |
| 410 | `OFFER_EXPIRED`, `AUCTION_CLOSED` |
| 422 | `VALIDATION_FAILED`, `BID_TOO_LOW`, `ROUTE_NOT_ELIGIBLE`, `INSPECTION_INCOMPLETE`, `IDEMPOTENCY_MISMATCH` |
| 429 | `RATE_LIMITED` (+ `Retry-After`) |
| 5xx | `INTERNAL`, `UPSTREAM_UNAVAILABLE` (Razorpay/SMS down) |

### 1.3 Pagination & filtering
- **Cursor (keyset) pagination** everywhere: `?limit=20&cursor=…` (max 100). Offset pagination is
  not offered (it's slow and unstable for live listings).
- Filtering: explicit query params, validated: `?city=bangalore&make=hyundai&model=creta&price_min=500000&price_max=1000000&fuel=petrol,diesel&transmission=automatic&year_min=2018&km_max=60000&body=suv&sort=price_asc`.
- Allowed sorts are an enum per endpoint (`relevance|price_asc|price_desc|newest|km_asc|year_desc`).
- Facet counts optional via `?include=facets` (computed on `listing_search`).

### 1.4 File uploads
1. `POST /v1/media/upload-slots` `{ client_media_id, context: {type, id}, mime, bytes, sha256 }` →
   `{ media_id, upload: { method: "PUT", url, headers, expires_at } }` (multipart parts for > 20 MB). Idempotent on `client_media_id`.
2. Client PUTs directly to R2.
3. `POST /v1/media/{id}/complete` → server HEADs the object, verifies size/sha256/mime, sets `uploaded`, enqueues processing.
4. Reads: `GET /v1/media/{id}/url?variant=w1280` → short-lived signed URL (restricted) or CDN URL (public).

### 1.5 Webhooks (inbound)
- `POST /v1/webhooks/razorpay`, `/v1/webhooks/msg91` (delivery reports), `/v1/webhooks/whatsapp`.
- Steps: verify signature on the **raw** body → insert `webhook_events` (unique provider event id; duplicate → 200 immediately) → enqueue processing job → return 200 fast. Processing is idempotent.
- Outbound webhooks to partners: not needed at launch.

## 2. Endpoint examples by module

### identity
```
POST   /v1/auth/otp/request                 {phone, purpose}
POST   /v1/auth/otp/verify                  {challenge_id, code} → session
POST   /v1/auth/logout · POST /v1/auth/logout-all
POST   /v1/auth/step-up                     {action, payload_hash} → confirmation token (after OTP)
GET    /v1/me
POST   /v1/dealer/applications              (organisation + KYC docs)
GET    /v1/ops/dealers?status=kyc_pending
POST   /v1/ops/dealers/{id}/activate | /suspend
POST   /v1/ops/staff · POST /v1/ops/staff/{id}/roles · DELETE /v1/ops/staff/{id}/roles/{assignmentId}
POST   /v1/ops/staff-devices/{id}/approve | /revoke
```

### public marketplace (listing)
```
GET    /v1/public/cities
GET    /v1/public/listings?city=…&filters…&cursor=…          (search)
GET    /v1/public/listings/{slug}                             (detail + public report + current price)
GET    /v1/public/listings/{slug}/similar
GET    /v1/public/catalog/makes · /makes/{slug}/models
POST   /v1/public/emi-quote                                   {price, down_payment, tenure} (pure calc)
GET    /v1/me/wishlist · PUT /v1/me/wishlist/{listingId} · DELETE /v1/me/wishlist/{listingId}
POST   /v1/me/enquiries                                       {listing_id, message}
```

### commerce
```
GET    /v1/public/listings/{id}/test-drive-slots?date=…
POST   /v1/me/test-drives                     {listing_id, type, slot_start, address?}   (Idempotency-Key)
POST   /v1/me/test-drives/{id}/cancel
POST   /v1/me/reservations                    {listing_id}  → {reservation, razorpay_order}  (Idempotency-Key)
GET    /v1/me/reservations/{id}               (status polled after checkout)
POST   /v1/me/reservations/{id}/cancel        (step-up)
GET    /v1/ops/test-drives?hub=…&date=…      · POST /v1/ops/test-drives/{id}/confirm | /complete | /no-show
POST   /v1/ops/sale-orders                    {reservation_id, items[]}
POST   /v1/ops/sale-orders/{id}/payments      (record balance payment link / bank transfer)
POST   /v1/ops/sale-orders/{id}/deliver       · POST /v1/ops/sale-orders/{id}/return
POST   /v1/ops/refunds                        {payment_id, amount, reason}   (finance approval flow)
```

### acquisition
```
POST   /v1/me/sell-requests                   {registration, km, city, expected_price?, photos[]}   (Idempotency-Key)
GET    /v1/me/sell-requests · GET /v1/me/sell-requests/{caseId}
GET    /v1/me/offers/{id} · POST /v1/me/offers/{id}/accept (step-up) · /reject · /counter {amount}
GET    /v1/ops/cases?status=…&city=…&assignee=me
POST   /v1/ops/cases/{id}/qualify | /reject | /close
POST   /v1/ops/cases/{id}/evaluation-jobs     {window, address}
GET    /v1/ops/cases/{id}/valuations · POST /v1/ops/cases/{id}/valuations (manual override)
GET    /v1/ops/cases/{id}/routing             (eligibility + recommendation)
POST   /v1/ops/cases/{id}/route-decisions     {route, reason, override?}
POST   /v1/ops/route-decisions/{id}/withdraw  {reason}
POST   /v1/ops/cases/{id}/offers              {amount, valid_until, conditions}
POST   /v1/ops/offers/{id}/approve | /send | /withdraw
GET    /v1/ops/purchase-orders/{id} · POST /v1/ops/purchase-orders/{id}/documents · /ready-for-payment · /handover
```

### auction
```
POST   /v1/ops/auctions                       {case_id | inventory_unit_id, reserve, start_at, end_at, decision_hours}
POST   /v1/ops/auctions/{id}/schedule | /cancel
GET    /v1/dealer/auctions?status=live        (only invited)
GET    /v1/dealer/auctions/{id}               (report, my_bid, rank_status, ends_at, server_time)
POST   /v1/dealer/auctions/{id}/bids          {amount_paise}   (Idempotency-Key)
POST   /v1/dealer/auction-results/{id}/confirm
GET    /v1/me/auctions/{id}/result            (seller: top bid, deadline)
POST   /v1/me/auctions/{id}/accept (step-up) | /reject
```

### inspection
```
GET    /v1/inspector/sync?cursor=…            (pull jobs, templates, reshoot tasks)
POST   /v1/inspector/sync/mutations           [{client_mutation_id, seq, type, payload}]
POST   /v1/media/upload-slots · POST /v1/media/{id}/complete
GET    /v1/ops/inspection-jobs?status=…&date=… · POST /v1/ops/inspection-jobs/{id}/assign {inspector_id}
POST   /v1/ops/inspection-jobs/{id}/release-lease  (qc_lead)
GET    /v1/ops/qc/queue · POST /v1/ops/inspections/{id}/qc/claim
POST   /v1/ops/inspections/{id}/qc/decision   {outcome, findings[]}
GET    /v1/ops/inspection-reports/{id}        (internal) · GET /v1/public/reports/{id} (public payload)
POST   /v1/ops/checklist-templates · POST /v1/ops/checklist-templates/{id}/publish
```

### inventory & listing (back-office)
```
GET    /v1/ops/inventory?status=…&hub=…
POST   /v1/ops/inventory/{id}/receive | /refurb-jobs | /ready | /move
POST   /v1/ops/listings                       {vehicle_id, channel, inventory_unit_id?, report_id, price, media[]}
POST   /v1/ops/listings/{id}/publish | /pause | /withdraw
POST   /v1/ops/listings/{id}/prices           {price_paise, reason}   (If-Match)
GET    /v1/dealer/trade-listings · POST /v1/dealer/trade-listings/{id}/buy  (step-up, Idempotency-Key)
```

### finance
```
POST   /v1/ops/expenses · POST /v1/ops/expenses/{id}/submit | /approve | /reject
GET    /v1/ops/finance/vehicles/{vehicleId}/pnl
GET    /v1/ops/finance/journal?source_type=…&source_id=…
POST   /v1/ops/finance/journal-entries        (manual adjustment, maker)  · POST …/{id}/approve (checker)
POST   /v1/ops/finance/journal-entries/{id}/reverse {reason}
POST   /v1/ops/payouts · POST /v1/ops/payouts/{id}/approve | /mark-paid {utr}
POST   /v1/ops/finance/periods/{id}/close
```

### notify, media, ops
```
GET/PUT /v1/me/notification-preferences
POST   /v1/me/devices                         {push_token, platform}
GET    /v1/ops/tasks?assignee=me&status=open · POST /v1/ops/tasks/{id}/complete
GET/PUT /v1/ops/settings/{key}               (versioned, audited)
GET    /v1/ops/audit?entity_type=…&entity_id=…
```

## 3. Key data flows

### Flow 1: Customer searches for a car
1. Browser requests `/used-cars-in-bangalore?fuel=petrol` → Next.js server component (ISR-cached shell, per-filter results not cached beyond 60s).
2. Next.js calls `GET /v1/public/listings?city=bangalore&fuel=petrol&include=facets`.
3. API (listing module) queries `listing_search` (city-led composite index), returns cards + `next_cursor` + facets; CDN caches the public GET for 30–60s keyed by full query.
4. Card images come from the CDN (`td-public` variants, AVIF/WebP, `srcset`).
5. Infinite scroll uses `next_cursor`. PostHog captures `search_performed` with filters (no PII).

### Flow 2: Customer books a test drive
```mermaid
sequenceDiagram
  participant C as Customer (web)
  participant API as API (commerce)
  participant DB as Postgres
  participant W as Worker
  C->>API: GET /test-drive-slots?date=…
  API-->>C: free slots (hub capacity − bookings, vehicle not reserved)
  C->>API: POST /me/test-drives (Idempotency-Key) — OTP login if needed
  API->>DB: Tx: insert test_drive (exclusion constraint on vehicle+slot), outbox test_drive.booked
  alt slot overlap
    DB-->>API: exclusion violation
    API-->>C: 409 SLOT_TAKEN + alternative slots
  else ok
    API-->>C: 201 requested
    W->>W: notify customer (WhatsApp) + ops task "confirm test drive"
  end
```

### Flow 3: Seller submits a car
1. `POST /v1/me/sell-requests` (OTP-authenticated, Idempotency-Key) with registration, km, city, optional photos (uploaded beforehand via upload slots with context `submission`).
2. Tx: normalize reg → `resolve_vehicle` → if an open case exists, insert a `case_submission` to it (`202 linked_to_existing`), else create case `new` + submission snapshot; outbox `case.created`.
3. Worker: optional registration lookup (D8) enriches the vehicle; ops task "Call seller" (SLA 30 min business hours); WhatsApp confirmation to seller.

### Flow 4: Admin evaluates and routes the car
1. Ops qualifies → creates evaluation job → inspection → QC approval (Flows 7–8).
2. `inspection.approved` → acquisition generates **valuation** and **routing evaluation**, case → `awaiting_decision`, task "Decide route".
3. Admin opens `GET /v1/ops/cases/{id}/routing`, picks route → `POST /route-decisions`.
4. Tx: route decision `active` (partial unique), case `route_active`, draft artefact (offer/auction/listing), audit, outbox `case.routed`.

### Flow 5: Dealers submit bids
1. Auction scheduled; at `start_at` the worker acquires the channel lock and sets `live`; invited dealers get push/WhatsApp.
2. `POST /v1/dealer/auctions/{id}/bids` (Idempotency-Key): Tx with `SELECT auction FOR UPDATE` → checks `status=live`, `now() < end_at`, dealer eligible, amount ≥ minimum → previous own bid `outbid` → insert bid.
3. Response includes `rank_status` and `server_time` (clients show countdown from server time, not device time).
4. At `end_at` the worker closes the auction (idempotent job), ranks bids, sets `awaiting_seller`, notifies the seller with deadline.

### Flow 6: Seller accepts an offer (Trust Drive offer or top bid)
1. Seller opens link → `GET /v1/me/offers/{id}` (or auction result) → step-up OTP → `POST …/accept` with Idempotency-Key.
2. Tx: lock offer/auction; check `now() < valid_until/decision_deadline` (else `410 OFFER_EXPIRED`); set accepted/awarded; withdraw siblings; create purchase order or auction result; audit with IP/device/terms version; outbox.
3. Worker notifies ops (Route 1 PO tasks) or the winning dealer (Route 2 confirmation deadline).

### Flow 7: Inspector completes an inspection
1. App pulls job (`/sync`), works offline; all data in SQLite + files.
2. On connectivity: mutations batch → upload slots → R2 PUTs → completes → `SUBMIT_INSPECTION` mutation.
3. Server: `submitted_pending_media` until all referenced media `uploaded` → `submitted`; outbox `inspection.submitted` → QC queue.

### Flow 8: QC approves the inspection
1. Reviewer claims (`/qc/claim`, 30-min lease) → reviews → `POST /qc/decision {outcome: approved, findings}`.
2. Tx: four-eyes check; inspection `approved`; job `approved`; odometer reading recorded; outbox `inspection.approved`.
3. Worker: generate report (JSON snapshot + PDF in private bucket; public payload), publish approved listing-eligible photos to public bucket with plate blur, then emit `report.published`.
4. Downstream: acquisition (valuation/routing) or inventory (unit `ready` if certification).

### Flow 9: Vehicle is published
1. Ops `POST /v1/ops/listings` (draft) → selects report version, media order, price.
2. `POST /listings/{id}/publish`: Tx checks preconditions per channel, acquires `vehicle_channel_locks` (fails with `409 VEHICLE_CHANNEL_LOCKED` if an auction/other listing is live), inserts first `listing_prices`, status `published`, upserts `listing_search`, outbox.
3. Worker revalidates Next.js ISR paths (`/used-cars-in-{city}`, listing slug), updates sitemap, notifies matching price alerts.

### Flow 10: Vehicle is purchased (Route 1) and resold
```mermaid
sequenceDiagram
  participant S as Seller
  participant OPS as Ops/Finance
  participant API as API
  participant C as Customer
  participant RZP as Razorpay
  S->>API: accept offer → purchase order
  OPS->>API: documents verified, payout approved & paid (UTR)
  API->>API: purchase.completed → inventory unit received, ownership seller→Trust Drive
  OPS->>API: refurb expenses, certification inspection → QC approved
  OPS->>API: publish retail listing (channel lock)
  C->>API: POST reservation (Idempotency-Key)
  API->>API: Tx: reservation pending_payment (price snapshot, hold 30 min)
  API->>RZP: create order (worker, after commit)
  C->>RZP: pay
  RZP->>API: webhook payment.captured (signed)
  API->>API: Tx: payment captured → reservation confirmed → listing reserved → journal (deposit liability)
  OPS->>API: sale order + balance payment + delivery
  API->>API: sale.completed → listing sold, lock released, unit sold, ownership TD→customer, journal (revenue + COGS)
```

### Flow 11: Financial records are generated
1. Business modules emit events in the same transaction as the business change (outbox).
2. Finance consumers map event → posting rule → `journal_entry` with `idempotency_key = event_type:source_id`
   (replay-safe), dimension tags (vehicle, route, party), balanced lines (deferred check).
3. Nightly: integrity check + Razorpay settlement reconciliation + materialized `vehicle_pnl` refresh.
4. Finance views `GET /v1/ops/finance/vehicles/{id}/pnl`. Corrections only via reversal endpoints.
