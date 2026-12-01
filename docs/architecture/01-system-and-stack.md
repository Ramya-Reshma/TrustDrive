# 01: System Architecture & Technology Stack

## 1. Monolith vs microservices

| Option | For | Against | Verdict |
|---|---|---|---|
| Microservices | Independent scaling and deploys | Distributed transactions across vehicle/route/ledger, more infrastructure, a tiny team running many deployables, network failure modes everywhere | **Reject for launch** |
| Plain monolith (Next.js API routes) | Fastest start | Serverless functions are poor at long jobs, queues, auction closers and webhooks with retries; no enforced boundaries, so it turns into spaghetti | **Reject** |
| **Modular monolith** (separate API service) | One deploy, ACID transactions across modules when truly needed, enforced boundaries, can extract modules later | Needs discipline (boundary lint rules) | **Adopt** [Proposed] |

**Boundary rules** [Proposed]
1. Each module owns a Postgres **schema** (`identity`, `vehicle`, `acquisition`, `auction`, `inspection`,
   `inventory`, `listing`, `commerce`, `finance`, `media`, `notify`, `platform`).
2. A module may **read** another module only through its public service interface (TypeScript),
   never by querying its tables. Reporting is the only exception, through read-only views.
3. Cross-module side effects go through **domain events** written to a **transactional outbox**
   in the same DB transaction, then dispatched by the job runner. For example, `inspection.approved`
   leads to report generation and listing eligibility.
4. Exception: a few flows need *synchronous* atomicity, such as accepting a bid, which closes the
   auction, creates the purchase order and locks the case. These run in one DB transaction
   coordinated by the owning module (`acquisition`), calling the other modules' interfaces with a
   shared transaction context.
5. Boundaries are enforced in CI with `dependency-cruiser` / ESLint boundaries rules.

**When to extract a service later** (not before): notifications at high volume, search indexing,
image processing, or the auction engine if live auctions with thousands of concurrent bidders
appear. The outbox and events make these extractions mechanical.

---

## 2. Technology stack review

### 2.1 Review of the original proposal

| Original | Verdict | Reasoning |
|---|---|---|
| Next.js | **Keep** (web only) | SSR/ISR for SEO listing URLs, one responsive codebase for customer, dealer and back-office. **Not** the backend |
| TypeScript | **Keep**, everywhere | Shared contracts between web, API and inspector app |
| Tailwind CSS | **Keep** | Fast mobile-first UI |
| shadcn/ui | **Keep** (web) | Drawer/Sheet/Slider suit mobile; owned code with no runtime dependency |
| PostgreSQL | **Keep** | Relational integrity, partial unique and exclusion constraints, JSONB, full-text, PostGIS later |
| Supabase | **Reduce** to "managed Postgres host" or replace | Supabase Auth + Storage + RLS + PostgREST overlap with our API. Prisma bypasses RLS, so RLS would protect nothing while appearing to. Acceptable only as a Postgres host in `ap-south-1` |
| Prisma | **Keep** (with hand-written SQL in migrations) | Good DX. Partial indexes, exclusion constraints, triggers and grants go in raw SQL migrations. *Alternative: Drizzle (closer to SQL); not worth switching unless the team prefers it* |
| Supabase Auth / Firebase Auth | **Replace** with Better Auth (in our API) + MSG91 | Firebase puts identity in another system and still needs our role model. Indian SMS needs **DLT-registered templates** and an Indian SMS provider. Better Auth keeps users and sessions in our Postgres, has a phone-OTP plugin, and works with any SMS sender. *Decision D5* |
| Supabase Storage / Cloudinary | **Replace** with Cloudflare R2 + image resizing | R2 has no egress fees (inspection photos are high-volume). Separate private bucket (documents, raw inspection media) and public bucket (approved listing images behind CDN). Cloudinary pricing doesn't fit ~40 photos per car |
| Vercel | **Keep for the Next.js web only** | Serverless doesn't suit queues, schedulers, long uploads or webhook workers. The API runs as a long-lived container |
| Razorpay | **Keep** | Orders, payments, refunds, webhooks; RazorpayX Payouts later for seller payouts |
| GA4 or PostHog | **PostHog only** at launch | Product analytics + feature flags + session replay (masked) in one tool. GA4/ad pixels only when paid marketing starts, behind consent |

### 2.2 Final recommended stack

