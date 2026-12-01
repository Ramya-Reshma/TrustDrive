# ADR 0001: Phase 0–1 implementation choices

- **Status:** accepted
- **Date:** 2026-12-01
- **Context:** First implementation of the architecture in [docs/architecture](../architecture/README.md).
  A few choices deviate from the architecture documents; this records why, so the docs and the code don't silently drift.

## 1. Kysely + plain SQL migrations instead of Prisma

The architecture leans heavily on database-enforced invariants: partial unique indexes ("one open
case per vehicle"), exclusion constraints (ownership periods), append-only triggers, role grants,
schema-per-module. Prisma's schema language can't express most of these, so they would live in raw
SQL anyway. Using **plain SQL migrations as the single source of truth** (`apps/api/src/db/migrations`,
checksummed, forward-only) with **Kysely** as a typed query builder keeps one source of truth and
gives full control over locking (`FOR UPDATE`, `SKIP LOCKED`) and `ON CONFLICT ... WHERE` for partial indexes.

Trade-off: table types in `apps/api/src/db/types.ts` are hand-maintained. Revisit with `kysely-codegen`
once the schema grows.

## 2. In-house phone-OTP sessions instead of Better Auth (decision D5)

The security design (docs/architecture/06-security.md §5–6) is specific: hashed OTPs with per-phone/IP
limits, hashed opaque session tokens, per-role lifetimes and idle timeouts, MFA for privileged roles,
sessions resolved on every request (instant revocation). Implementing exactly that took about 300 lines
(`apps/api/src/identity`) on top of our own `identity` schema. An auth library would add its own tables
and conventions to reconcile with `users / parties / role_assignments`. TOTP uses the maintained
`otpauth` library; crypto primitives are Node's.

Trade-off: we own the security-critical code. Mitigation: it is covered by integration tests
(attempt limits, single-use codes, replay protection, revocation, MFA gate) and must be part of the
external security review before launch.

## 3. Dependency majors pinned one step behind latest

At implementation time the newest majors were TypeScript 7, NestJS 12, Zod 4, Next.js 16, Vitest 5,
pg-boss 12 and Expo SDK 58. The API, web and tests pin the previous, mature majors
(TypeScript 5.9, NestJS 11, Zod 3.25, Next.js 15.5, Vitest 3.2, pg-boss 10). The inspector app
uses the current Expo SDK 58 template because Expo only supports recent SDKs in the stores.
Schedule an upgrade pass once Phase 1 is stable.

## 4. Local PostgreSQL via `embedded-postgres`

Docker was not available on the first development machine and the PostgreSQL installer download was
blocked, so `tools/db` runs a real PostgreSQL 16 from npm binaries (`pnpm db:setup`, `pnpm db:start`).
Its data directory lives outside the repository (`~/.trust-drive/pg16`) because cloud-synced folders can
corrupt live database files. CI uses the official `postgres:16` service container instead.

## 5. Sell request responds 201 for both outcomes

The API design suggested `202` when a submission is linked to an existing open case. NestJS overrides
manually set status codes on non-`@Res` handlers, and the idempotency layer stores the handler's
response, so the endpoint always returns `201` with `data.outcome = created | linked_to_existing`.
