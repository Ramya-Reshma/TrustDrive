# Trust Drive

A mobile-first used-car marketplace and vehicle acquisition platform for India: sellers submit cars,
Trust Drive inspects them, and each car is routed to the right channel (direct purchase, dealer auction,
owner listing or trade marketplace).

> **Status: Phase 0 (foundations), Phase 1 (seller intake) and Phase 2 (inspection & QC) implemented.**
> Inspection, valuation/routing, marketplace, payments and the ledger follow the roadmap in
> [docs/architecture/10-roadmap-risks-decisions.md](docs/architecture/10-roadmap-risks-decisions.md).

## What works today

| Area | Implemented |
|---|---|
| **Auth** | Phone OTP (hashed codes, attempt limits, resend cooldown, per-IP caps), opaque hashed sessions (httpOnly cookie on web, bearer on mobile), idle timeouts for back-office, logout / logout-all, **TOTP MFA** required for admin/finance/pricing/super-admin roles |
| **Authorization** | Roles + scopes (global / city / hub / organisation) enforced in the API; privileged-role grants need super-admin; no self-escalation; staff deactivation revokes sessions instantly |
| **Platform** | Transactional outbox + worker, append-only audit log and status history (DB grants + triggers), state-machine engine with optimistic locking, `Idempotency-Key` support, keyset pagination, standard error envelope with request ids |
| **Media** | Direct-to-storage uploads (presigned PUT), size + SHA-256 verification, idempotent upload slots, private/restricted access with signed download URLs and access logging; local dev storage or S3/Cloudflare R2 |
| **Seller intake (Phase 1)** | Sell-your-car flow, vehicle de-duplication by registration (race-safe), one open case per vehicle (DB-enforced), linking repeat submissions + ownership-conflict flag, ops task queue, WhatsApp notification via outbox |
| **Back office** | Seller-lead list/filters, lead detail with history, assign / qualify / reject / close / mark-duplicate, task list; staff, role and device approval APIs |
| **Inspection & QC (Phase 2)** | Versioned checklist templates (26 items, 23 photo shots), evaluation job scheduling and assignment, offline sync API (per-device mutation ids, job device lease, last-write-wins, quarantine of late data), photo uploads that can finish after submission, completeness rules, QC queue with review lease, four-eyes rule, targeted reshoots, QC adjustments, rejection → reinspection job, immutable versioned reports with scores and red flags, case → *evaluated* |
| **Web** | Next.js mobile-first site in the Trust Drive brand (green / black / white): home, login + MFA, sell, account; back office: leads, inspection scheduling, jobs board, QC queue and review |
| **Inspector app** | Expo: OTP login, device approval, jobs list, guided in-app camera, checklist, tyres, offline SQLite store with mutation + photo upload queue (see `apps/inspector/README.md`; type-checked and bundled, **not yet run on a device**) |
| **Tests** | 45 API integration tests against real PostgreSQL + 20 domain unit tests (concurrency, idempotency, permissions, append-only enforcement, MFA replay, uploads, offline sync, QC loop) |

### Brand

Colours come from the Trust Drive logo (green `#1f9d3a`, black `#111111`, white). Put the official logo
file at `apps/web/public/brand/trust-drive-logo.png`; until it exists the site shows a matching text wordmark.

## Repository layout

```
apps/api          NestJS modular monolith (REST /v1) + worker; SQL migrations in src/db/migrations
apps/web          Next.js customer site + back office (proxies /v1 to the API)
apps/inspector    Expo (React Native) inspector app, installed separately
packages/domain   State machines, money, normalisation, roles & permissions (shared)
packages/contracts Zod request schemas + response types (shared)
tools/db          Local PostgreSQL 16 via embedded-postgres
docs/             Architecture (start at docs/architecture/README.md) and ADRs
```

## Running locally

Requirements: **Node.js ≥ 22.12** and **pnpm 11** (`npm i -g pnpm`). No Docker needed.

```bash
pnpm install
pnpm db:setup            # creates .env with random local secrets + a PostgreSQL 16 cluster in ~/.trust-drive/pg16
pnpm db:start            # keep this terminal open (Ctrl+C stops the database)
```

In a second terminal:

```bash
pnpm run build:packages
pnpm db:migrate
pnpm db:seed-staff -- --phone 9000000001 --name "Ops Admin" --role admin   # first back-office user
pnpm dev:api             # http://localhost:4000
pnpm dev:worker          # outbox + notifications
pnpm dev:web             # http://localhost:3000
```

In development the OTP is shown on the login screen (`OTP_DEV_ECHO=true`) and SMS/WhatsApp messages
are printed to the API/worker console. Admins are asked to set up an authenticator app on first sign-in.

**Try the inspection flow without a phone:** create an inspector
(`pnpm db:seed-staff -- --phone 9000000003 --name "Demo Inspector" --role inspector`), schedule an inspection
from a qualified lead in the back office and assign that inspector, then run the simulator, which plays the
inspector app (login, photos, checklist, submit):

```bash
pnpm --filter @trust-drive/api run simulate:inspection -- --phone 9000000003 --minor brakes
```

The inspection then appears in **Back office → QC queue**.

### Tests

```bash
pnpm db:start            # in another terminal, if not running
pnpm test                # domain unit tests + API integration tests (rebuilds the trust_drive_test database)
pnpm typecheck
```

## Security notes

- `.env` holds local secrets and is git-ignored; production secrets belong in the hosting provider's secret manager.
- `OTP_DEV_ECHO`, `SMS_DRIVER=console` and `STORAGE_DRIVER=local` are rejected when `NODE_ENV=production`.
- The API connects as the restricted `td_app` role; migrations run as the schema owner.

## Architecture

Start with [docs/architecture/README.md](docs/architecture/README.md) (executive summary, review and document map).
Implementation deviations are recorded in [docs/adr](docs/adr/).
