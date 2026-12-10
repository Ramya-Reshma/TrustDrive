# 05: Database Architecture

PostgreSQL 16+ is the primary and only database at launch. [Proposed]
No alternative is justified: the domain is relational, needs strong constraints and transactions,
and Postgres covers JSONB (snapshots), full-text/trigram search, range types (bookings, ownership)
and PostGIS (later, inspector routing).

## 1. Conventions

| Topic | Rule |
|---|---|
| Schemas | One per module (`identity`, `vehicle`, `acquisition`, `auction`, `inspection`, `inventory`, `listing`, `commerce`, `finance`, `media`, `notify`, `ops`, `platform`, `reporting`) |
| Primary keys | `id uuid` (UUIDv7, time-ordered, client-generatable for offline) |
| Human numbers | `*_number text unique` from `platform.sequences` (e.g. `CASE-2026-000123`, `SO-…`, `INV-…`) |
| Money | `bigint` **paise** + `currency char(3) default 'INR'`. Never `float`/`numeric` in app code |
| Time | `timestamptz`; business dates (`fiscal_date`) as `date` in IST |
| Mutable aggregates | `version int not null default 1` for optimistic locking (`UPDATE … WHERE id=$1 AND version=$2`) |
| Status | `text` + `CHECK (status IN (…))`; one status column per aggregate, its own state machine |
| Soft delete | Not used for business records; aggregates end in terminal statuses. `archived_at` for config/catalog only |
| Append-only tables | `status_transitions`, `audit_log`, `bids`, `listing_prices`, `valuations`, `purchase_offers`, `route_decisions`, `journal_*`, `payments` events: app DB role has **no UPDATE/DELETE** grant (or trigger blocks it) |
| Snapshots | JSONB snapshots where a decision depended on data that may later change (submission, valuation inputs, price at reservation, commission rule) |
| Normalization | Reg numbers: uppercase, no spaces/hyphens. VIN: uppercase, no spaces. Phones: E.164 |
| FKs | Within a schema: real FKs. Across schemas: real FKs too (same DB) but **only the owning module writes**. Keeps integrity without coupling code |

## 2. Review of the original entities

| Original entity | Verdict | New design |
|---|---|---|
| `Car` | **Split** | `vehicle.vehicles` (identity) + `inventory.inventory_units` (Trust Drive stock) + `listing.listings` / `listing_prices` (market offer) |
| `CarImage` | **Replace** | `media.media_objects` + `listing.listing_media` (ordered, approved selection) + `inspection.inspection_media` |
| `City`, `Hub` | Keep | `vehicle.cities`, `vehicle.hubs` (+ `ops.service_areas` polygons later) |
| `Make`, `Model` | Keep + extend | Add `variants`, `variant_specs`, `variant_features` (specs belong to the variant, not the car) |
| `User` | **Merge** with `StaffUser` | `identity.users` + `role_assignments` + `staff_profiles` / `dealer_profiles` + `parties` |
| `StaffUser` | Merge (above) | — |
| `Wishlist` | Keep | `listing.wishlists(user_id, listing_id)`, unique pair |
| `InspectionReport` | **Redesign** | Generated, immutable, versioned `inspection.inspection_reports` |
| `TestDriveBooking` | Keep + constrain | `commerce.test_drives` with `tstzrange` + exclusion constraint |
| `SellLead` | **Replace** | `acquisition.acquisition_cases` + `case_submissions` (snapshot) + vehicle link |
| `InspectionJob` | Keep + extend | Purpose, lease/lock, version, links to case/unit |
| `ChecklistTemplate`, `ChecklistItem` | Keep + version | Add `checklist_sections`, `shot_requirements`, `version`, `status` |
| `InspectionAnswer` | Keep | Add client id, severity, QC adjustment via `qc_findings` |
| `InspectionMedia` | Keep (as link) | Links `inspections` ↔ `media_objects` with shot/answer/damage context |
| `DamageMark` | Keep | + multiple photos, repair estimate |
| `VehicleDocs` | **Replace** | `vehicle.vehicle_documents` (one row per document version, typed, verified) |
| `AuditLog` | Keep + harden | Append-only, partitioned monthly, plus separate `status_transitions` |

## 3. Entity definitions

Notation: `PK` primary key, `FK→` foreign key, `U` unique, `UP(…) WHERE …` partial unique, `IX` index.

