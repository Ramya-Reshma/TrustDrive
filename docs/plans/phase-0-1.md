# Plan: Phase 0 (foundations) and Phase 1 (Partners website)

Status: draft, waiting for approval. Part of the [roadmap](../ROADMAP.md).

## Goal
- **Phase 0:** the platform knows which application every session belongs to, enforces three conflict-of-interest rules, asks for a fresh authenticator code before money and role actions, accepts several website addresses, and records a vehicle category (passenger only).
- **Phase 1:** dealers get their own website, phone-first, with English and Tamil on every screen. Staff screens move to their own website unchanged. The customer website keeps only buyers and sellers.

No new business features, and no changes to auction, money or inspection rules. Every existing test must still pass.

---

## Phase 0: Foundations

### 0.1 Sessions tied to one application
- **Migration `0035_session_app.sql`:**
  - add `identity.sessions.app`, one of `trustdrive`, `partners`, `inspector` or `admin`
  - revoke existing sessions, so everyone signs in once more (development data only)
- **Sign-in:** `POST /auth/otp/verify` takes `app` (contracts: `otpVerifyBody`). Each website and the Inspector app sends its own value.
  - Who may sign in where:
    - `admin`: staff only
    - `inspector`: the inspector roles only
    - `partners`: anyone (a person without a dealer role sees "Apply")
    - `trustdrive`: anyone
  - Anyone else is refused with a clear message.
- **The guard** (`apps/api/src/identity/auth.guard.ts`) checks each route prefix against the session's app:

  | Routes | Allowed apps |
  |---|---|
  | `ops/*` | admin |
  | `dealer/*` | partners |
  | `inspector/*` | inspector and admin (the web inspector page stays on Admin until Phase 3) |
  | `auth/*`, `me`, `me/notifications`, `media/*`, `public/*`, `features`, `cars` | any app |
  | other `me/*` (seller and buyer) | trustdrive |

  The rules live in one table in `apps/api/src/identity/app-access.ts`, with a test that fails if a controller's prefix has no rule.
- **Cookies:**
  - One cookie per app (`td_s_trustdrive`, `td_s_partners`, `td_s_admin`), because localhost ports share cookies.
  - Each website's `api()` sends `X-TD-App`, and the guard reads that app's cookie.
  - Phone apps keep using bearer tokens.
- **Idle limit:** staff phone sessions end after 7 days idle.

### 0.2 Conflict-of-interest rules
1. **Staff cannot be dealers.**
   - `DealersService.apply` refuses a staff member.
   - `StaffService.assignRole` refuses to make a dealer member into staff.
2. **No inspecting your own vehicle.** `JobsService.assign` and auto-assignment skip an inspector who is the seller on the job's case.
3. **No bidding on your own vehicle.** `BiddingService.placeBid` and auto-bid refuse when a member of the bidding organisation is the seller. The refusal says only "You cannot bid on this car", without explaining why.

### 0.3 Fresh authenticator code for sensitive actions
- **New endpoint:** `POST /auth/mfa/step-up` (TOTP code). It stores `sessions.step_up_at` and lasts 5 minutes.
- **New decorator:** `@RequireStepUp()` on:
  - payout approve, send and bank-account change, and bank-account name acceptance (`finance.module.ts`)
  - journal reversal
  - deposit refund decision (`dealer.module.ts :id/decide`)
  - role grants (`staff.service assignRole`)
  - staff phone approval
- **Refusal:** the error code `STEP_UP_REQUIRED`. The Admin website asks for the code and retries.
- **Development:** skipped when `AUTH_MFA_DISABLED=true`, like MFA today. Production still refuses that setting.

### 0.4 Several website addresses
- **`WEB_ORIGINS`**, a comma-separated list, replaces `WEB_ORIGIN`. The old name is still read. CORS and the production check (https only) use the whole list.
- **New settings:** `TRUSTDRIVE_URL`, `PARTNERS_URL` and `ADMIN_URL`, used for links in messages and for redirects between the sites.
- `.env.example`, `tools/db/setup.mjs` and `deploy/` are updated to match.

### 0.5 Vehicle category groundwork (passenger only)
**Migration `0036_vehicle_categories.sql`:**
- `vehicle.categories` (code, labels in English and Tamil, usage unit, enabled), with one row: `passenger`, km.
- `category_code not null default 'passenger'` on vehicles, models, checklist templates, routing rule sets, commission rules and listings.
- `vehicle.attribute_definitions`, with passenger rows only: body type, seats, engine cc.
- `vehicles.specs jsonb not null default '{}'` and `specs_version`.
- `inspection.template_tyre_positions`, filled with fl, fr, rl, rr and spare for both existing templates. The fixed check on `tyre_readings.position` is replaced by a key to that table.
- `vehicle_odometer_readings.unit default 'km'`.

**Code:**
- **`packages/domain`:**
  - `REQUIRED_TYRES` now comes from the template.
  - `categoryPolicy(code)` returns today's `AUCTION_POLICY` and reservation amount for `passenger`.
  - `specSchema(definitions)` builds a zod check from the definitions.
- **API:** everything that read `AUCTION_POLICY` directly now asks `categoryPolicy` for the vehicle's category. The answer is the same, so behaviour does not change.

