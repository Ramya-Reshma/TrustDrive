# Trust Drive roadmap: four applications, one platform, many vehicle categories

## Context
The product works end to end on a developer computer, but one website holds buyers, sellers, dealers, inspectors and office staff, which makes it hard to use. This roadmap splits it into four mobile-first applications on one shared platform. It also prepares that platform for commercial vehicles (trucks, pickups, buses and later construction equipment) through vehicle categories, with no second backend and no copied apps.

**Priority: dealers first (Partners), then buyers and sellers (TrustDrive).** **Launch is passenger vehicles only.** The only commercial-vehicle work before launch is the small groundwork in section 6.4.

Status: approved 2026-12-13. Each phase gets its own detailed plan before any code changes.

## 1. Applications and boundaries

| Application | Users | Website | Android app | Designed for |
|---|---|---|---|---|
| **TrustDrive** | Buyers, individual sellers | yes (public, found on Google) | yes | Phone first |
| **Trust Drive Partners** | Dealers and their staff | yes | yes | Phone first, English and Tamil |
| **Trust Drive Inspector** | Field inspectors | no | yes (works offline) | Phone only |
| **TrustDrive Admin** | Office staff: ops, QC, pricing, finance, admin | yes | later, only if staff need it | Desktop first, works on a phone |

```
┌─────────────┐ ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
│ TrustDrive  │ │  Partners   │ │  Inspector  │ │    Admin    │
│ web + app   │ │ web + app   │ │    app      │ │    web      │
└──────┬──────┘ └──────┬──────┘ └──────┬──────┘ └──────┬──────┘
       └───────────────┴───────┬───────┴───────────────┘
                     ┌─────────▼─────────┐
                     │  One API  (/v1)   │  permissions checked on every call
                     │  + worker         │  outbox, deadlines, alerts, reconciliation
                     └─────────┬─────────┘
                     ┌─────────▼─────────┐
                     │ One PostgreSQL DB │  one vehicle record, one ledger, one audit log,
                     └───────────────────┘  category settings for every vehicle type
```

**Boundary rules**
- Each application has its own address or app, sign-in screen and navigation, and admits only its own roles.
- Applications share data only through the API. Events such as "car published" go through the existing outbox.
- One API and one database (a modular monolith, as today). The API routes are already grouped per audience: `public/*` and `me/*`, `dealer/*`, `inspector/*`, `ops/*`.
- **Vehicle categories are data, not separate systems.** A truck runs through the same modules as a car. Only its settings differ: specifications, inspection template, filters, fees and documents (section 6).

---

## 2. Identity, roles and role switching

**One phone number = one identity** (`identity.users`), with any number of authorised roles (`identity.role_assignments`, which can be scoped to global, city, hub or organisation). This is how it works today; no second identity system is added.

| Role group | How it is granted | Verification | Application |
|---|---|---|---|
| Buyer | Anyone who signs in | Phone OTP | TrustDrive |
| Seller | Anyone who signs in | Phone OTP; ownership papers checked before purchase; OTP to accept an offer or listing agreement | TrustDrive |
| Dealer (`dealer_member`, per organisation) | Application, then staff approval | GSTIN, PAN and cancelled cheque checked by staff who did not upload them; ₹25,000 deposit. Later: extra papers per category (section 6) | Partners |
| Inspector | Created by an admin | OTP plus a phone approved by staff. Later: certified per category | Inspector |
| Office staff | Created by an admin; admin, finance and super admin granted only by a super admin | OTP plus an authenticator code (TOTP) for admin, finance, pricing and super admin | Admin |

**Role switching**
- **Between applications:** none. The application a person opens decides the role.
  - Partners without a dealer role leads to "Apply to become a partner".
  - Inspector or Admin without a staff role admits nobody.
- **Inside TrustDrive:** Buy and Sell are modes of one account, each with its own tabs and dashboard (section 3).
- **Inside Partners:** a person in more than one dealer organisation picks the organisation before acting.

**New rules (to build)**
- **Sessions tied to one application.** The API refuses a session from a different application, for example a Partners session calling `ops/*`.
- **Conflicts of interest:**
  - A staff phone number cannot also be a dealer member.
  - An inspector cannot inspect their own vehicle.
  - A dealer cannot bid on a vehicle they sold.

---

## 3. TrustDrive: separate Buy and Sell journeys

