# 06: Permissions & Security Architecture

All content is **[Proposed]**. Principle: **the API and the database enforce everything; the UI only hides.**

## 1. Authorization model

**Roles + scope + resource policies.**
1. **Permissions** are fine-grained strings: `module.resource.action` (e.g. `auction.bid.place`,
   `finance.expense.approve`, `vehicle.document.view_restricted`).
2. **Roles** bundle permissions. Users receive **role assignments with a scope**:
   `global`, `city:{id}`, `hub:{id}` or `organisation:{id}` (dealer firm).
3. **Resource policies** add ownership/assignment rules that roles can't express:
   "seller can view *their own* case", "inspector can write *assigned* inspection while leased",
   "dealer member can bid *for their organisation* in auctions they're invited to".
4. Evaluation order in every request: **authenticate → permission (with scope) → resource policy → state-machine guard**.
   All four live in the API (NestJS guard + service-level policy functions); controllers can't skip them
   because service methods take an `Actor` argument and call `authorize(actor, action, resource)`.

### Roles

| Role | Who | Typical scope |
|---|---|---|
| `customer` | Any registered buyer | own records |
| `seller` | Anyone with an acquisition case or owner listing (granted automatically on first submission) | own records |
| `dealer_member` (`owner`/`buyer`/`viewer` within org) | Staff of a verified dealer organisation | organisation |
| `inspector` / `senior_inspector` | Field staff | hub; assigned jobs |
| `qc_reviewer` / `qc_lead` | Quality control | hub / global |
| `ops` | Lead handling, scheduling, documents, listings, bookings | city / hub |
| `pricing_manager` | Valuation overrides, listing prices, offer approvals above threshold | city / global |
| `admin` | Business admin: route decisions, configuration, user management (non-finance) | global |
| `finance` | Expenses, payments, payouts, refunds, period close | global |
| `super_admin` | Role management, emergency actions; **cannot** post or edit ledger entries directly | global, max 2 people, hardware-key MFA |

Segregation of duties: the person who **creates** an expense/payout cannot **approve** it; the inspector cannot QC their own inspection; route overrides need `admin`; refunds above a threshold need two finance approvals.

## 2. Role-permission matrix

Legend: **—** none · **O** own records only · **A** assigned/scoped records · **R** read · **W** create/update · **D** decide/approve · **F** full (incl. configuration)

| Module / capability | Customer | Seller | Dealer | Inspector | QC | Ops | Admin | Finance | Super admin |
|---|---|---|---|---|---|---|---|---|---|
| Public listings, search | R | R | R | R | R | R | R | R | R |
| Trade listings (dealer marketplace) | — | — | R, W(buy) | — | — | R, W | F | R | R |
| Wishlist, enquiries | O | O | — | — | — | A (enquiries) | R | — | R |
| Test drives | O | — | — | — | — | A, W | F | — | R |
| Reservations / sale orders | O | — | O (trade purchases) | — | — | A, W | F | R, D (refunds) | R |
| Acquisition case (submit, view) | — | O | — | A (job context) | A (job context) | A, W | F | R | R |
| Valuation | — | O (offered range only) | — | — | — | R | R, D (override*) | R | R |
| Route decision | — | — | — | — | — | R (recommend) | **D** | R | R |
| Purchase offers | — | O (respond) | — | — | — | W (draft) | D (send/approve) | R | R |
| Auctions (manage) | — | O (decide on top bid) | — | — | — | W | F | R | R |
| Bids | — | — | O (org; own bids only) | — | — | R (after close) | R | R | R |
| Inspection jobs / scheduling | — | O (slot) | — | A | R | W | F | — | R |
| Inspection data capture | — | — | — | A (while leased) | R | R | R | — | R |
| QC review / approve | — | — | — | — | A, D | R | F | — | R |
| Inspection reports | R (public) | O (full) | R (internal, invited auctions) | A | R | R | R | — | R |
| Vehicle documents (restricted) | — | O | — (summary only) | A (capture) | A | A, D (verify) | R | R | R (logged) |
| Inventory / refurb | — | — | — | — | — | A, W | F | R | R |
| Listing management & price | — | O (owner listing price) | — | — | — | A, W | F | R | R |
| Dealer onboarding / KYC | — | — | O (apply) | — | — | W | D | R (deposits) | F |
| Staff & roles | — | — | O (org members, owner role) | — | — | — | W (non-finance roles) | — | **F** |
| Expenses | — | — | — | W (own field expenses) | — | W | R | **D** | R |
| Payments / refunds / payouts | O (own payments) | O (own payouts) | O | — | — | R | R | **D** | R |
| Ledger / journal | — | — | — | — | — | — | R (reports) | W (manual entries, reversals), D (period close) | R |
| System settings / rules / templates | — | — | — | — | template edit (qc_lead) | — | F | commission rules (W, needs admin D) | F |
| Audit log | — | — | — | — | — | — | R | R (finance scope) | R |

\* Valuation override above threshold requires `pricing_manager`.

## 3. Data access restrictions (resource policies)

| Rule | Enforcement |
|---|---|
| Customers/sellers only see their own cases, bookings, payments | Queries always filtered by `party_id = actor.party_id` inside the repository method used by customer endpoints (no generic "get by id" on customer routes) |
| Dealers only see their own organisation's bids; never other dealers' amounts/identities | Separate dealer endpoints; bid listing filtered by org; auction detail shows only `my_bid`, `rank_status` |
| Sellers never see dealer identity before award | Response serializers per audience (`SellerAuctionView`) |
| Inspectors only see assigned jobs and the data needed for them (address, seller first name, masked phone via call bridge later) | `inspection_jobs.assignee_id = actor.user_id` + hub scope |
| Ops scoped to their city/hub | Scope from `role_assignments` applied in list queries |
| Public report payload excludes PII and full VIN | Separate `public_payload` generated at report time |
| Bulk exports | Permission `reporting.export`, audited, PII-masked by default |

