# Jency's documentation: Sign-up

What was done on sign-up, day by day, and how it works. Only Jency's sessions write here.

What to do: [brief](../../plans/partners-launch/a-signup-jency.md) · Everyone: [common documentation](../common/documentation.md) ·
How to write: [README](../README.md#how-to-write-it)

## Work log
One entry a day, newest on top.

### 18 Dec 2026
- **Done:** set up. Branch `partners/signup` from `main`, packages installed, database updated, servers running, and the
  dealer app open on my phone in Expo Go
- **Done:** a new look for the sign-in screen (`signup/Join.tsx`): a car photo banner, "Hello, Partner" with a lime line, four
  small cards (live auctions with a breathing LIVE dot, full report, bid from your phone, free trial), a floating white card
  with a sliding Sign in / Sign up switch, "Call us" as a pill, and three trust lines. Only the look changed: sending and
  checking the code, joining and the saved number work as before
- **Done:** the company logo (car outline, TRUST DRIVE, tick) at the top of the sign-in screen, in a copy with white letters
  (`signup/images/logo-light.png`) so it shows on the dark photo. Only on this screen: the shared text logo elsewhere is
  unchanged. Seen on my iPhone
- **Done, on the separate branch `partners/signup-web-look`:** the same look and logo on the Partners website sign-in page
  (`apps/partners-web/src/app/page.tsx`, with `public/images/auth/`). Looks only: every handler, field, tab and route is as
  before, and no new package (CSS motion, the heading font from `next/font`). The page is Ramya's and the website is frozen,
  so it waits for her review. Checked in a browser at desktop and phone width, English and Tamil; typecheck and tests pass
- **Done, also on `partners/signup-web-look`:** Admin sign-in (`apps/admin-web/src/app/login/page.tsx`) drawn as a staff pass
  on a lanyard over the car yard, around the shared sign-in form, which is unchanged. Admin home (`ops/page.tsx`): a green
  welcome band and bigger tiles with icons; counts, links and permissions as before. The company logo now shows in Admin's
  header, because `apps/admin-web/public/brand/trust-drive-logo.png` was added (the shared logo looks for that file).
  Checked signed in, at desktop and phone width; Admin typecheck passes
- **Found:** with only `super_admin`, Admin home shows 3 tiles and the menu 2 groups, because of what that role may open
- **New words:** `join.live` and `join.trust` in `signup.en.ts` and `signup.ta.ts`
- **New files:** `signup/images/`: the banner photo (CC0, 57 KB), five icons and `CREDITS.txt`
- **Checked:** on my iPhone in Expo Go; the words tests (66), the Partners tests, `npx tsc --noEmit` and
  `npx expo export --platform android` in `apps/dealer`
- **Not checked:** on an Android phone; on a weak signal; with "reduce motion" on (the screen should then appear without
  moving); the Tamil of the new words by a Tamil speaker
- **Decided:** no "200-point inspection" line: the real checklist has 26 points, so the strip says "Every car checked by our
  team". One photo, not a slideshow, to keep the app small on slow data. No new packages: the shade is in the photo, and the
  font is the phone's own, so Tamil stays safe
- **Problem:** the phone could not reach the computer. Fixed on my computer: the Wi-Fi set to Private, Node.js allowed
  through the firewall (also check K7 Total Security), and Expo Go allowed under Local Network on the iPhone
- **Not started:** MSG91 and DLT. The company documents are still needed from Naveen
- **Next:** MSG91 and DLT; the Inspector app on a phone; send this screen to Naveen and Ramya as my sketch

### 17 Dec 2026
- **Starting point:** every sign-up screen exists and works with the server, in English and Tamil
- **Not checked:** none of them has run on a real phone yet
- **Next:** the MSG91 account and the DLT registration, then the project on my computer and the app on my phone

## How my part works

| Screen, in `apps/dealer/src/signup/` | What it does | Server routes, after `/v1` |
|---|---|---|
| `Join` | Sign in, or join with a phone number, name and city. Both are confirmed with a code. The photo and icons are in `signup/images/` | `/auth/otp/request`, `/auth/otp/verify`, `/dealers/signup` |
| `Onboarding` | The five joining steps and the free trial. Each step saves by itself, so the dealer can stop and come back | `/dealer/onboarding`, and after it: `/business`, `/photos`, `/kyc`, `/deposit/later`, `/documents`, `/trial` |
| `Agreement` | The dealer reads the agreement and signs it with a code | `/dealer/onboarding/agreement`, `/dealer/onboarding/esign`, `/dealer/onboarding/esign/verify` |
| `PhotoSlot`, `CaptureModal`, `upload.ts` | One photo: take it, send it at once, and send it again if that fails | `/media/upload-slots`, `/media/<id>/complete` |

**Good to know**
- A code works for 5 minutes and allows 5 wrong tries. A new one can be asked for after 30 seconds, 5 times an hour and 10
  times a day for each number. These limits are in `apps/api/src/identity/otp.service.ts`.
- Step 4 (deposit) opens the payment window with Ramya's `usePay`.
- Staff approve dealers in Admin → Dealers, new cars in Admin → New cars, and number-plate photos in Admin → Plate masking.
