# Trust Drive: context for Claude (read this first)

Written 15 Dec 2026, updated 16 Dec 2026, so a new session on another machine picks up where the last one stopped. Setup steps are in
`docs/RESUME-ON-ANOTHER-MACHINE.md`. The plan being followed is `docs/ROADMAP.md` and `docs/plans/phase-0-1.md`.

## What the owner is building
A used-car platform in four applications that share one API (`apps/api`, port 4000): the customer site (`apps/web`, 3000),
**Trust Partners** for dealers (`apps/partners-web`, 3001), the staff **Admin** site (`apps/admin-web`, 3002) and phone apps.
Roadmap order: **dealers first (Partners)**, then buyers and sellers. Launch is passenger cars only.
**15 Dec 2026: Partners launches first and alone** (website, Android app, Inspector app, Admin); the customer site waits.
Only Trust Drive's own cars are auctioned; dealers accept the agreement with a phone code. Plan: `docs/plans/launch-partners.md`.
Phase 0 (a session belongs to one app; per-app cookies; step-up codes; conflict-of-interest rules) and Phase 1 (separate
Partners and Admin websites) are built. Next in the roadmap: finish Phase 1's acceptance test, then Phase 2 (Partners phone app).

## How the owner wants to work
- Dealer-facing pages: **very simple, short sentences, English and Tamil, and only a small "Call us" link.** Dealers are
  often not well educated.
- Ask before pushing, opening pull requests or doing anything outward-facing; the owner will say "push" when they want it.
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- The owner prefers to look at the running screens themselves; do not drive their browser unless asked.
- Do not stop processes you did not start. Stop your own by process id.

## Decisions made in the last session
- A teammate (Ramya) pushed number-plate masking and dealer onboarding to `main` while the owner built Phase 0-1 on
  `phase-1-partners`. Both were merged (commit `3374674`); `main` and `phase-1-partners` are now the same commit.
- **Dealer sign-up and onboarding live on the Partners site, not the customer site.** The owner asked for the teammate's
  pages **copied as designed**: her sign-in/sign-up page is now the Partners front page `/`, and her five onboarding steps
  are at `/partners/onboarding`. The owner's earlier landing page and a simpler bilingual rebuild were removed on purpose
  (the landing page is in git history before `3374674`).
- Sign-in on Partners sends `app: 'partners'`; the `dealers/signup` route is allowed for Partners only (test in
  `apps/api/src/test/apps.test.ts`). The customer site's `/partners` redirects to the Partners site.
- Plate masking staff review moved to Admin `/ops/plate-masks`.
- Partners dealers: deposit Rs 10,000 and a Rs 4 lakh buying limit (`AUCTION_POLICY.partnersDepositPaise`); 48-hour free
  trial up to Rs 5 lakh, one unfinished win.
- Migrations are applied by file name; the repeated numbers 0035 and 0036 are fine. Do not rename them.

## State on 16 Dec 2026 (branch `launch-partners`, pushed to origin; no pull request yet)
- Partners launch steps 1-8 of `docs/plans/launch-partners.md` are built: Partners site, Android dealer app (`apps/dealer`),
  Inspector app, Admin, deploy files (`deploy/`), CI (`.github/workflows/ci.yml`).
- Admin now shows each dealer's owner name and shop address. Phone numbers are masked; staff with `dealer.manage` can press
  "Show phone number" (audited as `dealer.phone_revealed`). Customer phones on Admin Test drives and Sales are masked and
  only an admin can reveal them (`customer.phone_revealed`).
- Phase 3 (`docs/plans/phase-3.md`, approved 16 Dec 2026) is built as far as possible without a real phone: damage marks and
  OBD codes (seen working on the emulator), phone model on sign-in, photos shrunk before upload, background sync task,
  template-driven tyres, `apps/inspector/eas.json`. **Not checked on a device:** photo size, the background task, the tyre
  list on screen, fault-code add, edit/remove of a mark, a full submit, airplane mode. The old inspector web page
  (`apps/admin-web/src/app/inspector`) is kept on purpose until the field pilot proves the app.
- Phase 4 (customer website, `docs/plans/phase-4.md`, approved 16 Dec 2026: English only, old dealer pages redirect) is built:
  Buy/Sell first screen and switch, tabs per mode, Saved, Bookings, My vehicles, Offers, filters from `/v1/cars/filters`, browser
  test `e2e/tests/seller-and-modes.spec.ts`. Not yet pushed unless the git log says so. Next roadmap phase: 5 (TrustDrive Android app);
  it needs its own plan approved first.

## Open items (in rough priority)
1. Phase 3 leftovers: run the app on a real Android phone (or finish the emulator checks), a signed EAS build (needs the
   owner's Expo account and a real API address in `eas.json`), then the field pilot with two inspectors.
2. Partners launch needs from the owner: Razorpay keys and webhook secret, MSG91 and DLT templates, hosting, domains and
   https, Firebase `google-services.json`, Google Play account.
3. `HELP_PHONE` in `packages/partners-kit/src/help.ts` is a placeholder number.
4. A Tamil speaker should check all Tamil wording, above all the `join` and `onboarding` blocks of
   `packages/partners-kit/src/ta.ts`.
5. The dealer agreement needs a lawyer; Aadhaar eSign is simulated. The dealer phone app (`apps/dealer`) was never run on a
   device and is not in the pnpm workspace.
6. Known failing API tests (not in the dealer launch path): `plate-mask-flow.test.ts` (damage photos are not queued for
   masking; cause not found) and two load tests in `load-live.test.ts` (machine speed). The browser tests (`e2e/`) run on a
   developer's computer only, not in CI.
7. Cleanup after sessions: my emulator, Metro, test API (4100) and test database `trust_drive_e2e` must be stopped/dropped.

## Useful facts
- `pnpm typecheck` and `pnpm test` pass on this commit. The local `.env` needs `WEB_ORIGINS` listing all three sites, or
  uploads from Partners are blocked by the browser.
- OTP codes show on screen in development (`OTP_DEV_ECHO=true`). Any 10-digit number works for a test dealer.
- Staff need a login made with `pnpm db:seed-staff` (see the resume notes).