| Layer | Day 1 (MVP) | Later (trigger) |
|---|---|---|
| Repo | pnpm workspaces + Turborepo monorepo: `apps/web`, `apps/api`, `apps/inspector`, `packages/contracts` (Zod schemas + generated API client), `packages/domain` (state machines, money, shared enums) | — |
| Customer, dealer and back-office web | Next.js (App Router) + TypeScript + Tailwind + shadcn/ui + TanStack Query | Separate back-office app if bundle/permissions get messy |
| Inspector app | **Expo (React Native)** + expo-sqlite + expo-file-system + expo-camera + background tasks; distributed via EAS (Play internal track / TestFlight) | — |
| API | **NestJS** (modules, DI, guards, interceptors map well onto a modular monolith) on Node 22 LTS, Zod validation, OpenAPI generated from the Zod contracts | — |
| Database | PostgreSQL 16+ managed, Mumbai region, PITR backups, PgBouncer/pooler | Read replica for reporting (when reporting queries hurt OLTP) |
| ORM / migrations | Prisma + raw SQL migrations | — |
| Jobs / scheduling / outbox | **pg-boss** (Postgres-backed queue + cron) | Redis + BullMQ, or a managed queue, at >~50 jobs/s sustained |
| Cache | HTTP caching + Next.js ISR + Cloudflare CDN | Redis for hot data / rate limits at scale |
| Search | Postgres indexes + `pg_trgm` + facet queries | Typesense/Meilisearch when listings >~50k or facet latency >200ms |
| Object storage | Cloudflare R2 (private + public buckets), presigned uploads | — |
| Image delivery | Cloudflare Images transformations (or imgproxy) + CDN, AVIF/WebP, responsive sizes | — |
| Auth | Better Auth (phone OTP, sessions) in the API; MSG91 OTP/SMS (DLT) | WhatsApp OTP as an alternative channel |
| Notifications | MSG91 (SMS), WhatsApp Business via a BSP (Gupshup/Interakt/Meta Cloud API), Expo push (inspectors/dealers), Resend or SES (email) | — |
| Payments | Razorpay (orders, webhooks, refunds) | RazorpayX payouts; escrow/nodal only if legal requires (D3) |
| Edge | Cloudflare DNS + WAF + rate limiting rules + CDN | — |
| Observability | Sentry (web, API, Expo), structured JSON logs (pino) shipped to Better Stack / Grafana Cloud, uptime checks | OpenTelemetry traces |
| Product analytics / flags | PostHog | Warehouse (BigQuery/ClickHouse) when reporting outgrows Postgres |
| CI/CD | GitHub Actions: lint, typecheck, test, migration check, deploy | — |
| Hosting | Web on Vercel (Mumbai region); API + worker containers on a provider with an India region (AWS ap-south-1 ECS/App Runner, or Fly.io `bom`, or Render). *Decision D5* | Kubernetes: not planned |

**Removed vs original:** Supabase Auth, Supabase Storage, Supabase RLS reliance, Firebase, Cloudinary, GA4 (deferred), GrowthBook-style flags (PostHog covers it).
**Added:** NestJS API, Expo, pg-boss, R2, Sentry, MSG91, WhatsApp BSP, Cloudflare.

---

## 3. System architecture

```mermaid
flowchart LR
  subgraph Clients
    W["Next.js web<br/>customer · seller · dealer · back-office"]
    I["Expo inspector app<br/>offline SQLite + file queue"]
  end

  subgraph Edge["Cloudflare"]
    CDN["CDN + WAF + rate limits"]
    IMG["Image resizing"]
  end

  subgraph Core["API: NestJS modular monolith"]
    GW["HTTP layer<br/>auth guard · validation · idempotency · request-id"]
    MODS["Modules<br/>identity · vehicle · acquisition · auction · inspection<br/>inventory · listing · commerce · finance · media · notify · ops"]
    OUT["Transactional outbox"]
  end

  WK["Worker process<br/>pg-boss jobs · schedulers · outbox dispatcher"]

  subgraph Data
    PG[("PostgreSQL<br/>schema per module")]
    R2P[("R2 private<br/>documents · raw media")]
    R2C[("R2 public<br/>approved listing images")]
  end

  subgraph External
    RZP["Razorpay"]
    SMS["MSG91 SMS/OTP"]
    WA["WhatsApp BSP"]
    PUSH["Expo push"]
    MAIL["Email"]
    VAH["Vehicle data / RC lookup<br/>(provider TBD)"]
    PH["PostHog"]
    SEN["Sentry"]
  end

  W --> CDN --> GW
  I --> GW
  GW --> MODS --> PG
  MODS --> OUT --> PG
  WK --> PG
  WK --> SMS & WA & PUSH & MAIL
  MODS -- presign --> R2P
  W -- direct upload --> R2P
  I -- direct upload --> R2P
  WK -- publish approved --> R2C
  R2C --> IMG --> CDN
  RZP -- webhooks --> GW
  MODS --> RZP
  MODS --> VAH
  W & I --> PH
  W & I & Core & WK --> SEN
```

