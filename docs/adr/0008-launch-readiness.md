# ADR 0008: Launch readiness

- **Status:** accepted
- **Date:** 2026-12-02

## 1. Packaging
- One image for API, worker and migrations (`deploy/api.Dockerfile`), one for the web (`deploy/web.Dockerfile`,
  Next.js `standalone`). Both run as non-root, carry a container health check, and hold no secrets.
- A compose file gives a staging-like stack. Production uses a managed PostgreSQL with point-in-time recovery.
- **Docker is not available on the development machine**, so CI builds both images from a clean checkout on every
  push (`docker-images` job) and smoke-tests the API image.

## 2. Observability without new vendors
- **Logs:** one JSON object per line in production (`LOG_FORMAT=json`), API and worker alike. The access log
  records method, route template, status, duration, request id and user id: never query strings, bodies, phones
  or tokens.
- **Metrics:** `GET /metrics` in Prometheus text format, protected by `METRICS_TOKEN` (required in production).
  HTTP counts and latency histograms per route template (bounded cardinality), plus operational gauges computed
  on scrape: outbox backlog and age, queued/failed notifications, webhook errors, failed jobs, stuck refunds,
  unbalanced ledger entries, unassigned inspections, pending migrations, DB latency.
- **Back office → System** shows the same signals with thresholds and the first action to take. Status is shown
  as icon + word + colour.
- Error-tracking SaaS (Sentry etc.) and a log platform are deployment choices; the JSON logs and request ids are
  what they need.

## 3. Hardening
- **Production config is refused when unsafe:**
  - secrets < 32 chars;
  - no metrics token;
  - non-https origins;
  - OTP dev echo on;
  - plus the existing checks for simulated payments, console SMS and local storage.
- **API headers:** `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none';
  sandbox`, `nosniff`, `Referrer-Policy`, and HSTS in production.
- **Web headers:** a Content-Security-Policy (self + media origins + Razorpay Checkout; `'unsafe-inline'` scripts
  are still needed by Next.js hydration, and nonces are the follow-up), `X-Frame-Options`, `Permissions-Policy`
  (camera and geolocation for the site itself only, no microphone; geolocation was off at first, which blocked the
  web inspector's check-in, ADR 0016), and HSTS in production. Verified in the browser: images load
  and there are no CSP violations.
- **Rate limiting:** per-IP fixed window over `/v1` (default 600/min; webhooks and the local storage emulator are
  exempt). OTP and auth keep their stricter database-backed limits. It is in memory, so the effective limit is ×
  the number of API instances; **trigger for Redis**: more than 2 instances, or abuse observed.

## 4. Backups
- A portable `pg_dump` backup with SHA-256, plus a **restore drill**: back up → restore into a new scratch database
  → integrity checks + row-count comparison → drop. It runs in CI after the test suite on every push, so a backup
  that cannot be restored fails the build.
- `db:verify` integrity checks run on any database (after a deploy, after a restore): ledger balanced and zero-sum,
  append-only triggers present, one channel / reservation / owner / current bid per car, sold stock has a cost of
  sale, all migrations applied.
- `pg_dump` is not bundled with the development database (embedded-postgres), so locally only `db:verify` runs;
  CI installs the PostgreSQL 16 client tools.

## 5. Dependency audit
- CI fails on **critical** advisories (`pnpm audit --prod --audit-level critical`).
- Fixed: Next.js's pinned `postcss` (3 advisories, build-time) via a workspace override to ≥ 8.5.23.
- **Accepted risk:** `zod` < 4.6.6 "can exhaust memory validating oversized constrained collections". The fix is
  only in zod 4, a major upgrade deferred by the pinned-majors policy (ADR 0001). Exposure is bounded by the
  1 MB JSON body limit and by `max()` on every array in the contracts. Revisit with the zod 4 upgrade.

## 6. Load test
`apps/api/src/test/load.test.ts`: the roadmap's "50 dealers bidding in the final minute".
- 50 dealers × 3 rising bids fired concurrently with the deadline 25 s away, then 20 bids after the deadline.
- Asserts: every in-time bid accepted exactly once, every late bid refused (`AUCTION_NOT_LIVE`), one current bid per
  dealer, the right top bid, no bid row timestamped after the deadline, and p95 < 3 s.
- Measured locally: p50 ≈ 0.55 s, p95 ≈ 1.2 s. Bids on one auction serialise on its row lock (~25 ms each) by design.
