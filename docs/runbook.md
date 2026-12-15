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
| `TRADE_MARKETPLACE_ENABLED` | `false` by default: dealers buy only at auction. Turning it on re-opens Route 4 (ADR 0017) |
| `DB_POOL_MAX` | connections per API/worker process (default 20). Keep `instances × DB_POOL_MAX` under PostgreSQL's `max_connections` |
| `CHALLAN_*` | the challan check uses a simulated provider unless `REGISTRATION_LOOKUP_PROVIDER=none` (then it answers "could not be checked"); a real provider arrives with its contract |
| `LOG_FORMAT` | `json` (default in production) |

## 3. Deploy

1. CI is green on the commit. All jobs must pass:
   - `build-and-test`: typecheck, tests (including Partners words in English and Tamil) and the **restore drill**;
   - `dealer-app`: type-check and an Android bundle of the Partners phone app;
   - `docker-images`: builds the API image and the three site images, starts each and fetches `/`;
   - `dependency-audit`.
2. Build and push the images (tag = git SHA). The site image is one file for three sites:
   `--build-arg APP=partners-web|admin-web|web`. Launch needs `partners-web` and `admin-web` only; the customer site
   (`web`) stays off until it launches (compose profile `customer`). Sites are on ports 3001 (Partners) and 3002 (Admin).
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

## 5b. Auctions: jobs, live updates and alerts

**Worker jobs** (all idempotent, safe with two workers; queues are created by the migrator):

| Job | When | What |
|---|---|---|
| close loop (in-process) | every 5 s | starts auctions at their start time, closes them at `end_at` (re-checked under the row lock: an anti-sniping extension keeps one open), routes to seller / negotiation / no sale. A stopped loop never lets a late bid in: every bid is checked against the database clock |
| `auctions.tick` | every minute | the same as a safety net, plus seller decision windows, unconfirmed winners (default), negotiation counters (2 h) and deadlines (24 h) |
| `auctions.postwin` | every minute | missed PDI / payment deadlines default the dealer; one reminder before each; matches open gateway payments |
| `auctions.alerts` | every minute | wanted-car matches (max 5 a day per person), watched auctions starting in 15 minutes, auctions ending in 2 minutes |
| `auctions.integrity` | 02:00 IST | flags for ops: dealers who only bid against each other, win-then-default, win-then-claim |

**Live updates (SSE).** `GET /v1/dealer/auctions/stream?ids=`, `/v1/me/auctions/:id/stream`, `/v1/ops/auctions/:id/stream`.
- Each API instance opens **one** PostgreSQL `LISTEN auction_events` connection when its first subscriber arrives and closes it with the last; a notice is sent inside the bid transaction, so only committed changes are seen. It carries no names or amounts.
- **Behind a proxy**: the streams send `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`. Do not let the proxy buffer or compress them (nginx: `proxy_buffering off`; Cloudflare: streaming responses are fine; the Next.js rewrite passes them through). Idle timeout must exceed 30 s (a `ping` is sent every 15 s). Browsers reconnect by themselves, and re-fetch the page state on every reconnect; if a stream is down the page polls every 5 s.
- Count of open streams = subscribers. One extra connection per instance for LISTEN: count it in `max_connections`.

**Trying it without phones:** `pnpm --filter @trust-drive/api run simulate:auction -- --dealers 8 --minutes 4` creates demo dealers, schedules a live auction on a ready stock car and bids at random (keep the worker running; it closes the auction).

## 6. Capacity notes (from the load test)

- **50 dealers × 3 rising bids at the same moment** (150 concurrent requests on one auction):
  - every in-time bid was accepted exactly once and every late bid refused;
  - p50 ≈ 0.55 s, p95 ≈ 1.2 s on a developer laptop.
- Bids on **one** auction are serialised by a row lock, about 10 ms each, by design (correctness over throughput).
  Different auctions proceed in parallel.
- **Live auctions** (`load-live.test.ts`, one Node process for client and server on a laptop): 200 dealers (half auto-bid) spread over the final window: p50 11 ms, p95 72 ms; 20 auctions in parallel with 10 bidders each: p95 58 ms. A one-second burst of 200 bids on one auction queues on that row lock (p95 ≈ 1.6 s) and stays correct: nothing lost or doubled, right winner, extensions within limits, no late bid.
- **Rate limits are in memory, per API instance.** With N instances the effective per-IP limit is N × the setting.
  Move to Redis when that matters (ADR 0008).

## 7. Security checklist before launch

- [ ] Production `.env` set from a secrets manager; nothing committed (`.env*` and `deploy/.env.staging` are gitignored)
- [ ] `td_app` is the API's database role; the owner URL is only available to the migrate job
- [ ] Private bucket not public; public bucket only via CDN; CORS on the bucket limited to the web origin
- [ ] TLS everywhere; HSTS is sent by API and web in production
- [ ] Razorpay webhook secret set; webhook URL reachable only over https
- [ ] Partners launch (`docs/plans/launch-partners.md`): Razorpay live keys; `ESIGN_PROVIDER` chosen (`phone_otp` for launch)
- [ ] MSG91 sender and DLT templates approved for the "Messages to dealers" list (`MSG91_SMS_TEMPLATES`); `WHATSAPP_DRIVER` set
- [ ] Firebase project: `FCM_SERVICE_ACCOUNT` on the API and `google-services.json` in the dealer app build; `PUSH_DRIVER=fcm`
- [ ] `NEXT_PUBLIC_MEDIA_ORIGIN` set as a build argument for each site (photos load from it)
- [ ] Real `HELP_PHONE` in `packages/partners-kit/src/help.ts`; a Tamil speaker has read all Tamil wording
- [ ] Dealer agreement text read by a lawyer
- [ ] Dealer app built with EAS (`apps/dealer/eas.json`) and tested on a real Android phone
- [ ] Super-admin account created with `db:seed-staff`, MFA enrolled, then day-to-day admin accounts created in the app
- [ ] `dependency-audit` job green; known accepted risks reviewed (ADR 0008 §5)
- [ ] PITR enabled and one restore drill run against production data