### 3.1 platform
```
audit_log(id PK, occurred_at, actor_user_id FK→users null, actor_type user|system|webhook,
  action text, entity_type, entity_id, before jsonb, after jsonb, ip inet, user_agent, request_id)
  IX(entity_type, entity_id, occurred_at) · IX(actor_user_id, occurred_at) · partition by month
status_transitions(id PK, entity_type, entity_id, from_status, to_status, event, actor_user_id,
  reason, metadata jsonb, occurred_at)  IX(entity_type, entity_id, occurred_at)
outbox_events(id PK, aggregate_type, aggregate_id, event_type, payload jsonb, occurred_at,
  dispatched_at null, attempts)  IX(dispatched_at) WHERE dispatched_at IS NULL
idempotency_keys(id PK, scope text, key text, request_hash, response_status, response_body jsonb,
  created_at, expires_at)  U(scope, key)
webhook_events(id PK, provider, provider_event_id, event_type, payload jsonb, signature_valid,
  received_at, processed_at, error)  U(provider, provider_event_id)
sequences(name PK, prefix, next_value)
```

### 3.2 identity
```
users(id PK, phone_e164 U, phone_verified_at, name, email null U, status active|suspended|deleted,
  created_at, last_login_at)
sessions(id PK, user_id FK, token_hash U, device_id null, ip, user_agent, created_at, expires_at, revoked_at)
otp_challenges(id PK, phone_e164, purpose login|confirm_action, code_hash, attempts, expires_at,
  consumed_at, ip)  IX(phone_e164, created_at)
roles(id PK, code U) · permissions(id PK, code U)  e.g. 'auction.bid.place'
role_permissions(role_id FK, permission_id FK) PK(role_id, permission_id)
role_assignments(id PK, user_id FK, role_id FK, scope_type global|city|hub|organisation,
  scope_id null, granted_by, granted_at, revoked_at)
  UP(user_id, role_id, scope_type, scope_id) WHERE revoked_at IS NULL
parties(id PK, type person|organisation, display_name, user_id FK null U, organisation_id FK null U,
  pan_last4, gstin null, kyc_status none|pending|verified|rejected)
organisations(id PK, legal_name, trade_name, gstin U null, pan, address jsonb, city_id FK, status)
organisation_members(organisation_id FK, user_id FK, member_role owner|buyer|viewer) PK(both)
dealer_profiles(organisation_id PK FK, tier, deposit_required_paise, deposit_held_paise,
  credit_limit_paise, status applied|kyc_pending|active|suspended|terminated, strikes int,
  operating_city_ids uuid[], activated_at)
staff_profiles(user_id PK FK, employee_code U, hub_id FK, skills text[], max_jobs_per_day, active)
staff_devices(id PK, user_id FK, device_fingerprint, platform, model, app_version, push_token,
  approved_by, approved_at, revoked_at)  UP(user_id, device_fingerprint) WHERE revoked_at IS NULL
consents(id PK, user_id FK, purpose, version, granted_at, withdrawn_at)
kyc_records(id PK, party_id FK, type pan|gstin|aadhaar_masked|bank_account, reference_masked,
  document_media_id FK, status, verified_by, verified_at)
```

### 3.3 vehicle
```
cities(id PK, name, slug U, state, active) · hubs(id PK, city_id FK, name, address, geo point, capacity, active)
makes(id PK, name, slug U) · models(id PK, make_id FK, name, slug, body_type) U(make_id, slug)
variants(id PK, model_id FK, name, slug, fuel, transmission, engine_cc, launch_year, discontinued_year)
  U(model_id, slug)
variant_specs(variant_id PK FK, specs jsonb) · variant_features(variant_id FK, category, feature_code)
vehicles(id PK, vin_normalized null, registration_normalized null, engine_number null,
  variant_id FK null, make_id FK, model_id FK, mfg_year, mfg_month, reg_date, fuel, transmission,
  color, identity_status unverified|verified|mismatch, created_at, version)
  UP(vin_normalized) WHERE vin_normalized IS NOT NULL
  UP(registration_normalized) WHERE registration_normalized IS NOT NULL
vehicle_documents(id PK, vehicle_id FK, type rc|insurance|puc|noc|form29|form30|service_record|invoice|other,
  media_id FK, version int, valid_from, valid_to, verification_status pending|verified|rejected,
  verified_by, verified_at, extracted jsonb)  IX(vehicle_id, type)
vehicle_ownerships(id PK, vehicle_id FK, owner_party_id FK, owner_serial int, period tstzrange,
  source manual|registration_lookup|purchase_order|sale_order|auction_result, source_id,
  rto_transfer_status not_required|pending|done)
  EXCLUDE USING gist (vehicle_id WITH =, period WITH &&)
vehicle_odometer_readings(id PK, vehicle_id FK, km int, source inspection|seller|document|service,
  source_id, recorded_at, anomaly boolean)  IX(vehicle_id, recorded_at)
vehicle_encumbrances(id PK, vehicle_id FK, lender_name, status active|noc_received|closed, evidence_media_id)
vehicle_channel_locks(id PK, vehicle_id FK, holder_type listing|auction, holder_id, acquired_at, released_at)
  UP(vehicle_id) WHERE released_at IS NULL
```

