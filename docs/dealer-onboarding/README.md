# Dealer onboarding (Trust Drive Partners)

How a used-car dealer joins Trust Drive. Same pattern as the large dealer networks: a short sign-up on
the website, then everything else in the **Trust Drive Partners** mobile app (`apps/dealer`).

Until the app is published, the same steps also work in the browser, at `/partners/onboarding` on the Trust Partners site
(`apps/partners-web`, port 3001; the sign-up and onboarding pages are in English only for now)
("Continue onboarding on the web" on the sign-up page). There the shop-photo location is optional,
because laptops often cannot share it; the back office shows "Shop photo location not shared".

## The flow

| Where | Step | API |
| --- | --- | --- |
| Partners `/` | Mobile number, first and last name, state, city → phone OTP | `POST /v1/auth/otp/*`, `POST /v1/dealers/signup` |
| Partners `/` | "Verification complete" and a QR code for the app (`DEALER_APP_URL`) | `GET /v1/public/dealer-app` |
| App | Sign in with the same mobile number | `POST /v1/auth/otp/*` (client `mobile`) |
| App, 1/5 | Business information: business name, GSTIN, address, PIN, cities you buy in | `POST /v1/dealer/onboarding/business` |
| App, 2/5 | Owner's selfie (front camera, oval guide) and place-of-business photo (location recorded) | `POST /v1/dealer/onboarding/photos` |
| App, 3/5 | Aadhaar front and back, PAN card photo and PAN number | `POST /v1/dealer/onboarding/kyc` |
| App, 4/5 | Security deposit ₹10,000 (refundable), or "I'll pay later" | `POST /v1/dealer/wallet/top-up`, `POST /v1/dealer/onboarding/deposit/later` |
| App, 5/5 | Business documents: GST certificate, cancelled cheque, trade licence (optional) | `POST /v1/dealer/onboarding/documents` |
| App | Read the dealer agreement, sign with Aadhaar eSign (Aadhaar/VID + consent → OTP) | `GET /v1/dealer/onboarding/agreement`, `POST /v1/dealer/onboarding/esign`, `POST /v1/dealer/onboarding/esign/verify` |
| App | "All done": the signature submits the dealer for review (status `applied`) | (automatic) |
| Back office `/ops/dealers` | Verify every file (two-person rule), see the shop-photo location and the signed PDF, then Activate | existing ops endpoints |

Dealer status: `onboarding` (signed up) → `applied` (signed, under review) → `active` / `rejected`.
Dealers who applied through the old web form keep starting at `applied`.

## Free trial (48 hours)

"Explore app via free trial" starts a one-time 48-hour trial (`POST /v1/dealer/onboarding/trial`), while
onboarding or under review. During the trial the dealer can bid **without a deposit** within
`DEALER_TRIAL_POLICY` (`packages/domain/src/auction.ts`): ₹5 lakh of leading bids and unpaid wins in total,
and one unfinished win at most. Starting the trial invites the dealer to auctions already scheduled or live in
their cities (outbox event `dealer.trial_started`, same integrity screening as at scheduling). When the trial
ends, bidding needs activation and the deposit.

## Rules and settings

- **Deposit:** `DEALER_DEPOSIT_PAISE` (default 1000000 = ₹10,000) for new dealers. Dealers created before keep
  the amount stored on their profile.
- **Activation** of an app-onboarded dealer needs the GST certificate, PAN card, cancelled cheque, owner's selfie,
  shop photo and Aadhaar front/back verified, and the agreement signed.
- **Aadhaar:** the number goes to the eSign provider only. Trust Drive stores the last four digits; the test
  checks that the full number is in no table and no audit entry. PAN: last four characters only.
- **eSign provider:** `ESIGN_PROVIDER=simulated` for development (OTP `123456`, shown in the app in dev mode);
  refused in production. A real provider (Signzy, Protean, Digio, ...) implements `EsignProvider` in
  `apps/api/src/dealer/onboarding/esign.ts`.
- **Signed agreement:** a PDF with the eSign stamp on every page, stored as a private, restricted dealer document.
  The text (`agreement.ts`, version `TD-DA-2026-12`) is Trust Drive's own draft: **have counsel review it before launch**.
- **UPI deposit in the app:** works with the simulated payment provider. With Razorpay the app asks the dealer to pay
  by bank transfer for now (finance records it); an in-app Razorpay checkout needs a native SDK and a development build.

## Database

Migration `0036_dealer_onboarding.sql` (status `onboarding`, `trial_ends_at`, new document types,
`identity.dealer_onboarding`, `identity.dealer_esign_requests`). The hand-written undo file
`migrations-down/0036_dealer_onboarding.down.sql` is never run automatically; it is tested inside a rolled-back
transaction in `dealer-onboarding.test.ts`.

## Not done yet

- The app has not been run on a phone or emulator yet (it type-checks and bundles for Android).
- Reading the Aadhaar number from the photo (OCR) is not built; the dealer's Aadhaar number is entered only for eSign.
- Real eSign and in-app UPI need provider accounts.
