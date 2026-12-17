# Phase 5: TrustDrive app (customer Android app), plan

**Status: DRAFT, waiting for the owner's approval. No code is written for it.** Written 16 Dec 2026.
Roadmap section 10, Phase 5. Partners launches first and alone, so this does not block the dealer launch.

## Done when (from the roadmap)
A buyer reserves a car and a seller submits a car on the app.

## What is there to build on
- The customer website now has Buy and Sell modes (Phase 4): the same screens, rules and API calls the app needs.
- Two apps already exist in Expo SDK 58: the dealer app (`apps/dealer`) and the Inspector app (`apps/inspector`). Each has its own
  copy of the server connection, sign-in storage, colours and buttons (about 95 + 94 lines of `api.ts`, 219 + 97 of `ui.tsx`).
- Push alerts (`apps/dealer/src/home/push.ts`) and the phone table `identity.user_devices` already exist on the server.
- Neither phone app has run on a real phone yet (Phase 3 and the Partners launch still wait for one).

## Steps
| Step | Work | Check |
|---|---|---|
| 1 | **Shared mobile kit** `packages/mobile-kit`: server connection, secure sign-in storage, colours, buttons, photo upload, alerts. The dealer and Inspector apps switch to it. | The two existing apps still type-check and bundle; no copied code left |
| 2 | **New app shell** `apps/customer` (Expo): sign-in with a phone code, the "Buy or Sell?" first screen, tabs per mode as on the website | App bundles; the mode survives a restart |
| 3 | **Buy:** search with the filters from `/v1/cars/filters`, car page with the report, wishlist (Saved), reserve and pay, test-drive booking, Bookings | A test buyer reserves a car in the emulator |
| 4 | **Sell:** sell to Trust Drive (offer form), list with TrustDrive (20 photos with the phone camera, uploads that resume), My vehicles, Offers with the accept code | A test seller submits both ways in the emulator |
| 5 | **Alerts on the phone:** price drop, reservation hold ending, offer received, inspection booked; tapping one opens the screen | An alert arrives with the app closed |
| 6 | **Money statement for sellers** (payout and RC transfer status) and invoices | Statement matches the website |
| 7 | **Release setup:** `eas.json`, name, icon, Play listing text; a signed build needs the owner's accounts | Build profile checked in |

## Needs from the owner
- Approve the plan or change it.
- Language: the website is English only. Does the app need Tamil for buyers and sellers? (Plan assumes English only.)
- An Android phone, the owner's Expo account and a Google Play developer account for step 7 (and for the Phase 3 build).
- Payments: live Razorpay keys, and for push, the Firebase `google-services.json`. Until then everything runs in test mode.

## Not in this phase
iOS, the Admin Android app, other vehicle categories, dealer features (those stay in the Partners app).