### 3.4 acquisition
```
acquisition_cases(id PK, case_number U, vehicle_id FK, seller_party_id FK, source web|call|walk_in|trade_in,
  city_id FK, assigned_to FK→users, status, seller_expected_price_paise, route_attempts int,
  closed_reason, created_at, closed_at, version)
  UP(vehicle_id) WHERE status NOT IN ('completed','closed_lost','rejected','duplicate')
  IX(status, city_id, created_at) · IX(seller_party_id)
case_submissions(id PK, case_id FK, submitted_by_user_id, channel, payload jsonb, media_ids uuid[], submitted_at)
valuations(id PK, case_id FK, vehicle_id FK, inspection_report_id FK null, model_version, source model|manual,
  inputs jsonb, retail_estimate_paise, refurb_estimate_paise, max_purchase_paise,
  dealer_bid_low_paise, dealer_bid_high_paise, confidence, reason, created_by, created_at)
routing_rule_sets(id PK, version U, rules jsonb, active_from, active_to)
routing_evaluations(id PK, case_id FK, valuation_id FK, rule_set_id FK, results jsonb, recommended_route, created_at)
route_decisions(id PK, case_id FK, route direct_purchase|dealer_auction|owner_listing|trade_listing,
  routing_evaluation_id FK, overridden boolean, reason, decided_by, decided_at,
  status active|succeeded|failed|withdrawn, ended_reason, ended_at)
  UP(case_id) WHERE status = 'active'
purchase_offers(id PK, case_id FK, route_decision_id FK, valuation_id FK, amount_paise, valid_until,
  terms_version, conditions jsonb, status, supersedes_offer_id FK null, seller_counter_paise,
  approved_by, responded_at, response_ip, created_by, created_at)
  UP(case_id) WHERE status IN ('sent')   UP(case_id) WHERE status = 'accepted'
purchase_orders(id PK, po_number U, case_id FK U, offer_id FK U, vehicle_id FK, seller_party_id FK,
  agreed_price_paise, loan_payoff_paise, net_to_seller_paise, status, handover_at, version)
po_document_checklist(po_id FK, doc_type, required, vehicle_document_id FK null, status) PK(po_id, doc_type)
commission_rules(id PK, code, version, route, payer_side buyer|seller, basis percent|flat|slab,
  rate_bps, flat_paise, slabs jsonb, min_paise, max_paise, gst_rate_bps, effective_from, effective_to)
  U(code, version)
```

### 3.5 auction
```
auctions(id PK, auction_number U, vehicle_id FK, case_id FK null, inventory_unit_id FK null,
  route_decision_id FK null, format live|sealed (v2; run_id, hard_end_at, extension_count, attempt_number, previous_auction_id, increment_ladder, scope), inspection_report_id FK, start_price_paise,
  reserve_price_paise, min_increment_paise, start_at, end_at, decision_deadline, status,
  commission_rule_id FK, version)
  CHECK (num_nonnulls(case_id, inventory_unit_id) = 1) · IX(status, end_at)
auction_invitations(auction_id FK, dealer_org_id FK, eligibility_snapshot jsonb, notified_at) PK(both)
bids(id PK, auction_id FK, dealer_org_id FK, placed_by_user_id FK, amount_paise, placed_at (DB clock),
  status active|outbid|withdrawn|won|lost|expired, idempotency_key)
  UP(auction_id, dealer_org_id) WHERE status = 'active'
  IX(auction_id, amount_paise DESC, placed_at)
auction_results(id PK, auction_id FK U, winning_bid_id FK U, seller_decision accepted|rejected|expired,
  seller_decided_at, dealer_confirmed_at, buyer_premium_paise, seller_fee_paise, rule_snapshot jsonb,
  status awarded|completed|defaulted)
```