**Runtime processes:** `web` (Vercel), `api` (2+ containers behind a load balancer), `worker`
(1+ containers running the same codebase in worker mode). Same image, different entrypoint.

---

## 4. Layer-by-layer definition

### 4.1 Frontend architecture [Proposed]
- **One Next.js app, route groups by audience**: `(public)` marketplace (SSR/ISR for SEO),
  `(account)` customer/seller, `(dealer)` dealer portal, `(ops)` back-office (admin, QC, finance).
  Back-office pages are client-rendered and never cached at the CDN.
- **Data access** only through the generated API client from `packages/contracts`. The web app has
  **no direct DB access**: Next.js server components call the API with the user's session.
- **Mobile-first rules**: 375px design baseline, bottom navigation, bottom-sheet filters, sticky
  CTAs, Core Web Vitals budgets (LCP < 2.5s on mid-range Android over 4G), images via the CDN with `srcset`.
- **Installable PWA for customers** (manifest + light service worker for shell caching). Customers
  don't need offline writes.
- **Inspector app** (Expo) is separate; see [04-inspection-qc-offline.md](04-inspection-qc-offline.md).

### 4.2 Backend architecture
- NestJS app, one Nest module per business module. Inside each:
  `controller` (HTTP) → `application service` (use cases, transactions, authorization checks) →
  `domain` (state machines, invariants, pure) → `repository` (Prisma).
- **State machines** are defined in `packages/domain` as transition tables:
  `{from, event, to, guard, requiredPermission}`. Services call `transition()`, which validates the
  transition, updates the row with an optimistic version check, writes `status_transitions`, and emits
  an outbox event, all in one transaction.

### 4.3 API layer
REST + JSON, versioned `/v1`, OpenAPI from Zod. Full conventions are in [08-api-and-flows.md](08-api-and-flows.md).
GraphQL was rejected: it adds caching and authorization complexity, and REST fits the access patterns.

### 4.4 Database architecture
Single Postgres cluster, schema per module, UUIDv7 primary keys, money as `bigint` paise,
`timestamptz` everywhere, `version int` for optimistic locking on mutable aggregates,
append-only tables for history and ledger. Details in [05-data-model.md](05-data-model.md).

### 4.5 Authentication & authorization
Better Auth sessions (httpOnly cookie on web; secure-store token on Expo), phone OTP, plus TOTP
second factor for staff with financial/admin permissions. Authorization uses role-based access
plus scoping rules in the application service layer, backed by DB grants. See [06-security.md](06-security.md).

### 4.6 Storage architecture
| Bucket | Contents | Access |
|---|---|---|
| `td-private` | Raw inspection photos/videos, RC, insurance, ID proofs, invoices, seller-submitted photos | Presigned PUT (upload) and GET (≤5 min), access logged |
| `td-public` | Approved, plate-blurred, derived listing images | Public via CDN, immutable keys (`/v/{vehicleId}/{mediaId}/{variant}.avif`) |

Upload flow: client asks the API for an upload slot (gets `media_id` + presigned URL), uploads
directly to R2, then calls `complete`. The API verifies size/type/sha256, and a worker generates
thumbnails, extracts EXIF and runs the plate-blur step on publish.

### 4.7 Background jobs (pg-boss)
| Job | Trigger |
|---|---|
| Outbox dispatcher | continuous |
| Auction open/close, bid-decision expiry, offer expiry | scheduled at exact timestamps |
| Reservation hold expiry | scheduled |
| Payment reconciliation (Razorpay orders stuck `created`/`attempted`) | every 10 min |
| Notification send + retry | event |
| Media post-processing (thumbs, EXIF, hashes), publish to public bucket | event |
| Inspection report generation (PDF + JSON snapshot) | `inspection.approved` |
| Search denormalization refresh (`listing_search` table) | listing events |
| Nightly ledger integrity check (debits = credits, per-entry balance) | cron |
| Stale upload cleanup (abandoned presigned uploads) | cron |

Every job is **idempotent** (keyed by entity id + event id) and retried with exponential backoff.
Failures go to a dead-letter queue that alerts in Sentry.

