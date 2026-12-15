# Resuming the build on another machine

State as of 15 Dec 2026: `main` and `phase-1-partners` are the same commit. It contains the roadmap's Phase 0-1 (one
session per app; separate Partners and Admin websites) **and** the teammate's number-plate masking and dealer onboarding.

## 1. Get the code

```bash
git clone https://github.com/Ramya-Reshma/TrustDrive.git
cd TrustDrive
git checkout main            # or: git checkout phase-1-partners (same commit)
```

## 2. Install and start (Node >= 22.12, pnpm 11, no Docker)

```bash
pnpm install
pnpm db:setup                # makes .env with random local secrets + a PostgreSQL 16 cluster in ~/.trust-drive/pg16
pnpm db:start                # keep this terminal open
```

Second terminal:

```bash
pnpm db:migrate
pnpm --filter @trust-drive/api run plate:download-model   # 7.5 MB model, checksum-verified (needed for plate masking)
pnpm dev:api                 # port 4000
```

More terminals: `pnpm dev:worker`, `pnpm dev:web` (3000), `pnpm dev:partners` (3001), `pnpm dev:admin` (3002).

If `pnpm db:setup` writes an old-style `.env`, make sure it has
`WEB_ORIGINS=http://localhost:3000,http://localhost:3001,http://localhost:3002`
(one `WEB_ORIGIN` only breaks photo uploads from the Partners site).

## 3. What does NOT travel with git

- `.env` (secrets, made again by `pnpm db:setup`).
- The local database and everything you created in it (test dealers, listings). Start fresh; seed with
  `pnpm --filter @trust-drive/api run seed:demo-stock` / `seed:demo-auctions`.
- `models/plate/*.onnx` (download step above) and `.storage/` (uploaded files).
- A staff login: `pnpm db:seed-staff -- --phone <10-digit number> --name "Test" --role super_admin`
  (sign in with the OTP shown on screen, then set up the authenticator app).

## 4. Where things are

| Site / app | Folder | Port |
|---|---|---|
| API and worker | `apps/api` | 4000 |
| Customer site | `apps/web` | 3000 |
| Partners (dealers) | `apps/partners-web` | 3001 |
| Admin (staff) | `apps/admin-web` | 3002 |
| Dealer phone app (never run on a phone) | `apps/dealer` | - |

- Partners front page `/` is the teammate's sign-in and sign-up page; onboarding is `/partners/onboarding`
  (copied as designed on main). Everything else on Partners (home, auctions, wallet, won cars) is in English and Tamil.
- Plate masking: worker job, staff review at Admin `/ops/plate-masks`.
- Access rules per app: `packages/domain/src/apps.ts` (a route with no rule is refused; a test checks it).
- Migrations are applied by file name; the repeated numbers 0035 and 0036 are fine, do not rename them.
- More: `README.md`, `docs/dealer-onboarding/README.md`.

## 5. Checks

`pnpm typecheck` and `pnpm test` pass on this commit (143 domain, 276 API, 42 Partners tests). Allow several minutes for
the API tests.

## 6. Open items

- Partners launch (`docs/plans/launch-partners.md`) is built in steps 1-8 on branch `launch-partners` (not pushed). Still needed from the owner: Razorpay, MSG91 and Firebase accounts, hosting and domains, Expo and Play accounts, an Android phone to test.
- Your dev database needs `pnpm db:migrate` (migrations 0040 and 0041), then restart the API and worker.
- `HELP_PHONE` (`packages/partners-kit/src/help.ts`) is still a placeholder number.
- The dealer agreement text needs a lawyer; Aadhaar eSign is simulated (`ESIGN_PROVIDER=simulated`).
- The dealer phone app (`apps/dealer`) is not in the pnpm workspace. CI type-checks and bundles it. Its screens were driven in a react-native-web preview in English and Tamil, never on a real phone.
- The browser tests (`pnpm test:e2e`, see `e2e/README.md`) run on a developer's computer, not in CI.