### 3.6 inspection
```
checklist_templates(id PK, code, purpose, version, status, scoring jsonb) U(code, version)
checklist_sections(id PK, template_id FK, code, label, weight, position)
checklist_items(id PK, section_id FK, code, label, input_type, options jsonb, requires_photo_on text[],
  weight, red_flag boolean, position)  U(section_id, code)
shot_requirements(id PK, template_id FK, code, label, required, overlay_asset, position) U(template_id, code)
inspection_jobs(id PK, job_number U, purpose, vehicle_id FK, case_id FK null, inventory_unit_id FK null,
  hub_id FK, address jsonb, geo point, window tstzrange, assignee_id FK null, priority, status,
  lock_device_id FK null, lock_expires_at, created_by, version)
  IX(assignee_id, status) · IX(status, hub_id)
inspections(id PK (client-generated), job_id FK, template_id FK, inspector_id FK, device_id FK,
  started_at, submitted_at, received_at, checkin_geo point, checkin_distance_m, status,
  qc_lease_user_id, qc_lease_expires_at, flags text[], version)
  IX(job_id) · IX(status, submitted_at)
inspection_answers(id PK (client), inspection_id FK, item_id FK, value jsonb, severity ok|minor|major|na,
  note, device_updated_at)  U(inspection_id, item_id)
inspection_media(id PK (client), inspection_id FK, media_id FK U, shot_code null, answer_id FK null,
  damage_mark_id FK null, captured_at, geo point)  U(inspection_id, media_id)
damage_marks(id PK (client), inspection_id FK, panel_code, x numeric, y numeric, damage_type, severity,
  repair_estimate_paise null, note)
tyre_readings(inspection_id FK, position, brand, size, tread_mm numeric(3,1), dot_week_year, condition)
  PK(inspection_id, position)
obd_codes(id PK, inspection_id FK, code, description, status)
qc_reviews(id PK, inspection_id FK, reviewer_id FK, outcome approved|reshoot|rejected, notes, created_at)
  CHECK reviewer_id <> inspector (enforced in service + trigger)
qc_findings(id PK, qc_review_id FK, target_type shot|item|damage, target_ref, finding ok|reshoot|adjust,
  reason_code, original_value jsonb, adjusted_value jsonb)
inspection_reports(id PK, vehicle_id FK, inspection_id FK U, version, overall_score numeric(3,1),
  section_scores jsonb, red_flags text[], retail_eligible boolean, public_payload jsonb,
  internal_payload jsonb, pdf_media_id FK, generated_at, superseded_by FK null)
  U(vehicle_id, version)
inspection_quarantine(id PK, original_job_id, device_id, payload jsonb, reason, resolved_by, resolution, resolved_at)
inspector_availability(user_id FK, date, slots tstzrange[], zone_ids uuid[]) PK(user_id, date)
```

### 3.7 inventory
```
inventory_units(id PK, unit_number U, vehicle_id FK, purchase_order_id FK null, auction_result_id FK null,
  hub_id FK, status, acquired_at, ready_at, sold_at, version)
  UP(vehicle_id) WHERE status <> 'closed' · IX(status, hub_id)
refurb_jobs(id PK, unit_id FK, status, estimate_paise, approved_by, started_at, completed_at)
refurb_tasks(id PK, refurb_job_id FK, category, description, vendor_id FK null, estimate_paise,
  actual_expense_id FK→finance.expenses null, status)
unit_movements(id PK, unit_id FK, from_hub_id, to_hub_id, reason, moved_at, expense_id FK null)
```

