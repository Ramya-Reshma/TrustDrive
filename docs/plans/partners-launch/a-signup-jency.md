# Jency: Sign-up

**Branch:** `partners/signup` · **Dates and rules:** [README.md](README.md) · **Database change numbers:** 0050 to 0059

## Goal
A new dealer opens the app on a real phone, gets a real SMS code, finishes every step and signs. Staff approve them in Admin.

## Already decided
- Phone codes only. **No Aadhaar check and no Aadhaar code.** Dealers upload photos of their Aadhaar and PAN; staff look at
  them in Admin.
- The agreement is signed with a phone code (`ESIGN_PROVIDER=phone_otp`).
- The deposit is ₹10,000 and refundable. The dealer can choose "pay later".
- The free trial lasts 48 hours, up to ₹5 lakh, with one unfinished win.

## My files

| What | Where |
|---|---|
| Screens | `apps/dealer/src/signup/`: `Join` (phone number, code, sign-up), `Onboarding` (five steps, waiting, rejected), `Agreement`, `PhotoSlot`, `CaptureModal`, `upload.ts` |
| Words | In `packages/partners-kit/src/words/`: `signup.en.ts`, `signup.ta.ts` |
| Small rules | In `packages/partners-kit/src/`: `onboarding.ts`, `apply.ts` |
| Server | In `apps/api/src/`: `identity/`, `dealer/onboarding/`, `dealer/dealers.service.ts`, `intake/`, `inspection/`, `plate-masking/` |
| Shared types | In `packages/contracts/src/`: `dealer-onboarding.ts`, `intake.ts`, `inspection.ts` |
| Inspector app | `apps/inspector/` |
| Admin pages (fix only what blocks the test) | In `apps/admin-web/src/app/ops/`: `dealers`, `new-cars`, `plate-masks`, `devices` |
| Server tests | `auth`, `dealer-onboarding`, `agreement-otp`, `msg91-sender`, `intake`, `plate-mask`, `plate-mask-flow`, `plate-photo-hold` |
| Documentation | [My documentation](../../team/jency/documentation.md), my section in the [common documentation](../../team/common/documentation.md), and the ticks in this brief |

**Not mine. Ask first:**
- Ramya: buttons, colours and the language switch (`shared/`), the payment window (`home/pay.tsx`), the error sentences such
  as "Wrong code" (`words/common.*`), the sign-in types (`contracts/src/index.ts`), any new package.
- Naveen: everything about auctions, and the test server.

**Others use these, so ask before changing what goes in or comes out:** `PhotoSlot` (the won-car page uses it), `canBid` and
`hoursLeft` in `onboarding.ts` (Home uses them).

## Accounts to set up
**MSG91 with DLT approval, today.** In India every business SMS needs an approved text, and approval can take days.
1. Open a paid MSG91 account.
2. Register the company on DLT. Ask Naveen for the company documents.
3. Get one **code template** approved, with `##OTP##` where the code goes. The app needs nothing else for the test launch:
   other messages reach dealers inside the app and as phone alerts.
4. Give Naveen the MSG91 key and the template id privately, by 23 Dec. The test server won't start without them.

More detail: [real-verification.md](../real-verification.md).

## Checklist

### 18-19 Dec: set up
- [ ] MSG91 account opened and DLT registration sent. Date sent: ______
- [x] The project runs on my computer and the dealer app opens on my phone ([setup guide](../../RESUME-ON-ANOTHER-MACHINE.md))
- [ ] The Inspector app runs on my phone. I added one car with photos, and it was approved in Admin ([steps below](#how-to-test))
- [ ] The three of us agreed a sketch of the code screen

### 20-22 Dec: first screens
- [ ] Choose the language, then enter the phone number
- [ ] Code screen, with a **"Send the code again"** button. It is missing today: the dealer has to press "change number". The
      server already says how many seconds to wait (`resend_after_seconds`)
- [ ] Sign-up: first name, last name, state, city
- [ ] A clear message for each of these: wrong code, code older than 5 minutes, 5 wrong tries, too many codes asked for (5 an
      hour, 10 a day), no internet

### 23-25 Dec: the five joining steps
- [ ] Step 1, shop details. Today the address and PIN come back empty when the dealer opens this step again
- [ ] Step 2, selfie and shop photo, with location. It must also work when the dealer refuses location
- [ ] Step 3, Aadhaar and PAN photos
- [ ] Step 4, deposit. The screen is mine; the payment itself is Ramya's `usePay`
- [ ] Step 5, GST certificate and cancelled cheque
- [ ] Every photo tested on a real phone and on a weak signal. Photos go up at full camera size today; the Inspector app makes
      them smaller first
- [ ] MSG91 key and template id given to Naveen (by 23 Dec)

### 26-27 Dec: agreement and real SMS
- [ ] Agreement: read, tick, code, signed
- [ ] "Waiting for approval" and "rejected" screens
- [ ] A real SMS code arrives on a real phone (`SMS_DRIVER=msg91`)
- [ ] **If DLT is not approved by 27 Dec, tell Naveen that day.** The dealer test then moves
- [ ] Every sign-up screen read once in Tamil on a phone

### 28 Dec: feature stop
- [ ] Everything merged
- [ ] 5-10 real cars added in the Inspector app and approved, with their photos

## Finished means
On a real phone, a new dealer gets a real SMS, completes all the steps and signs, and staff approve them in Admin. A wrong
code, an old code, asking again and no internet each show a clear message.

## How to test
- **Sign up:** use any 10-digit number. On your own computer the code shows on the screen (`OTP_DEV_ECHO=true`).
- **Many tries:** one internet address can ask for 20 codes an hour. For testing, set `OTP_MAX_PER_IP_PER_HOUR=200` in your
  own `.env` and restart the API.
- **Approve a dealer:** Admin (http://localhost:3002) → Dealers → open the dealer → check each paper → Activate.
- **Add a car:**
  1. Run the Inspector app ([how](../../../apps/inspector/README.md)) and sign in as an inspector.
  2. Admin → Phones: approve that phone.
  3. In the app, add a car with photos.
  4. Admin → New cars: approve it. The inspector who added the car can't approve it.
  5. Admin → Plate masking: approve the photos. Until then dealers don't see the outside photos.
- **Server tests:** `pnpm --filter @trust-drive/api run test auth dealer-onboarding agreement-otp msg91-sender intake`
- **Before a pull request:** the checks in [README.md](README.md#checks-before-every-pull-request).