## 4. Database-level protection

Defence in depth, so a bug in one service can't bypass everything:
1. **Separate DB roles**
   - `migrator`: DDL, used only by CI.
   - `app_rw`: the API/worker. DML on business tables; **INSERT/SELECT only** on append-only tables (`journal_*`, `audit_log`, `status_transitions`, `bids`, `listing_prices`, `valuations`, `route_decisions`, `webhook_events`).
   - `reporting_ro`: read-only on the `reporting` schema views (masked PII).
   - Humans: no standing production write access; break-glass role with time-limited credentials, audited.
2. **Triggers** that raise on UPDATE/DELETE of ledger and audit rows, as a second guard behind grants.
3. **Constraints** encode invariants (partial unique, exclusion, CHECKs, deferred balance check).
4. **RLS:** not used as the primary mechanism because the API connects with one role and Prisma doesn't
   carry per-user context. *Optional later:* RLS on `reporting` views for external BI users.
5. **Encryption:** at rest (provider), TLS in transit. Application-level encryption (AES-GCM, key in KMS/secret manager) for the few highly sensitive fields we must store: full bank account numbers are **not stored**; we keep provider fund-account ids and last-4 only. Aadhaar is never stored in full (masked/reference only).
6. Backups encrypted, in a separate account, restore drills quarterly.

## 5. OTP authentication

| Control | Value |
|---|---|
| Code | 6 digits, CSPRNG, stored as hash (HMAC with server secret), 5-minute expiry, single use |
| Attempts | Max 5 verify attempts per challenge, then the challenge dies |
| Resend | 30s cooldown, max 5 sends per phone per hour, 10 per day |
| Per-IP / device limits | Max 20 OTP requests per IP per hour; Cloudflare bot/rate rules in front |
| SMS pumping fraud | Allow only Indian numbers (+91) at launch; block known premium ranges; alert on spend spike |
| DLT | Registered sender ID + OTP template with MSG91 (legal requirement for Indian SMS) |
| Enumeration | Same response whether or not the phone exists |
| Step-up | Sensitive actions (accept offer, accept bid, cancel reservation, payout bank change) need a fresh OTP (`purpose = confirm_action`) bound to the action payload hash |
| Staff | OTP + **TOTP** (authenticator app) for `admin`, `finance`, `super_admin`, `pricing_manager`; hardware key for `super_admin` |

## 6. Session management

- Web: httpOnly, Secure, SameSite=Lax session cookie (opaque token, hashed in DB); CSRF protection
  on state-changing requests (double-submit token / SameSite + Origin check).
- Expo: token in `expo-secure-store` (Keystore/Keychain); refresh token rotation with reuse detection
  (reuse revokes the family).
- Lifetimes: customers 30 days sliding; dealers 7 days; back-office staff 12 hours + idle timeout 30 min;
  inspectors 30 days bound to approved device.
- Role change, suspension or device revoke invalidates sessions immediately (checked per request against
  a `sessions` row, with a short in-memory cache ≤ 60s).
- "Log out all devices" for every user.

## 7. Rate limiting

| Layer | Rule |
|---|---|
| Cloudflare | WAF managed rules, bot fight, per-IP limits on `/auth/*`, `/v1/*` burst caps |
| API (Postgres-backed token bucket day 1; Redis later) | Per user + per IP: auth 10/min, search 120/min, bids 30/min per dealer, uploads 300/hour per inspector, webhook endpoints exempt but signature-verified |
| Business limits | Seller submissions 5/day per phone; enquiries 20/day per user; reservations 2 active per customer |

## 8. Secure media access

- Two buckets (see [01 §4.6](01-system-and-stack.md#46-storage-architecture)). Restricted documents are **never** public; listing images are published to the public bucket only after QC approval and plate blurring.
- Upload: presigned PUT limited by content-type, max bytes, exact key, 10-minute expiry. Server
  verifies size, magic bytes and sha256 on `complete`. Documents (PDF) are scanned (ClamAV in worker) before becoming viewable.
- Download of restricted media: API checks permission + policy, writes `media_access_log`, returns a
  presigned GET valid for ≤ 5 minutes. No permanent links in emails/WhatsApp; links point to the app, which authorizes.
- EXIF GPS is stripped from public variants.

## 9. API security baseline

- Input validation with Zod on every endpoint (reject unknown fields); output serializers per audience.
- Authorization tests: every endpoint has a test proving an unauthorized role gets 403 and a different-owner user gets 404.
- OWASP ASVS L2 checklist as the release gate; dependency scanning (Dependabot/Renovate + `npm audit` in CI); secret scanning.
- Webhooks: verify HMAC signatures (Razorpay `X-Razorpay-Signature`), allow-list provider IPs where published, store raw body, dedupe by event id.
- Security headers: CSP, HSTS, frame-ancestors none for back-office.
- Admin back-office: optional IP allow-list / Cloudflare Access for staff routes.

## 10. Privacy & compliance (India)

- **DPDP Act 2023**: consent capture with purpose and version, privacy notice, data-principal requests (access/correction/erasure) workflow, breach-response runbook, data retention schedule (e.g. leads not converted: 12 months; KYC/financial: as required by tax law).
- **Data minimisation**: inspectors see masked seller phone; dealers never see seller contact details before award; exports masked.
- **Data location**: database and storage in India region (`ap-south-1`/Mumbai) by default (D5).
- **Audit trails**: see [05 §7](05-data-model.md#7-audit-requirements).
