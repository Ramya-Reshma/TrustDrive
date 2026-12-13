# 11: Applications, identity, lifecycle, money and security

Status: approved 2026-12-13. Roadmap only; each phase gets its own plan before code changes.

Part of the [roadmap](../ROADMAP.md).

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

