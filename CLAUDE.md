# Trust Drive: context for Claude (read this first)

Updated 17 Dec 2026. Setting up a computer, running the apps on a phone, and test data: `docs/RESUME-ON-ANOTHER-MACHINE.md`.

## What we are building now: the Trust Partners dealer app (test launch 31 Dec 2026)
Three people work at the same time, each with their own Claude. **The branch tells you whose session this is:**

| Branch starts with | Whose session | Their brief, in `docs/plans/partners-launch/` | Their documentation, in `docs/team/` |
|---|---|---|---|
| `partners/signup` | Jency | `a-signup-jency.md` | `jency/documentation.md` |
| `partners/home` | Ramya | `b-home-money-ramya.md` | `ramya/documentation.md` |
| `partners/auctions` | Naveen | `c-auctions.md` | `naveen/documentation.md` |

On any other branch, ask who is working and on which part before you change anything. Older documents say "the owner": that is
Naveen.

1. **Read these first, every session:** that person's brief; `docs/plans/partners-launch/README.md` (dates, rules, what can block
   the launch); `docs/team/common/documentation.md` (where everyone is, what changed for the others); and the newest day in
   their own documentation.
2. **Edit only the files their brief lists.** If the work needs a change in someone else's file, stop. Say whose file it is and
   write the message to send them. Don't make the change yourself, however small.
3. Take one unticked item at a time, and agree how to do it before writing code.
4. **Write the work down every time, without being asked. Never commit work without it.** In the same commit:
   - **Their own documentation:** add to today's entry in the work log: what was done, how it was checked, what was not checked,
     problems, decisions, what is next. If the way something works has changed, correct "How my part works" as well.
   - **The common documentation, only in that person's own section:** what they are on now, what is next, what they wait for,
     and anything the others must know.
   - **Their brief:** tick what is really finished.

   When the person stops for the day with no code to commit, write it all the same: a decision or a new account is work too.
   How to write it, with an example: `docs/team/README.md`.
5. **Before a pull request:** run the checks in the launch README, and say what is next.
6. Nobody works on the Partners website or the TrustDrive site until the test launch is out.
7. Treat this repository as if anyone can read it: no keys, passwords, real phone numbers or dealers' details, in files or in
   commit messages.

## The whole platform
A used-car platform in four applications that share one API (`apps/api`, port 4000): the customer site (`apps/web`, 3000),
**Trust Partners** for dealers (`apps/partners-web`, 3001), the staff **Admin** site (`apps/admin-web`, 3002) and phone apps.
Roadmap order: **dealers first (Partners)**, then buyers and sellers. Launch is passenger cars only.
**15 Dec 2026: Partners launches first and alone** (website, Android app, Inspector app, Admin); the customer site waits.
Only Trust Drive's own cars are auctioned; dealers accept the agreement with a phone code. Earlier plan, now built:
`docs/plans/launch-partners.md`. The long roadmap is `docs/ROADMAP.md`. Phase 0 (a session belongs to one app; per-app cookies;
step-up codes; conflict-of-interest rules) and Phase 1 (separate Partners and Admin websites) are built.

## How Naveen wants to work
- Dealer-facing pages: **very simple, short sentences, English and Tamil, and only a small "Call us" link.** Dealers are
  often not well educated.
- Ask before pushing, opening pull requests or doing anything outward-facing; the person you are working with will say "push"
  when they want it. Nobody pushes straight to `main`: it changes only through pull requests.
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Naveen prefers to look at the running screens themselves; do not drive their browser unless asked.
- Do not stop processes you did not start. Stop your own by process id.

## Decisions already made
- Ramya built number-plate masking and dealer onboarding while Naveen built Phase 0-1. Both were merged (commit `3374674`).
- **Dealer sign-up and onboarding live on the Partners site, not the customer site.** Naveen asked for the teammate's
  pages **copied as designed**: her sign-in/sign-up page is now the Partners front page `/`, and her five onboarding steps
  are at `/partners/onboarding`. Naveen's earlier landing page and a simpler bilingual rebuild were removed on purpose
  (the landing page is in git history before `3374674`).
