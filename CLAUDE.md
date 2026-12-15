# Trust Drive: context for Claude (read this first)

Written 15 Dec 2026 so a new session on another machine picks up where the last one stopped. Setup steps are in
`docs/RESUME-ON-ANOTHER-MACHINE.md`. The plan being followed is `docs/ROADMAP.md` and `docs/plans/phase-0-1.md`.

## What the owner is building
A used-car platform in four applications that share one API (`apps/api`, port 4000): the customer site (`apps/web`, 3000),
**Trust Partners** for dealers (`apps/partners-web`, 3001), the staff **Admin** site (`apps/admin-web`, 3002) and phone apps.
Roadmap order: **dealers first (Partners)**, then buyers and sellers. Launch is passenger cars only.
Phase 0 (a session belongs to one app; per-app cookies; step-up codes; conflict-of-interest rules) and Phase 1 (separate
Partners and Admin websites) are built. Next in the roadmap: finish Phase 1's acceptance test, then Phase 2 (Partners phone app).

## How the owner wants to work
- Dealer-facing pages: **very simple, short sentences, English and Tamil, and only a small "Call us" link.** Dealers are
  often not well educated. (The teammate's front page and onboarding break this for now: see "Open items".)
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
1. Add Tamil and a small "Call us" link to the teammate's front page and onboarding (`apps/partners-web/src/app/page.tsx`,
   `apps/partners-web/src/app/partners/onboarding/page.tsx`). They are excluded from the "no words typed in screens" test in
   `apps/partners-web/src/i18n/screens.test.ts`; remove the exclusion once they use the dictionaries.
2. Unused dictionary blocks remain in `en.ts`/`ta.ts` (`landing`, `join`, `onboarding`) from the removed screens; they hold
   Tamil wording that can be reused for item 1.
3. `HELP_PHONE` in `apps/partners-web/src/lib/help.ts` is a placeholder number.
4. The dealer agreement needs a lawyer; Aadhaar eSign is simulated. The dealer phone app (`apps/dealer`) was never run on a
   device and is not in the pnpm workspace.
5. A Tamil speaker should check all Tamil wording.

## Useful facts
- `pnpm typecheck` and `pnpm test` pass on this commit. The local `.env` needs `WEB_ORIGINS` listing all three sites, or
  uploads from Partners are blocked by the browser.
- OTP codes show on screen in development (`OTP_DEV_ECHO=true`). Any 10-digit number works for a test dealer.
- Staff need a login made with `pnpm db:seed-staff` (see the resume notes).
