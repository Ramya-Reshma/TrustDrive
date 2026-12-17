# Ramya: Home and money

**Branch:** `partners/home` · **Dates and rules:** [README.md](README.md) · **Database change numbers:** 0060 to 0069

## Goal
The dealer opens the app and sees the one thing to do next. Their money is right, paying works, and the phone tells them when
they are outbid. You also own the shared look that all three of you build on.

## Already decided
- Home shows **one** next step with one large button, then the dealer's numbers.
- The deposit is refundable. Razorpay takes the payment, with **test keys first**, so no real money moves.
- No seller is paid in this launch.
- Alerts never show a registration number, a phone number or an amount, because they appear on a locked screen.

## My files

| What | Where |
|---|---|
| Screens | `apps/dealer/src/home/`: `Home`, `Money`, `pay`, `Invoice`, `RcTransfers`, `Messages`, `Account`, `PhoneAlerts`, `push.ts` |
| Shared look and tools | `apps/dealer/src/shared/` (`ui`, `bits`, `nav`, `i18n`, `api`), `apps/dealer/App.tsx`, `apps/dealer/app.json`, `apps/dealer/package.json` |
| Words | In `packages/partners-kit/src/words/`: `home.en.ts`, `home.ta.ts`, `common.en.ts`, `common.ta.ts` |
| Small rules | In `packages/partners-kit/src/`: `next-step.ts`, `typed-day.ts`, `format.ts`, `links.ts`, `language.ts` |
| Server | In `apps/api/src/`: `dealer/wallet.service.ts`, `dealer/dealer.module.ts`, `notify/`, `commerce/`, `finance/`, `vehicle/rto.service.ts`, `config/env.ts`; also `.env.example` |
| Shared types | In `packages/contracts/src/`: `notifications.ts`, `rto.ts`, `commerce.ts`, `index.ts` |
| Admin pages (fix only what blocks the test) | Deposits (on the Dealers page, which is Jency's: tell them first), `apps/admin-web/src/app/ops/finance` |
| Server tests | `auction-wallet`, `push`, `notifications`, `rto`, `payouts`, `commerce` |
| Documentation | [My documentation](../../team/ramya/documentation.md), my section in the [common documentation](../../team/common/documentation.md), and the ticks in this brief |
| **Everything no brief lists** | Yours too: the others ask you before touching it |

**Not mine. Ask first:**
- Jency: sign-up, the joining steps, `PhotoSlot`.
- Naveen: auctions, `AuctionCard` (Home shows it), and the wallet types (they are in `contracts/src/auction-v2.ts`).

**Others use these, so ask before changing what goes in or comes out:** `usePay` (the deposit step and the won-car page), and
everything in `shared/`.

## Accounts to set up
1. **Razorpay test keys:** the key id, the key secret and a webhook secret. The webhook address is
   `https://<server>/v1/webhooks/razorpay`, with the events `payment.captured` and `order.paid`. Naveen gives you access.
2. **RazorpayX test keys.** The test server won't start without them. If you can't get them by 23 Dec, add an "off" setting
   instead (`config/env.ts` and `finance/payout-provider.ts`).
3. **Firebase project** with an Android app named `com.trustdrive.partners`. It gives you two files:
   - `google-services.json`: put it in `apps/dealer/` and commit it. It ships inside the app, and
     [Google says it may be checked in](https://firebase.google.com/docs/projects/api-keys).
   - The **service account key**: a real secret. Never commit or post it. Git ignores its usual name
     (`…-firebase-adminsdk-….json`), so don't rename the file. The server uses it as `FCM_SERVICE_ACCOUNT`.

Give Naveen the keys privately, by 23 Dec.

## Checklist

### 18-19 Dec: the design kit comes first
- [ ] Razorpay, RazorpayX and Firebase accounts started
- [ ] The project runs on my computer and the dealer app opens on my phone ([setup guide](../../RESUME-ON-ANOTHER-MACHINE.md))
- [ ] The three of us agreed sketches of the code screen, Home and live bidding
- [ ] **New look in `shared/ui.tsx`, merged by the end of 19 Dec.** Jency and Naveen build on it from 20 Dec
  - Keep the names and inputs of `Button`, `Card`, `Banner`, `Chip`, `Field`, `Input`, `Select`, `Checkbox`, `Line` and
    `Screen`, so every screen gets the new look without being touched
  - Buttons at least 48 high, main text at least 16, readable in sunlight, and room for longer Tamil words

### 20-22 Dec: Home
- [ ] Next-step card: one look for each case (confirm, check, pay, offer, finish joining, waiting, deposit, overdue, stopped)
- [ ] The dealer's numbers, shortcuts, cars to finish, live cars
- [ ] The bottom menu in `App.tsx`. Its icons are plain text signs today

### 23-25 Dec: money
- [ ] Money page: deposit, add money, every change, ask for it back
- [ ] The real Razorpay window with test keys: deposit, adding money, and paying for a won car
- [ ] Money is added **once**, also when the dealer presses twice, closes the window or loses the signal
- [ ] Keys given to Naveen (by 23 Dec)

### 26-27 Dec: account and alerts
- [ ] Messages and account pages
- [ ] "You are outbid" arrives with the app closed, and tapping it opens the right car. This needs Naveen's APK (25 Dec):
      Expo Go can't show alerts
  - If the SMS approval is late, nobody can sign in on the test server. Then make a build on your own computer instead: phone on
    USB, Android Studio installed, `npx expo run:android` in `apps/dealer`, with your own API and `PUSH_DRIVER=fcm`
- [ ] Every Home and Money screen read once in Tamil on a phone

### 28 Dec: feature stop
- [ ] Everything merged
- [ ] New look for invoices and RC transfers, if there is time. They are the first to be skipped

## Finished means
Home always shows the right next step. A Razorpay test payment is added to the deposit once, even if pressed twice. An "outbid"
alert arrives with the app closed.

## How to test
- **A dealer who can already bid and has a deposit:** run the auction simulator
  ([how](../../RESUME-ON-ANOTHER-MACHINE.md#test-data)). It prints phone numbers you can sign in with.
- **Payments without Razorpay:** with `PAYMENT_PROVIDER=simulated` (the default), every payment succeeds at once.
- **Payments with Razorpay:** set these in your own `.env` and restart the API: `PAYMENT_PROVIDER=razorpay`,
  `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`.
- **Server tests:** `pnpm --filter @trust-drive/api run test auction-wallet push notifications rto`
- **Before a pull request:** the checks in [README.md](README.md#checks-before-every-pull-request).