### 3.8 listing
```
listings(id PK, listing_number U, vehicle_id FK, channel retail|owner|trade, audience public|dealers,
  seller_party_id FK, inventory_unit_id FK null, route_decision_id FK null, inspection_report_id FK,
  status, slug U, city_id FK, hub_id FK null, highlights text[], published_at, ended_at, end_reason, version)
  CHECK (channel <> 'retail' OR inventory_unit_id IS NOT NULL)
  UP(vehicle_id) WHERE status IN ('published','reserved','paused')
listing_prices(id PK, listing_id FK, price_paise, effective_from, set_by, reason)
  IX(listing_id, effective_from DESC)
listing_media(listing_id FK, media_id FK, position, role cover|gallery|damage) PK(listing_id, media_id)
listing_search(listing_id PK, city_id, channel, audience, make_id, model_id, variant_id, body_type, fuel,
  transmission, year, km, price_paise, owners, color, score, published_at, title_tsv tsvector, facets jsonb)
  IX(city_id, channel, price_paise) · IX(city_id, make_id, model_id) · IX(city_id, year) ·
  IX(city_id, km) · GIN(title_tsv) · GIN(title gin_trgm_ops)
wishlists(user_id FK, listing_id FK, created_at) PK(user_id, listing_id)
enquiries(id PK, listing_id FK, user_id FK null, phone, message, status, assigned_to, created_at)
price_alerts(id PK, user_id FK, criteria jsonb, active)
```

### 3.9 commerce
```
test_drive_slots(id PK, hub_id FK, slot tstzrange, capacity int)  (hub-level capacity)
test_drives(id PK, listing_id FK, vehicle_id FK, customer_user_id FK, type home|hub, slot tstzrange,
  address jsonb null, assigned_staff_id FK null, status, cancel_reason, version)
  EXCLUDE USING gist (vehicle_id WITH =, slot WITH &&) WHERE (status IN ('requested','confirmed'))
  IX(customer_user_id) · IX(assigned_staff_id, slot)
reservations(id PK, reservation_number U, listing_id FK, vehicle_id FK, customer_user_id FK,
  price_snapshot_paise, listing_price_id FK, deposit_paise, hold_expires_at, status, version)
  UP(listing_id) WHERE status IN ('pending_payment','confirmed')
sale_orders(id PK, so_number U, listing_id FK, reservation_id FK null U, vehicle_id FK, buyer_party_id FK,
  seller_party_id FK, channel, agreed_price_paise, status, delivered_at, return_window_ends_at, version)
  UP(vehicle_id) WHERE status NOT IN ('cancelled','returned')  -- one live sale per vehicle
sale_order_items(id PK, sale_order_id FK, type vehicle|warranty|rsa|service_pack|fee|discount, amount_paise, tax_paise)
payments(id PK, payment_number U, purpose reservation_deposit|sale_payment|dealer_purchase|fee,
  payer_party_id FK, reservation_id FK null, sale_order_id FK null, amount_paise, provider razorpay|bank_transfer|cash,
  provider_order_id U null, provider_payment_id U null, status created|authorized|captured|failed|refunded_partial|refunded,
  captured_at, idempotency_key U)
refunds(id PK, payment_id FK, amount_paise, reason, provider_refund_id U null, status requested|processing|processed|failed,
  requested_by, approved_by, attempts, last_error)
deliveries(id PK, sale_order_id FK U, scheduled_at, delivered_at, odometer_km, checklist jsonb, signed_media_id)
```

### 3.10 finance (detail in [07-finance.md](07-finance.md))
```
ledger_accounts(id PK, code U, name, type asset|liability|equity|income|expense, normal_side debit|credit, active)
journal_entries(id PK, entry_number U, fiscal_date, entry_type, source_type, source_id, description,
  reverses_entry_id FK null U, posted_by, posted_at, idempotency_key U)
journal_lines(id PK, entry_id FK, account_id FK, debit_paise >= 0, credit_paise >= 0,
  vehicle_id FK null, case_id null, route null, party_id FK null, inventory_unit_id null, sale_order_id null,
  cost_centre_id null, memo)
  CHECK (debit_paise = 0) <> (credit_paise = 0) · IX(vehicle_id) · IX(party_id) · IX(account_id, entry_id)
  + deferred constraint trigger: per entry SUM(debit) = SUM(credit)
expenses(id PK, expense_number U, category inspection|refurb|logistics|marketing|rto|commission|other,
  vehicle_id FK null, inventory_unit_id null, vendor_id FK null, amount_paise, tax_paise, invoice_media_id,
  status draft|submitted|approved|rejected|posted, submitted_by, approved_by, journal_entry_id FK null)
vendors(id PK, name, gstin, bank_ref_masked, category)
payouts(id PK, payee_party_id FK, purpose seller_payment|loan_payoff|dealer_refund|vendor, amount_paise,
  source_type, source_id, method, provider_ref U null, status, approved_by, journal_entry_id FK null)
commission_postings(id PK, source_type auction_result|sale_order|trade, source_id, rule_id FK, base_paise,
  commission_paise, gst_paise, payer_party_id FK, journal_entry_id FK)  U(source_type, source_id, rule_id)
fiscal_periods(id PK, start_date, end_date, status open|closing|closed)
```

