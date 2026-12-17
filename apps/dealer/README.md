# Trust Partners, the dealer app (Expo)

The same steps, words and rules as the Partners website, on an Android phone, in English and Tamil. The words, the
next-step card, the quick bids and the date formats come from `packages/partners-kit`, which the website uses too; a test
there fails if a word is typed straight into a screen.

**What it does**
- Sign in or sign up with a phone code. The sign-in is kept in the phone's secure storage.
- The five joining steps with the phone's camera and location, then the agreement, signed with a phone code.
- Home: the one thing to do next, the dealer's numbers, cars to finish, invoices and RC transfers.
- Auctions: six lists, filters, live prices, quick bids, own amount, auto-bid, secret bids and price offers.
- A won car from confirming to delivery, with claims and online payment. Money: deposit, statement and refund.
- Alerts on the phone; tapping one opens the car, the invoice or the message it is about.

Not in the app: the fixed-price trade pages (switched off for launch) and printing an invoice (use the website).

**Where things are:** `src/signup/`, `src/home/` and `src/auctions/` hold the screens, and `src/shared/` holds what they all use.
During the test launch each folder has one owner: [docs/plans/partners-launch](../../docs/plans/partners-launch/README.md).

## Run it

It is not part of the pnpm workspace, but it uses the workspace's code, so install both:

```bash
pnpm install          # in the top folder, for the shared types
cd apps/dealer
npm install
EXPO_PUBLIC_API_URL=http://<your-computer-LAN-IP>:4000 npx expo start
```

Step by step on a real phone, with the Windows (PowerShell) command: [docs/RESUME-ON-ANOTHER-MACHINE.md](../../docs/RESUME-ON-ANOTHER-MACHINE.md#3-run-the-dealer-app-on-your-phone).

Scan the QR code with Expo Go, or press `a` for an Android emulator (there the default address is
`http://10.0.2.2:4000`). Codes show on the screen while the API has `OTP_DEV_ECHO=true`, and payments are simulated until
the API has Razorpay keys.

Check it with `npx tsc --noEmit` and `npx expo export --platform android`.

## Alerts

Alerts do not work in Expo Go. They need a build of our own with the Firebase project's `google-services.json` in this
folder (package `com.trustdrive.partners`), and `PUSH_DRIVER=fcm` with `FCM_SERVICE_ACCOUNT` on the API. Without the file
the app still builds, and the Account page says that alerts do not work on this phone yet.

## Build for phones

With an Expo account (`npx eas-cli login`), and the API's public https address set as `EXPO_PUBLIC_API_URL` for the
`preview` and `production` environments on expo.dev:

```bash
npx eas-cli build --platform android --profile preview      # an APK to install on test phones
npx eas-cli build --platform android --profile production   # the bundle for the Play Store
```

The address must be https: Android does not let a finished app use plain http.

**Status (15 Dec 2026):** type-checked and bundled for Android. Not yet run on a phone, and alerts and Razorpay have not
been tried with the real services.