- Sign-in on Partners sends `app: 'partners'`; the `dealers/signup` route is allowed for Partners only (test in
  `apps/api/src/test/apps.test.ts`). The customer site's `/partners` redirects to the Partners site.
- Plate masking staff review moved to Admin `/ops/plate-masks`.
- Partners dealers: deposit Rs 10,000 and a Rs 4 lakh buying limit (`AUCTION_POLICY.partnersDepositPaise`); 48-hour free
  trial up to Rs 5 lakh, one unfinished win.
- Migrations are applied by file name; the repeated numbers (0035, 0036, 0039, 0040) are fine. Do not rename them.

## State on 17 Dec 2026 (everything below is on `main`)
- Partners launch steps 1-8 of `docs/plans/launch-partners.md` are built: Partners site, Android dealer app (`apps/dealer`),
  Inspector app, Admin, deploy files (`deploy/`), CI (`.github/workflows/ci.yml`).
- So that three people don't clash, the dealer app's screens are in `apps/dealer/src/{signup,home,auctions,shared}/` and its words
  in `packages/partners-kit/src/words/{signup,home,auctions,common}.{en,ta}.ts`. `en.ts` and `ta.ts` only join those files. The
  Partners website uses the same words.
- Admin now shows each dealer's owner name and shop address. Phone numbers are masked; staff with `dealer.manage` can press
  "Show phone number" (audited as `dealer.phone_revealed`). Customer phones on Admin Test drives and Sales are masked and
  only an admin can reveal them (`customer.phone_revealed`).
- Phase 3 (`docs/plans/phase-3.md`, approved 16 Dec 2026) is built as far as possible without a real phone: damage marks and
  OBD codes (seen working on the emulator), phone model on sign-in, photos shrunk before upload, background sync task,
  template-driven tyres, `apps/inspector/eas.json`. **Not checked on a device:** photo size, the background task, the tyre
  list on screen, fault-code add, edit/remove of a mark, a full submit, airplane mode. The old inspector web page
  (`apps/admin-web/src/app/inspector`) is kept on purpose until the field pilot proves the app.
- Phase 4 (customer website, `docs/plans/phase-4.md`, approved 16 Dec 2026: English only, old dealer pages redirect) is built:
  Buy/Sell switch, tabs per mode, Saved, Bookings, My vehicles, Offers, filters from `/v1/cars/filters`. On 17 Dec Jency's new
  design for its first, buy and sell pages was merged (`59bc6b8`). The browser test `e2e/tests/seller-and-modes.spec.ts` still
  expects the old first page: update it when work on this site starts again. Next roadmap phase: 5 (TrustDrive Android app);
  it needs its own plan approved first.

## Open items (in rough priority)
1. Inspector app (Phase 3 leftovers, now in Jency's brief): run it on a real Android phone (or finish the emulator checks), a
   signed EAS build (needs Naveen's Expo account and a real API address in `eas.json`), then the field pilot with two inspectors.
2. Accounts, keys, hosting and who gets each of them: `docs/plans/partners-launch/README.md`. The Google Play account comes
   after the test launch.
3. `HELP_PHONE` in `packages/partners-kit/src/help.ts` is a placeholder number.
4. A Tamil speaker should check all Tamil wording, above all `packages/partners-kit/src/words/signup.ta.ts`.
5. The dealer agreement needs a lawyer. It is signed with a phone code; there is no Aadhaar check. The dealer phone app
   (`apps/dealer`) was never run on a real phone and is not in the pnpm workspace.
6. All 314 API tests passed on 17 Dec 2026. On a slow computer two load tests in `load-live.test.ts` can go
   over their 300 ms limit; on GitHub that limit is looser. The browser tests (`e2e/`) run on a developer's computer only, not in CI.
7. Cleanup after sessions: my emulator, Metro, test API (4100) and test database `trust_drive_e2e` must be stopped/dropped.

## Useful facts
- `pnpm typecheck` and `pnpm test` pass on this commit. The local `.env` needs `WEB_ORIGINS` listing all three sites, or
  uploads from Partners are blocked by the browser.
- OTP codes show on screen in development (`OTP_DEV_ECHO=true`). Any 10-digit number works for a test dealer.
- Staff need a login made with `pnpm db:seed-staff` (see the resume notes).