### 3.11 media, notify, ops
```
media_objects(id PK (client-generatable), bucket, object_key U, mime, bytes, sha256, width, height,
  exif jsonb, phash, sensitivity public|internal|restricted, owner_context_type, owner_context_id,
  uploaded_by FK, status pending|uploaded|processed|quarantined|deleted, created_at)
  U(owner_context_type, owner_context_id, id) · IX(owner_context_type, owner_context_id, sha256)
media_variants(media_id FK, variant thumb|w640|w1280|blurred, object_key, bucket) PK(media_id, variant)
media_access_log(id PK, media_id FK, user_id FK, purpose, accessed_at)   -- restricted docs only
notification_templates(id PK, code, channel, version, provider_template_id, body, variables text[]) U(code, channel, version)
notifications(id PK, template_code, channel, recipient_user_id, to_address_masked, payload jsonb,
  status queued|sent|delivered|failed, provider_message_id U null, attempts, created_at)
device_tokens(id PK, user_id FK, token U, platform, revoked_at)
ops_tasks(id PK, type, entity_type, entity_id, assignee_id, due_at, status, priority) IX(assignee_id, status, due_at)
system_settings(key, version, value jsonb, changed_by, changed_at) PK(key, version)
```

## 4. ER diagram

Split into three diagrams for readability. Cross-diagram entities are repeated with only their key.

### 4.1 Identity, vehicle, acquisition, auction

```mermaid
erDiagram
  USERS ||--o{ ROLE_ASSIGNMENTS : has
  ROLES ||--o{ ROLE_ASSIGNMENTS : grants
  USERS ||--o| PARTIES : "acts as"
  ORGANISATIONS ||--o| PARTIES : "is"
  ORGANISATIONS ||--o| DEALER_PROFILES : has
  ORGANISATIONS ||--o{ ORGANISATION_MEMBERS : has
  USERS ||--o{ ORGANISATION_MEMBERS : "member of"

  MAKES ||--o{ MODELS : has
  MODELS ||--o{ VARIANTS : has
  VARIANTS ||--o{ VEHICLES : "is variant of"
  VEHICLES ||--o{ VEHICLE_DOCUMENTS : has
  VEHICLES ||--o{ VEHICLE_OWNERSHIPS : "owned via"
  PARTIES ||--o{ VEHICLE_OWNERSHIPS : owns
  VEHICLES ||--o{ ODOMETER_READINGS : has
  VEHICLES ||--o{ VEHICLE_CHANNEL_LOCKS : "locked by"

  VEHICLES ||--o{ ACQUISITION_CASES : "subject of"
  PARTIES ||--o{ ACQUISITION_CASES : sells
  ACQUISITION_CASES ||--o{ CASE_SUBMISSIONS : receives
  ACQUISITION_CASES ||--o{ VALUATIONS : has
  ACQUISITION_CASES ||--o{ ROUTING_EVALUATIONS : has
  ACQUISITION_CASES ||--o{ ROUTE_DECISIONS : has
  ROUTE_DECISIONS ||--o{ PURCHASE_OFFERS : produces
  PURCHASE_OFFERS ||--o| PURCHASE_ORDERS : "accepted into"
  ROUTE_DECISIONS ||--o| AUCTIONS : produces
  AUCTIONS ||--o{ AUCTION_INVITATIONS : invites
  ORGANISATIONS ||--o{ BIDS : places
  AUCTIONS ||--o{ BIDS : receives
  AUCTIONS ||--o| AUCTION_RESULTS : ends_with
  BIDS ||--o| AUCTION_RESULTS : wins
  COMMISSION_RULES ||--o{ AUCTIONS : applies

  VEHICLES {
    uuid id PK
    text vin_normalized UK
    text registration_normalized UK
    uuid variant_id FK
    text identity_status
  }
  ACQUISITION_CASES {
    uuid id PK
    uuid vehicle_id FK
    uuid seller_party_id FK
    text status
  }
  ROUTE_DECISIONS {
    uuid id PK
    uuid case_id FK
    text route
    text status
  }
  BIDS {
    uuid id PK
    uuid auction_id FK
    uuid dealer_org_id FK
    bigint amount_paise
    text status
  }
```