### 0.6 End-to-end test setup
- New `e2e/` workspace package with Playwright. It starts the API and the websites against the test database, signs in with the development OTP, and runs one smoke journey per site.
- New CI job `e2e`.
- The Phase 1 dealer journey is added there.

### Phase 0 tests (API integration)
- A session for one app is refused on another app's routes; the route-rule table covers every controller.
- Each conflict rule is refused, and the normal case still works.
- Step-up is missing, expired or valid on each protected action.
- Every existing vehicle and template reads as `passenger`; the tyre and policy values are unchanged.
- All existing tests pass.

---

## Phase 1: Partners website (and moving Admin out)

### 1.1 Structure
```
packages/web-kit   shared: ui.tsx, api.ts (sends X-TD-App), session.tsx, upload.ts, time.ts, features.ts,
                   OTP sign-in screen, notifications inbox, invoices, rto, auction-bits, auction-stream, i18n helper
apps/web           TrustDrive (port 3000): home, buy, cars, sell, account, reservations, offers, my-*, seller auction view
apps/partners-web  Partners (port 3001): / (today's /partners page), /login, /apply, /auctions, /auctions/[id], /won/[id],
                   /wallet, /alerts, /notifications, /invoices/[id], /account
apps/admin-web     Admin (port 3002): /ops/* and /inspector/* moved as they are, /login, /login/mfa, /account, /notifications
```
- Each site has its own `next.config.ts` (same security headers, `/v1` proxy), layout, shell and manifest.
- `apps/web` redirects:
  - `/dealer/*` and `/partners` → `PARTNERS_URL`
  - `/ops/*` and `/inspector/*` → `ADMIN_URL`
- The "For dealers" link and the home page card point to `PARTNERS_URL`.
- Root scripts: `dev:partners`, `dev:admin`; `typecheck`, `build` and the Docker web image cover all three.

### 1.2 Dealer screens: simple, phone first, English and Tamil
- **Language:**
  - All dealer text goes into one dictionary, `apps/partners-web/src/i18n/{en,ta}.ts`, grown from `partners/copy.ts`.
  - No text is written directly in a screen; a test fails if a Tamil key is missing.
  - The language is saved on the account (new column `identity.users.locale`, set by `PATCH /me`), and in the browser before sign-in.
- **Same look and feel as the landing page:**
  - Noto Sans Tamil.
  - 44px tap targets.
  - One main action per screen.
  - Amounts written out in full ("₹25,000"), and countdowns in plain words.
- **Screens** (same API calls as today, only rewritten for clarity):
  1. **Home:** after sign-in, what to do next. The text depends on the dealer's state: apply, papers being checked, pay deposit, ready to bid, or a won car needs action (with its deadline).
  2. **Apply:** today's form split into 3 short steps (shop details, papers, review). Each paper is shown with a photo example, and the form says why Submit is disabled.
  3. **Auctions:** live list, feed and watchlist.
  4. **Auction detail:** live bidding with big bid buttons and a clear "You are winning / outbid" state.
  5. **Won cars:** a timeline with the 24h, 24h and 48h deadlines, from the landing page design.
  6. **Wallet:** deposit, buying limit used and free, top-up, refund request, and a statement of deposits, top-ups, penalties and refunds. The statement is a new read-only endpoint, `GET /dealer/wallet/statement`, built from the ledger.
  7. **Alerts:** wanted-car alerts.
  8. **Account and notifications.**
- **Out of scope here:**
  - the trade marketplace screens (switched off)
  - SMS and WhatsApp in Tamil (needs approved provider templates; it waits for the provider work)

### 1.3 Admin site move
- Pages are copied as they are, with imports changed to `@trust-drive/web-kit`. No redesign; that is Phase 6.
- The step-up prompt from 0.3 is added to the protected buttons.

### Phase 1 tests
- **Playwright** (in `e2e/`):
  - A new dealer, in Tamil on a 390px phone, applies, staff approve on the Admin site, finance records the deposit, the dealer bids in a live auction and confirms the win.
  - The same journey in English.
  - A buyer reserves a car on TrustDrive.
  - The dealer's cookie does not open Admin.
- **Checks:**
  - no screen wider than 320px
  - 44px tap targets and AA contrast on every Partners screen
  - Tamil dictionary complete
- **All three sites:** `typecheck` and `build`.

---

## Order of work
1. Phase 0 is done in this order: 0.4, 0.1, 0.2, 0.3, 0.5, 0.6. Each step is a separate commit with its tests, on a new branch `phase-0-foundations`.
2. Phase 1: `web-kit` first, then `admin-web` (a straight move), then `partners-web`, then removing the moved pages from `apps/web`. The branch is `phase-1-partners`.
3. First, with your OK, the current `/partners` page and these docs are committed to `main` as the starting point.

## Risks
- **Moving files breaks imports.** Mitigation: move in small commits, running typecheck and build after each.
- **Sessions are revoked once:** everyone signs in again. This is acceptable before launch.
- **Tamil quality:** a Tamil speaker reviews the dictionary before the dealer launch.
- **Size:** Phase 1 touches about 60 pages. The dealer screen rewrite is the largest part, about 8 screens.
