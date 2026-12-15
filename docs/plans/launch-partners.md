# Plan: launch Trust Drive Partners first

Decided with the owner on 15 Dec 2026. This replaces the order in the roadmap for now: **dealers (Partners) launch first,
the customer site (TrustDrive) waits.**

## What launches
| Part | Who uses it | State on 15 Dec 2026 |
|---|---|---|
| Partners website (`apps/partners-web`) | Dealers | Built, English and Tamil, browser-tested |
| Partners Android app (`apps/dealer`) | Dealers | Needs Tamil, won cars, wallet and phone alerts; never run on a phone |
| Inspector app (`apps/inspector`) | Inspectors | Needs a simple "add a car" flow (below) |
| Admin website (`apps/admin-web`) | Office staff | Built |
| Customer site (`apps/web`) | Buyers, sellers | **Not launched.** Its address only sends dealers to Partners |

## Decisions
1. **Only Trust Drive's own cars are auctioned.** The office accepts the top bid; the dealer pays Trust Drive, online
   (Razorpay) or by bank transfer. Sellers' cars come later with the customer site.
2. **Website and Android app both at launch.**
3. **Agreement accepted with a one-time code** sent to the dealer's registered number (`ESIGN_PROVIDER=phone_otp`).
   The PDF records the time and the last four digits of the number. A lawyer must approve the text and this way of
   signing. Aadhaar eSign can be switched on later (`simulated` today; a real provider needs a contract).
4. **Razorpay** is the payment gateway (account exists). SMS codes need MSG91 with DLT approval; hosting is still to choose.

## Steps
1. Real Razorpay window on the Partners website: deposit at joining, wallet top-up, paying for a won car. *Done.*
2. Agreement by phone code. *Done.*
3. Inspector adds a car: registration, make, model, year, km, fuel, city, photos, short condition notes and a price
   idea. The car becomes Trust Drive stock waiting for office approval; the office sets the reserve and starts the
   auction from Admin. Photos go through plate masking and human approval as today.
4. Inspector app: sign-in, "My cars", the add-car screens (works with a weak network), status of each car.
5. Partners Android app: shared English and Tamil words with the website, won cars, wallet, alerts on the phone.
6. Phone alerts (Firebase) and SMS/WhatsApp through MSG91; until then messages show in the app and on the website.
7. Deploy files for the Partners and Admin websites (only the customer site has one today).
8. Full tests, browser tests and the launch checklist in `docs/runbook.md`.

## Needs from the owner
- MSG91 account with DLT templates (sign-in codes), a server or cloud account, and the web addresses.
- Razorpay keys (test keys first) and the webhook secret.
- A Firebase project for phone alerts, an Expo account for app builds, a Google Play developer account.
- A lawyer's approval of the dealer agreement and of signing by phone code.
- The real help-line number (`packages/partners-kit/src/help.ts`).