### 4.2 Inspection, inventory, listing, commerce

```mermaid
erDiagram
  VEHICLES ||--o{ INSPECTION_JOBS : "inspected in"
  ACQUISITION_CASES ||--o{ INSPECTION_JOBS : requests
  INVENTORY_UNITS ||--o{ INSPECTION_JOBS : requests
  INSPECTION_JOBS ||--o{ INSPECTIONS : attempts
  CHECKLIST_TEMPLATES ||--o{ CHECKLIST_SECTIONS : has
  CHECKLIST_SECTIONS ||--o{ CHECKLIST_ITEMS : has
  CHECKLIST_TEMPLATES ||--o{ SHOT_REQUIREMENTS : has
  CHECKLIST_TEMPLATES ||--o{ INSPECTIONS : "pinned by"
  INSPECTIONS ||--o{ INSPECTION_ANSWERS : has
  CHECKLIST_ITEMS ||--o{ INSPECTION_ANSWERS : answers
  INSPECTIONS ||--o{ INSPECTION_MEDIA : has
  MEDIA_OBJECTS ||--o| INSPECTION_MEDIA : "used as"
  INSPECTIONS ||--o{ DAMAGE_MARKS : has
  INSPECTIONS ||--o{ TYRE_READINGS : has
  INSPECTIONS ||--o{ OBD_CODES : has
  INSPECTIONS ||--o{ QC_REVIEWS : reviewed
  QC_REVIEWS ||--o{ QC_FINDINGS : has
  INSPECTIONS ||--o| INSPECTION_REPORTS : generates

  PURCHASE_ORDERS ||--o| INVENTORY_UNITS : creates
  VEHICLES ||--o{ INVENTORY_UNITS : "stocked as"
  INVENTORY_UNITS ||--o{ REFURB_JOBS : has
  REFURB_JOBS ||--o{ REFURB_TASKS : has

  VEHICLES ||--o{ LISTINGS : "offered in"
  INVENTORY_UNITS ||--o{ LISTINGS : "retail listed as"
  INSPECTION_REPORTS ||--o{ LISTINGS : "shown on"
  LISTINGS ||--o{ LISTING_PRICES : "priced by"
  LISTINGS ||--o{ LISTING_MEDIA : shows
  LISTINGS ||--o{ WISHLISTS : saved_in
  LISTINGS ||--o{ ENQUIRIES : receives
  LISTINGS ||--o{ TEST_DRIVES : booked_for
  LISTINGS ||--o{ RESERVATIONS : reserved_by
  RESERVATIONS ||--o| SALE_ORDERS : converts_to
  SALE_ORDERS ||--o{ SALE_ORDER_ITEMS : has
  RESERVATIONS ||--o{ PAYMENTS : paid_by
  SALE_ORDERS ||--o{ PAYMENTS : paid_by
  PAYMENTS ||--o{ REFUNDS : refunded_by
  SALE_ORDERS ||--o| DELIVERIES : delivered_by

  INSPECTIONS {
    uuid id PK
    uuid job_id FK
    uuid template_id FK
    uuid inspector_id FK
    text status
  }
  LISTINGS {
    uuid id PK
    uuid vehicle_id FK
    text channel
    uuid inspection_report_id FK
    text status
  }
  RESERVATIONS {
    uuid id PK
    uuid listing_id FK
    bigint price_snapshot_paise
    timestamptz hold_expires_at
    text status
  }
```

### 4.3 Finance and platform