```
TrustDrive app / website
├── Buy mode   tabs: Home · Search · Saved · Bookings · Account
│              dashboard: reservations, test drives, wishlist, saved searches, invoices
└── Sell mode  tabs: My vehicles · Sell · Offers · Account
               dashboard: status of each vehicle, inspection booking, offers, listing, payout, RC transfer
```
- The first screen asks **"Buy / Sell"** and remembers the answer. Switching is one tap.
- Both selling forms stay:
  - **Sell to Trust Drive:** get an offer.
  - **List with TrustDrive:** 20 photos, then a verified listing at an agreed price.
- Later, Search starts with a category choice (Cars, Trucks and pickups, Buses, Equipment) shown only for enabled categories. At launch only Cars is enabled, so buyers see no category choice.

## 4. Trust Drive Partners: English and Tamil everywhere
- One shared set of English and Tamil text (built from today's `partners/copy.ts`) for the whole Partners website and app.
- The chosen language is saved on the account, so the website and the app match.
- Dealer SMS and WhatsApp messages go out in the dealer's language.
- Category names, specification labels and inspection items carry English and Tamil labels in their settings, so new categories arrive already translated.
- A Tamil speaker reviews the text before launch.

---

## 5. Central vehicle record and lifecycle

**Single source of truth:** `vehicle.vehicles`.
- Permanent TrustDrive ID (`TD-000001`), and a de-duplicated registration or chassis number.
- One sales channel at a time (`vehicle_channel_locks`).
- Full history in `platform.status_transitions` and on the Vehicle history page.
- Every vehicle will also carry a **category** (section 6).

```
 Seller submits (TrustDrive)            offer request  │  verified listing (photos per category)
          ▼
 Lead: new ─► qualifying ─► inspection booked (inspector certified for the category) ───┐
          ▼                                                                             │
 Inspection with the category's template (Inspector app) ─► QC (Admin) ─► report v1     │ rejected
          ▼                                                                             ▼
 Valuation with the category's rules + route decision (Admin)                         closed
   ├── Route 1  Trust Drive buys ─► offer ─► seller accepts (OTP) ─► papers ─► payout ─► STOCK
   │                                                    STOCK ─► refurbish ─► certify ─► listing
   ├── Route 2  Dealer auction (dealers registered for the category)
   │            live/sealed ─► reserve met or negotiated ─► win ─► confirm ─► PDI ─► pay ─► delivery
   │            no sale ─► re-auction (max 3) or back to the decision
   ├── Route 3  Owner listing ─► agreement (OTP) ─► published ─► owner sells ─► success fee
   └── Route 5  Verified listing ─► admin final approval ─► published at agreed price
          ▼
 Listing approval ─► published (search filters for the category) ─► enquiry
          ─► test drive (later, other visit types per category) ─► reservation ─► payment ─► sale order
          ─► delivery ─► SOLD
          ▼
 Ownership change ─► transfer tracked until new papers; the paper set depends on the category
```
- The stages are the same for every category. Each category's settings decide the details.
- Route 4 (trade marketplace) stays off.

**Open question: "dealer inventory".** Today a dealer's vehicle leaves the platform once they buy it. If dealers should also list their own vehicles for buyers, that is a new route. I recommend deciding it after launch.

---

## 6. Vehicle categories

### 6.1 Principle
> **Scope:** only the passenger category is built. Commercial vehicles are not planned for building; this design only keeps adding them later easy. The "later" column describes what a future project would add, not planned work.

There is one core vehicle record, and each category adds its own specifications. The core holds what every vehicle has:
- ID and category
- make, model and variant
- year
- registration and/or chassis or serial number
- usage reading
- owners, location and photos

Everything that differs between categories lives in **category settings**, which Admin edits and which are versioned like inspection templates are today. No category gets its own tables, modules or apps.

```
vehicle.categories                passenger · goods · passenger_commercial · equipment
  ├── enabled (passenger only at launch), labels (en, ta), usage unit (km or engine hours)
  ├── identity rule               registration required? chassis/serial format
  ├── body types                  hatchback, SUV… │ pickup, tipper, trailer… │ bus, minibus │ excavator, loader…
  ├── specification definitions   versioned list of attributes (below)
  ├── document requirements       RC, insurance… │ + permit, fitness certificate, road tax │ invoice, serial plate
  ├── inspection template(s)      checklist, photo shots, tyre/axle layout, damage diagram, scoring weights
  ├── valuation + routing rules   cost tables, margins, eligible routes
  ├── commercial rules            auction format, increments, deposit multiplier, buyer's premium, reservation amount
  └── search configuration        which specifications are filters, sort options, card fields
```

### 6.2 Specification model
- **`vehicle.attribute_definitions`** describes each attribute:
  - category, code, labels in English and Tamil
  - type: number, choice, yes/no or text
  - unit, minimum and maximum, choice options, required or optional
  - flags: searchable, filter, shown on card, shown on report
  - the version of the category settings it belongs to
- **`vehicle.vehicles.specs`** (JSONB) stores a vehicle's values, together with the settings version they were checked against.
- **Validation** lives in `packages/domain`. It builds a check from the definitions, and the API, all four apps and the Admin editor use that same check, so a value refused in one place is refused everywhere.
- **Kept as columns:** fields that all categories share and that search uses heavily: make, model, variant, year, fuel, transmission, colour. Today's passenger data does not move.

| Category | Example specifications (stored in `specs`) |
|---|---|
| Passenger (launch) | body type, seats, engine cc, airbags, sunroof |
| Goods | gross vehicle weight, payload, axle configuration, body type (open, closed, tipper), permit type, fitness certificate expiry |
| Buses | seating capacity, AC, body builder, permit type (stage or contract carriage), fitness certificate expiry |
| Equipment | engine hours, machine type, operating weight, bucket capacity, serial number |

### 6.3 What each part of the system does with categories

| Area | How it handles categories |
|---|---|
| **Inspection** | Each template belongs to a category: checklist sections and weights, photo shots, damage diagram and tyre or axle layout (for example 4 tyres plus a spare, a 10-tyre truck or tracks). The Inspector app already downloads the template with each job, so it shows whatever the job's template defines. Scoring and integrity checks read the template instead of fixed car rules. Reports are drawn from the template's sections |
| **Inspectors** | Inspectors are certified per category; booking and auto-assignment offer only certified inspectors |
| **Valuation and routing** | Rules are kept per category |
| **Search** | Filters, sorting and card fields come from the category's search configuration. Category pages use their own addresses (for example `/buy/trucks`) |
| **Dealers** | A dealer chooses the categories they trade and may need extra papers for a category. Auction invitations, the feed and wanted-vehicle alerts use those categories. One deposit; the buying limit can differ per category |
| **Auctions** | Format, duration, bid steps, buyer's premium and penalties come from the category's rules (today they are one fixed policy) |
| **Inventory, enquiries, bookings** | Same tables. The kind of visit depends on the category, such as a test drive, or later a site demonstration for equipment |
| **Money** | Same ledger and the same invoices, payouts and refunds. Every entry already links to a vehicle, so reports can be split by category. Tax rates per category wait for the accountant |
| **Transfer of papers** | The document checklist comes from the category; goods vehicles and buses add permit and fitness papers. Equipment may follow another process, to confirm with legal |
| **Admin** | Screens for categories, specification definitions, templates (draft, published, retired, as today), document lists and commercial rules. Publishing a new version never changes vehicles or inspections already made under an older one |

### 6.4 What changes before launch (passenger only)
Only small changes that are expensive to retrofit once real data exists. None of them shows anything new to users.
1. Add a `vehicle.categories` table with one enabled row, `passenger`, and a `category_code` on vehicles, models, inspection templates, valuation, routing and commission rules, and listings (search). Existing rows default to `passenger`.
2. Add the empty `specs` column and attribute definitions for passenger only. Today's columns stay.
3. Tyre positions and the "tyre readings required" flag come from the template instead of the fixed list (`REQUIRED_TYRES` and the `fl/fr/rl/rr/spare` database check). Passenger keeps the same values.
4. Usage readings record a unit (km), so engine hours can be added later without a migration of old data.
5. Auction and reservation amounts are looked up by category. Passenger keeps today's values from `AUCTION_POLICY`.
6. Search filters and spec forms in the new websites and apps are built from the category configuration, so they need no redesign later.

### 6.5 Built today, launch, and later

| | Today | Launch (passenger) | Later, if commercial vehicles are added |
|---|---|---|---|
| Category model | Cars assumed throughout | Categories table, `passenger` only | Enable goods, then buses, then equipment |
| Specifications | Fixed columns | Fixed columns plus passenger definitions | Definitions for each new category |
| Inspection | 2 car templates, fixed 4 tyres | Templates linked to a category, tyre layout from the template | New templates, axle layouts, damage diagrams, inspector certification |
| Search | Fuel, transmission, price, km | Filters from configuration | Category tabs and category filters |
| Dealers | All cars | Category field on dealers (passenger) | Dealers pick categories, extra papers |
| Auctions and fees | One fixed policy | Rules looked up by category | Separate rules per category |
| Papers and transfer | Car RC transfer | Unchanged | Permit and fitness papers; equipment process |
| Admin configuration | Templates seeded in the database code | Template editor (passenger) | Category, specification and rules editors |

---

## 7. Money

**Principles (built today)**
- Double-entry ledger; the database refuses unbalanced entries, edits and deletes. Corrections are reversals only.
- Append-only audit log.
- Maker-checker: whoever creates an expense, payout or bank detail cannot approve it.

| Money flow | How it works | Status |
|---|---|---|
| **Dealer deposit (wallet)** | ₹25,000 refundable, held by Trust Drive; buying limit = deposit × 40; top-up through the gateway; refunds approved by finance and refused while bids or unpaid wins are open | Built |
| **Penalties** | A missed deadline costs ₹10,000 from the deposit and a strike; 3 strikes suspend the dealer | Built |
| **Auction payment** | For a seller's car the dealer pays the seller directly (decision D3), and Trust Drive invoices the buyer's premium. For Trust Drive's own stock the dealer pays Trust Drive | Built |
| **Buyer reservation** | ₹10,000 through Razorpay with signed webhooks; the balance is a bank transfer with a unique UTR | Built (sandbox) |
| **Refunds** | Automatic for late or cancelled payments; deposit refunds go through payouts | Built |
| **Payouts** | RazorpayX: encrypted bank details, ₹1 penny drop with a name match, a 24-hour wait after an account change, one idempotency key per attempt | Built (simulated) |
| **Invoices** | Raised with each amount owed; overdue invoices block bidding and buying | Built; GST lines wait for the accountant (D2) |
| **Reconciliation** | Jobs every minute, `db:verify`, journal export | Built |

**To add**
- Dealer wallet statement and seller money statement.
- Daily reconciliation report of gateway settlements against the ledger.
- Fresh authenticator check before payouts, refunds and journal adjustments.
- Reports split by category (from launch, using the vehicle link).
- Amounts and tax rules per category (with the commercial-vehicle phases).

---

## 8. Security

| Area | Built today | To add |
|---|---|---|
| **Authentication** | OTP stored hashed, attempt limits, resend cooldown, per-IP cap, India numbers only | MSG91 with DLT templates; OTP spend alerts |
| **Sessions** | Hashed random tokens; httpOnly cookie on web, secure storage on phones; staff web sessions last 12 h with a 30-minute idle limit; log out everywhere; deactivated staff are signed out at once | Sessions tied to one application; separate cookies per website; staff phone sessions end after 7 days idle |
| **Roles and permissions** | 13 roles and 50 permissions with city, hub or organisation scope, checked by the API, with access-matrix tests | Permission matrix tests per application. If more categories are added, permissions may be limited to categories, such as QC for trucks only |
| **Sensitive admin actions** | TOTP for privileged roles, privileged roles granted only by a super admin, no raising your own role, approved staff phones | Fresh TOTP for payouts, refunds, journal adjustments, role grants, bank changes, and publishing category settings or templates |
| **Financial approval** | Four eyes on large offers, papers, expenses, payouts and bank details | Refuse `SINGLE_OPERATOR_MODE` in production once a second staff member exists |
| **Audit** | Append-only audit log and status history; logged access to private photos | Audit viewer in Admin; every change to category settings is audited and versioned |
| **Platform** | CSP, rate limits, unsafe production settings refused, private storage with signed links | Apps: certificate pinning, Play Integrity, no secrets inside the app |

---

## 9. Reuse and refactoring

| Keep as it is | Refactor (extend, do not rewrite) | New |
|---|---|---|
| API modules, ledger, payouts, invoices, auctions, inspection sync, QC, verified listings, RTO, notifications, reports, 97 API tests and 72 domain tests | **Websites:** split `apps/web` into three and move shared parts to `packages/web-kit` | Partners and TrustDrive Android apps, shared mobile kit |
| `packages/domain`, `packages/contracts` | **Inspector app:** move to `mobile/inspector`, add the missing parts, draw the tyre layout from the template | Admin audit viewer and reconciliation report; wallet and money statements |
| Versioned inspection templates (draft, published, retired); the Inspector app downloads the template with each job | **Category groundwork (section 6.4):** a category on vehicles, templates, rules and listings; template-driven tyres; usage unit; policy looked up by category | Categories table, attribute definitions, `specs`, spec validation in `domain` |
| Commission rules (versioned, slab, percent or flat) | **Admin:** desktop layout, action queue, global search, tables; passenger template editor | Category and specification editors (only if commercial vehicles are added) |
| `/partners` page and Tamil text | **API:** several website addresses, sessions per application, push tokens, step-up checks, real SMS and WhatsApp senders | |

---

## 10. Phased implementation

Priority: **dealers first, then TrustDrive buyers and sellers**. Admin and Inspector get what those two need along the way. Each phase gets its own detailed plan, approved before any code is written.

| Phase | Work | Done when |
|---|---|---|
| **0. Foundations** | Sessions per application, conflict rules, step-up checks, several website addresses. **Category groundwork (6.4).** End-to-end test setup | The wrong application's session is refused; every existing vehicle is `passenger` and all existing tests pass unchanged |
| **1. Partners website** | Dealer screens move to their own site with the `/partners` landing page. English and Tamil on every screen. Simple, phone-first screens for apply, papers, deposit, live bidding, won cars, wallet statement and alerts. Admin screens move to their own site as they are (no redesign yet) | A test dealer with no help applies, pays the deposit, bids and completes a win in Tamil on a phone; existing tests pass |
| **2. Partners app** | Shared mobile kit (sign-in, server connection, colours, English/Tamil, uploads, push alerts), then the Partners Android app with the same screens and push alerts for auctions | A test dealer joins, bids and completes a win on the app; an outbid alert arrives within seconds |
| **3. Inspector app on real phones** | Needed so dealers always get inspected cars with reports: real-device tests, the missing parts, template-driven tyres; remove the web page | A partly offline inspection arrives complete; field pilot with 2 inspectors |
| **Dealer launch** | One city: dealers on the Partners website and app, cars from Trust Drive stock and seller leads, real SMS, live Razorpay, production hosting | Launch checklist (section 11) all green for the dealer flows |
| **4. TrustDrive website** | Buy and Sell modes with their own tabs and dashboards, both selling forms explained, filters from configuration | A buyer reserves and a seller submits on a phone browser; end-to-end tests pass |
| **5. TrustDrive app** | Buy and Sell modes on Android, reservation and payment, both selling forms, seller money statement | A buyer reserves and a seller submits on the app |
| **6. Admin console** | Desktop layout, action queue, global search, tables, audit viewer, reconciliation report, passenger template editor. Small fixes the dealer and customer phases need are done in those phases | A car goes from new lead to sold without hunting between screens |
| **Later (not planned)** | Admin Android app (only if needed), iOS, dealer inventory (if chosen), commercial vehicles | |

**Commercial vehicles are not in this roadmap.** Nothing is built for trucks, buses or equipment. Every phase is built so that adding a category later is a configuration and content task, not a redesign: categories, specifications, templates, filters and rules are data (section 6), and the passenger category is the only one that exists. Building any other category would need its own roadmap, with legal checks on permits and transfers, valuation data, inspector training, dealers and GST rules.

**Alongside, start now (business owners):**
- MSG91 and DLT approval, a WhatsApp provider, live Razorpay and RazorpayX accounts
- Hosting in Mumbai, a domain, a Google Play developer account
- Logo, help phone number, a Tamil reviewer, accountant (D2), legal review (D3)

---

## 11. Testing and production readiness

| Kind | Today | To add |
|---|---|---|
| **API** | 97 integration tests on real PostgreSQL, bid load with 50 dealers, races, idempotency, webhooks | Tests for sessions per application, conflict rules, step-up and category rules (a passenger-only template refuses a truck job; spec validation) |
| **Cross-application** | API-level journeys | Playwright across the three websites: seller → inspection (simulator) → QC → auction → dealer wins → buyer reserves → sale. Written per category, so a new category reuses it |
| **Mobile devices** | Inspector app compiles and bundles in CI | Maestro scripts on an emulator in CI; 3 real Android phones (low-cost, mid-range, recent); offline, app killed mid-upload, slow network |
| **Configuration safety** | Template versions | Publishing category settings runs a check: every required field has a validator and a label in both languages, the template scores to 100, and the search filters exist |
| **Security** | Permission tests, dependency audit, production config refusal | OWASP ZAP on the three websites, OWASP MASVS review for the apps, a penetration test before launch |
| **Payments** | Simulated gateway and payouts | Razorpay and RazorpayX test mode: success, failure, lost webhook, refund, returned payout |
| **Backup and recovery** | Backup, restore and verify drill in CI | Point-in-time recovery drill on staging |
| **Deployment** | Docker images and compose file in CI | Staging environment, smoke test after each deployment, tested alerts, signed Android builds |

---


---

Details: [applications and boundaries](architecture/11-applications-and-boundaries.md), [vehicle categories](architecture/12-vehicle-categories.md).
