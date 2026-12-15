# Trust Drive: context for Claude (read this first)

Written 15 Dec 2026 so a new session on another machine picks up where the last one stopped. Setup steps are in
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

## Open items (in rough priority)
1. Partners launch: follow `docs/plans/launch-partners.md` (approved 15 Dec 2026; it includes the phone app of
   `docs/plans/phase-2.md`).
2. `HELP_PHONE` in `apps/partners-web/src/lib/help.ts` is a placeholder number.
3. A Tamil speaker should check all Tamil wording, above all the `join` and `onboarding` blocks of
   `apps/partners-web/src/i18n/ta.ts` (new lines were added on 15 Dec 2026).
4. The dealer agreement needs a lawyer; Aadhaar eSign is simulated. The dealer phone app (`apps/dealer`) was never run on a
   device and is not in the pnpm workspace.
5. The browser tests (`e2e/`) run on a developer's computer only, not in CI.

Done on 15 Dec 2026: the Partners front page and onboarding are in English and Tamil with a "Call us" link, the unused
wording is gone, and Phase 1's acceptance test exists (`pnpm test:e2e`, see `e2e/README.md`).

## Useful facts
- `pnpm typecheck` and `pnpm test` pass on this commit. The local `.env` needs `WEB_ORIGINS` listing all three sites, or
  uploads from Partners are blocked by the browser.
- OTP codes show on screen in development (`OTP_DEV_ECHO=true`). Any 10-digit number works for a test dealer.
- Staff need a login made with `pnpm db:seed-staff` (see the resume notes).