```mermaid
erDiagram
  JOURNAL_ENTRIES ||--|{ JOURNAL_LINES : contains
  LEDGER_ACCOUNTS ||--o{ JOURNAL_LINES : "posted to"
  JOURNAL_ENTRIES ||--o| JOURNAL_ENTRIES : reverses
  VEHICLES ||--o{ JOURNAL_LINES : "tagged on"
  PARTIES ||--o{ JOURNAL_LINES : "tagged on"
  EXPENSES ||--o| JOURNAL_ENTRIES : "posted as"
  VENDORS ||--o{ EXPENSES : bills
  PAYMENTS ||--o| JOURNAL_ENTRIES : "posted as"
  REFUNDS ||--o| JOURNAL_ENTRIES : "posted as"
  PAYOUTS ||--o| JOURNAL_ENTRIES : "posted as"
  COMMISSION_RULES ||--o{ COMMISSION_POSTINGS : "calculated by"
  COMMISSION_POSTINGS ||--|| JOURNAL_ENTRIES : "posted as"
  FISCAL_PERIODS ||--o{ JOURNAL_ENTRIES : contains

  JOURNAL_ENTRIES {
    uuid id PK
    date fiscal_date
    text source_type
    uuid source_id
    uuid reverses_entry_id FK
    text idempotency_key UK
  }
  JOURNAL_LINES {
    uuid id PK
    uuid entry_id FK
    uuid account_id FK
    bigint debit_paise
    bigint credit_paise
    uuid vehicle_id FK
    uuid party_id FK
  }
```

## 5. Indexing strategy

1. **Every FK gets an index** (Postgres doesn't create them automatically).
2. **Work-queue indexes**: `(status, due/at, scope)` for every "list of things to do" screen
   (ops tasks, QC queue, jobs by inspector, auctions closing, reservations expiring).
3. **Partial unique indexes enforce business invariants** (listed per table above). These double as fast lookups for "the active X".
4. **Search** reads only `listing_search` (denormalized, one row per published listing) with
   composite indexes led by `city_id` (every customer query is city-scoped), plus GIN for text.
5. **Time-series tables** (`audit_log`, `status_transitions`, `notifications`, `outbox_events` archive)
   are indexed by `(entity, occurred_at)` and partitioned monthly once over ~10M rows.
6. Keyset (cursor) pagination indexes match the sort order (`published_at DESC, id DESC`).
7. Index review gate: CI runs `EXPLAIN` on the 10 critical queries against seeded data and fails on sequential scans of large tables.

## 6. Transaction boundaries

| Use case | Single transaction includes | Locking |
|---|---|---|
| Submit seller lead | resolve/create vehicle, create case (or attach submission), outbox `case.created` | unique indexes handle races; retry on conflict |
| Route decision | insert route decision, case → route_active, create draft artefact, audit, outbox | `SELECT case FOR UPDATE` + version |
| Accept purchase offer | offer → accepted, other offers withdrawn, create PO, route stays active, outbox | `FOR UPDATE` on offer + case; validity checked with `now()` |
| Place bid | validate auction live + time, mark own previous bid outbid, insert bid | `SELECT auction FOR UPDATE` |
| Close auction | auction → closed, rank, set awaiting_seller | job holds advisory lock per auction |
| Seller accepts bid | result row, auction → awarded, bids won/lost | `FOR UPDATE` auction; deadline check |
| Publish listing | acquire channel lock, listing → published, search row, outbox | unique lock index |
| Create reservation | reservation pending_payment (price snapshot), Razorpay order created **after** commit (outbox), hold expiry job | partial unique on listing |
| Payment captured (webhook) | dedupe webhook, payment → captured, reservation → confirmed, listing → reserved, journal entry, outbox | `FOR UPDATE` reservation |
| QC approve | inspection → approved, report row, odometer reading, outbox | `FOR UPDATE` inspection |
| Post journal entry | entry + lines; deferred balance check | — |

**Never** call external APIs (Razorpay, SMS) inside a DB transaction. Write an outbox event and
let the worker call the provider, then record the result in a new transaction.

## 7. Audit requirements

| Requirement | Mechanism |
|---|---|
| Who changed what and when | `audit_log` for commands, `status_transitions` for state, append-only domain tables |
| Cannot be edited by app | DB role `app_rw` has `INSERT, SELECT` only on audit/ledger/history tables; a trigger raises on UPDATE/DELETE as a second guard |
| Sensitive data access | `media_access_log` for restricted documents; audit entries for viewing seller PII in bulk exports |
| Retention | Audit 8 years (financial relevance); PII redaction on user deletion requests replaces names/phones in audit payloads with tokens where law permits (DPDP) while keeping the event |
| Tamper evidence (later) | Hash chain on `journal_entries` (each row stores hash of previous) and periodic anchoring |
