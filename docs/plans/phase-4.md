# Phase 4: TrustDrive website (customer site), plan

**Status: APPROVED by the owner on 16 Dec 2026, with the defaults below.** Written 16 Dec 2026.

Decisions: customer pages stay **English only**. The old `/dealer` pages on the customer site become **redirects** to Partners
(the API's alert links and the Account link are changed first); the redirects are removed later, not now.
Roadmap section 3 and section 10 describe it. Partners launches first and alone (`launch-partners.md`), so this phase
does not block the dealer launch.

## Done when (from the roadmap)
A buyer reserves a car and a seller submits a car on a phone browser, and the end-to-end tests pass.

## What is there today (`apps/web`, port 3000)
One shared bottom bar (Home, Buy, Sell, Account) and these pages: home, `/buy` (search), `/cars/[slug]`,
`/reservations/[id]`, `/sell`, `/sell/listing`, `/my-submissions/[id]`, `/my-listings/[id]`, `/offers/[id]`, `/invoices/[id]`,
`/notifications`, `/account`, login. Saved searches exist as a component. Buy and Sell are mixed in one bar, and a first-time
visitor is never asked which one they want. The old dealer pages under `/dealer` and the `/partners` redirect are leftovers.

## What changes
1. **First question "Buy or Sell?"** on first visit, remembered on the phone, one tap to switch (a switch in the top bar).
2. **Buy mode tabs:** Home, Search, Saved, Bookings, Account. New pages: Saved (wishlist and saved searches together) and
   Bookings (reservations, test drives, invoices in one list with their status).
3. **Sell mode tabs:** My vehicles, Sell, Offers, Account. New "My vehicles" page: every submission and listing with its
   stage (inspection booked, inspected, offer, listed, payout, RC transfer).
4. **Both selling forms explained** in plain words on the Sell tab: "Sell to Trust Drive" (get an offer) and "List with
   TrustDrive" (20 photos, then a verified listing at an agreed price), with what each one means for money and time.
5. **Filters from configuration:** the Search filters (make, price, fuel, body type, owners and so on) come from the API's
   category configuration instead of being written in the page. Only Cars is enabled, so no category choice is shown.
6. **Clean up:** change the API's `/dealer/...` alert links to the Partners addresses, remove the Account link, and turn each old
   `/dealer/...` page into a redirect to the matching Partners page (checked with a search and the e2e tests).
7. **End-to-end tests:** a browser test of "buyer reserves" and "seller submits" on a phone-sized screen (the `e2e/` setup).

## Steps
| Step | Work | Check |
|---|---|---|
| 1 | Buy/Sell first screen, remembered mode, mode switch, mode-specific tab bars | Mode survives a reload; wrong-mode pages still open by link |
| 2 | Buy: Saved and Bookings pages | A reserved car and a test drive show in Bookings |
| 3 | Sell: My vehicles with stages; explanation of the two forms | Each of a seller's cars shows the right stage |
| 4 | Filters from configuration | Changing the configuration changes the filters |
| 5 | Alert links to Partners; old dealer pages redirect | Typecheck, unit tests and e2e pass |
| 6 | Browser tests for reserve and submit; phone-size review | Both journeys pass in the e2e run |

## Needs from the owner
- Approve this plan or change it.
- Whether customer pages need Tamil (the roadmap requires Tamil on Partners only; this plan assumes English only).
- Confirm that no dealer still uses the old `/dealer` pages on the customer site before they are removed.

## Not in this phase
The TrustDrive Android app (Phase 5), the Admin redesign (Phase 6), other vehicle categories, real payments setup.

## Progress log
- **16 Dec 2026, step 1 built.** First-visit "What would you like to do?" (Buy a car / Sell a car) on the home page, remembered in
  the browser (`td-mode`); a Buy | Sell switch in the top bar; tab bars per mode (`apps/web/src/lib/mode.ts`, 6 unit tests pass).
  A page that belongs to one mode decides the tabs, so links into either mode still work. The site returns 200 on `/`, `/buy`,
  `/sell`. Not yet looked at in a browser by me (you prefer to look yourself). Saved, Bookings and My vehicles tabs are
  added with steps 2 and 3.
- **16 Dec 2026, steps 2 and 3 built.** Buy: new `/saved` (saved cars and saved searches) and `/bookings` (reservations, test
  drives, invoices with status). Sell: new `/my-vehicles` (listed with TrustDrive, live listings, sell-to-Trust-Drive requests,
  dealer bids, each with its status) and `/offers`; the Sell page now explains the two ways to sell in plain words. All pages
  return 200 on the dev server; the type-check passes. The Account page still shows the same lists (left alone for now).
  Not yet checked: pages with real data in a browser.
- **16 Dec 2026, steps 4, 5 and 6 built.** Step 4: the Buy filters (fuel, gearbox, budget, sort, makes) come from the API
  (`GET /v1/cars/filters`, settings in `packages/domain/src/categories.ts`, makes from the catalogue); the page falls back to the
  passenger defaults while it loads. Step 5: the old `/dealer` pages on the customer site are deleted and `/dealer/...` now
  redirects to Partners, which already moves old addresses on (`/dealer/won/abc` ends at `/won/abc`). **Changed from the plan:**
  the API's alert links stay as `/dealer/...`, because the dealer phone app reads them (`placeOf`) and Partners redirects them;
  changing them would risk the phone app. The Account link now goes to `/partners`. Step 6: browser test
  `e2e/tests/seller-and-modes.spec.ts` (new visitor chooses Sell, submits a car, sees it in My vehicles, switches to Buy,
  Saved and Bookings open, old dealer address redirects) passes, and `buyer-reserves` still passes. Type-check clean, 6 web
  unit tests and 3 new API filter tests pass.
- **Not done / for the owner to look at:** the pages have been seen only through tests and one screenshot; the Account page still
  repeats the lists that now have their own tabs; the Next.js dev indicator covers the first tab in development only.

