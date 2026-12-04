# Trust Drive: launch and operations runbook

For whoever deploys and runs Trust Drive. Architecture background: `docs/architecture/`; decisions: `docs/adr/`.

## 1. What runs

| Process | Image / command | Scale | Notes |
|---|---|---|---|
| **API** | `deploy/api.Dockerfile` → `node apps/api/dist/main.js` | 2+ instances behind a load balancer | Stateless. See the rate-limit caveat in §6 |
| **Worker** | same image → `node apps/api/dist/worker.js` | 1 (can be 2) | Outbox dispatcher + scheduled jobs (pg-boss). Safe to run twice: SKIP LOCKED + singleton cron |
| **Migrate** | same image → `node apps/api/dist/scripts/migrate.js` | one-shot, before each deploy | Runs as the database **owner** role; also installs pg-boss queues |
| **Web** | `deploy/web.Dockerfile` (Next.js standalone) | 2+ | Proxies `/v1/*` to the API (`API_INTERNAL_URL`, baked at build) |
| **PostgreSQL 16** | managed (RDS / Cloud SQL / Neon / Crunchy) | primary + PITR | App connects as restricted `td_app`; migrations as owner |
| **Object storage** | S3-compatible (Cloudflare R2) | private + public bucket | Public bucket behind a CDN (`PUBLIC_MEDIA_BASE_URL`) |

A staging-like stack runs with `docker compose -f deploy/docker-compose.yml --env-file deploy/.env.staging up --build`.

## 2. Configuration

Copy `deploy/.env.staging.example`. The API **refuses to start** in production with unsafe settings:
- simulated payments, console SMS or local storage;
- secrets shorter than 32 characters;
- no `METRICS_TOKEN`;
- non-https origins;
- the OTP dev echo turned on.

| Variable | Notes |
|---|---|
| `DATABASE_URL` / `DATABASE_URL_MIGRATOR` | app role (`td_app`, DML only) / owner role (migrations only, never given to the API) |
| `OTP_HMAC_SECRET`, `STORAGE_SIGNING_SECRET` | ≥ 32 random chars (`openssl rand -base64 48`). Rotating OTP secret invalidates pending codes only |
| `MFA_ENCRYPTION_KEY` | 32 bytes base64. **Never rotate without re-encrypting `identity.user_mfa`** (staff would lose MFA) |
| `METRICS_TOKEN` | bearer token for `GET /metrics` |
| `PAYMENT_PROVIDER=razorpay` + keys | webhook URL: `https://<api>/v1/webhooks/razorpay`, events `payment.captured`, `order.paid` |
| `NEXT_PUBLIC_MEDIA_ORIGIN` (web build arg) | space-separated origins for images/uploads in the CSP: CDN, API, storage endpoint |
| `RATE_LIMIT_PER_MINUTE` | per IP per API instance (default 600) |
| `LOG_FORMAT` | `json` (default in production) |

## 3. Deploy

1. CI is green on the commit. All three jobs must pass:
   - `build-and-test`: tests and the **restore drill**;
   - `docker-images`;
   - `dependency-audit`.
2. Build and push the images (tag = git SHA).
3. **Run migrate** with the new image. Migrations are forward-only and additive. A failure aborts with nothing
   applied (each file runs in a transaction).
4. Roll out the API, then the worker, then the web.
5. Check, in order:
   - `GET /readyz` returns 200;
   - Back office → **System** is all OK and `migrations_pending` is 0;
   - `pnpm db:verify <url>` passes;
   - a test sign-in works.

**Rollback:** redeploy the previous image tag. Migrations are additive, so the previous code runs on the newer
schema. Never hand-edit `migrations.applied`.

## 4. Monitoring and alerts

Scrape `GET /metrics` (bearer `METRICS_TOKEN`) from every API instance. The same signals are on Back office →
**System** (admins). Suggested alerts:

| Alert | Condition | First response |
|---|---|---|
| API down | `/readyz` failing 2 min | check DB reachability, recent deploy |
| Worker stalled | `td_outbox_oldest_seconds > 900` | worker logs; restart worker |
| Error rate | `rate(td_http_requests_total{status="5xx"}[5m]) / rate(td_http_requests_total[5m]) > 2%` | logs by `request_id` |
| Slow API | p95 of `td_http_request_duration_seconds` > 1 s for 10 min | DB latency, locks |
| Payments | `td_webhook_errors_24h > 0` or `td_refunds_stuck > 0` | compare `commerce.payments` with the Razorpay dashboard; refunds by hand if stuck |
| Ledger | `td_ledger_unbalanced_24h > 0` | **stop and investigate**: should be impossible (DB trigger) |
| SMS | `td_notifications_failed_24h > 0` | provider status, DLT template IDs |
| Ops backlog | `td_unassigned_inspections_24h > 0` | Inspections → Auto-assign all |

Logs are one JSON object per line with `request_id`. The API echoes `X-Request-Id`, so a customer's report can
be traced end to end. Logs never contain phone numbers, OTPs, tokens or request bodies.

## 5. Backups and restore

- **Primary:** the managed database's **point-in-time recovery**, 7–35 days retention. Turn it on before launch.
- **Second copy:** `pnpm db:backup <owner-url> --out <dir>` writes a `pg_dump` custom-format file plus SHA-256.
  Run daily and copy it off-site (a different account/region). Needs PostgreSQL 16 client tools (`PG_BIN`).
- **Drill:** `pnpm db:restore-drill <owner-url>`. It backs up, restores into a new scratch database, runs every
  integrity check, compares row counts, then drops the scratch DB. CI runs it on every push. Run it monthly against
  a production replica and record the time taken (that is your realistic recovery time).
- **Integrity checks** (`pnpm db:verify`): all migrations applied, ledger balanced, append-only triggers present,
  one channel / reservation / owner / current bid, sold stock has cost of sale posted.

To restore for real:
1. Restore with PITR to a new instance.
2. Run `db:verify` against it.
3. Point `DATABASE_URL*` at it.
4. Redeploy.
5. Reconcile payments captured after the restore point using the Razorpay dashboard. The reconciliation job does
   this for open orders automatically.

## 6. Capacity notes (from the load test)

- **50 dealers × 3 rising bids at the same moment** (150 concurrent requests on one auction):
  - every in-time bid was accepted exactly once and every late bid refused;
  - p50 ≈ 0.55 s, p95 ≈ 1.2 s on a developer laptop.
- Bids on **one** auction are serialised by a row lock, about 25 ms each, by design (correctness over throughput).
  Different auctions proceed in parallel.
- **Rate limits are in memory, per API instance.** With N instances the effective per-IP limit is N × the setting.
  Move to Redis when that matters (ADR 0008).

## 7. Security checklist before launch

- [ ] Production `.env` set from a secrets manager; nothing committed (`.env*` and `deploy/.env.staging` are gitignored)
- [ ] `td_app` is the API's database role; the owner URL is only available to the migrate job
- [ ] Private bucket not public; public bucket only via CDN; CORS on the bucket limited to the web origin
- [ ] TLS everywhere; HSTS is sent by API and web in production
- [ ] Razorpay webhook secret set; webhook URL reachable only over https
- [ ] Super-admin account created with `db:seed-staff`, MFA enrolled, then day-to-day admin accounts created in the app
- [ ] `dependency-audit` job green; known accepted risks reviewed (ADR 0008 §5)
- [ ] PITR enabled and one restore drill run against production data