### 4.8 Notifications
The `notify` module takes `NotificationRequest(event, recipient_party, data)`, resolves template +
channel preferences + quiet hours, writes a `notifications` row, then a job sends it.
Provider delivery receipts come back via webhook and update status. Channel priority for India:
**WhatsApp > SMS > push > email** (configurable per template). OTP uses SMS only (DLT template).

### 4.9 External integrations
| Integration | Purpose | Day |
|---|---|---|
| Razorpay | Reservation deposits, sale payments, refunds, webhooks | 1 |
| MSG91 | OTP + transactional SMS (DLT) | 1 |
| WhatsApp BSP | Booking/bid/offer notifications | 1 |
| Expo push | Inspector jobs, dealer auction alerts | 1 |
| Vehicle registration lookup (RC/VAHAN data via a licensed provider) | Auto-fill and verify reg no., owner count, hypothecation | Phase 1–2, *provider decision D8* |
| Price-guide data | Valuation input | Phase 3, *D7* |
| Maps/geocoding (Google or Ola Maps) | Addresses, inspector routing | Phase 2 |
| RazorpayX payouts | Pay sellers/dealers | Later |
| Accounting export (Tally/Zoho Books) | Statutory books | Later |

Every integration sits behind an **adapter interface** in the owning module, with a fake adapter
for tests and local development.

### 4.10 Logging & monitoring
- Structured JSON logs (pino) with `request_id`, `user_id`, `module`, `entity_id`; PII redaction
  (phone masked, no document URLs, no OTPs).
- Sentry: errors + performance for web, API, worker, Expo (with offline breadcrumb buffering).
- Health: `/healthz` (liveness), `/readyz` (DB + queue). Uptime monitor on public site and API.
- **Business alerts**: webhook signature failures, payment captured but no reservation after 5 min,
  outbox lag > 60s, dead-letter jobs, ledger imbalance, inspector sync backlog > N hours, auction
  closed with no decision past deadline.
- Audit log (business) is **separate** from technical logs and lives in Postgres.

### 4.11 Deployment architecture
- Environments: `local` (Docker Compose: Postgres + MinIO for R2), `staging` (prod-like, Razorpay
  test mode, sandbox SMS), `production`.
- CI: lint → typecheck → unit → integration (Testcontainers Postgres) → migration dry-run → build images.
- CD: staging on merge to `main`; production via tagged release with manual approval. DB migrations run
  as a separate step **before** the new API version (expand → migrate → contract pattern; no destructive
  migration in the same release as the code change).
- Expo: EAS Build + EAS Update (OTA) channels `staging`/`production`. Native changes need store builds.
  OTA updates must be backward-compatible with queued offline data (sync protocol versioned).
- Secrets: provider secret manager (never in repo); separate Razorpay/MSG91 keys per environment.
- Backups: PITR (7–30 days), daily logical dump to a separate account, **quarterly restore drill**.

---

## 5. Scalability & reliability: now vs later

| Concern | Day 1 (required) | At scale (when measured) |
|---|---|---|
| DB performance | Correct indexes (see data model), pooled connections, no N+1 (Prisma `include` reviewed), `EXPLAIN` on list endpoints in CI for key queries | Read replica for reporting; partition `audit_log`, `status_transitions`, `notifications` by month |
| Search | `listing_search` denormalized table + composite indexes + `pg_trgm` for text | Typesense/Meilisearch fed by outbox events |
| Images | Resize on upload, AVIF/WebP, CDN, lazy loading, immutable URLs | — |
| Caching | ISR for listing/detail pages (revalidate on listing events), CDN cache for public API GETs (short TTL) | Redis for hot aggregates |
| Background processing | pg-boss single worker | Multiple workers / Redis queue |
| Notifications | Outbox + retries + delivery receipts | Dedicated service if volume > provider limits |
| Uploads | Direct-to-R2 presigned uploads (API never proxies bytes), multipart for video | — |
| Concurrent bidding | Sealed bids: `SELECT … FOR UPDATE` on auction row, `unique(auction_id, dealer_id)` current bid, server clock only | Live auctions: per-auction serialized queue, SSE/websocket fan-out |
| Transaction integrity | Single-DB ACID transactions, outbox, constraints | — |
| Race conditions | Partial unique indexes, exclusion constraints, row locks, `version` checks (409 on conflict) | — |
| Booking slot conflicts | `btree_gist` exclusion constraint on `(vehicle_id, tstzrange)` | — |
| Duplicate payments | One open Razorpay order per reservation; unique provider ids; idempotency keys; webhook dedupe | — |
| Failure recovery | Reconciliation jobs, dead-letter queue, PITR, runbooks | Multi-AZ DB from day 1 if budget allows (recommended for prod) |
