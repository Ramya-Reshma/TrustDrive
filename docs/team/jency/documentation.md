# Jency's documentation: Sign-up

What was done on sign-up, day by day, and how it works. Only Jency's sessions write here.

What to do: [brief](../../plans/partners-launch/a-signup-jency.md) · Everyone: [common documentation](../common/documentation.md) ·
How to write: [README](../README.md#how-to-write-it)

## Work log
One entry a day, newest on top.

### 17 Dec 2026
- **Starting point:** every sign-up screen exists and works with the server, in English and Tamil
- **Not checked:** none of them has run on a real phone yet
- **Next:** the MSG91 account and the DLT registration, then the project on my computer and the app on my phone

## How my part works

| Screen, in `apps/dealer/src/signup/` | What it does | Server routes, after `/v1` |
|---|---|---|
| `Join` | Sign in, or join with a phone number, name and city. Both are confirmed with a code | `/auth/otp/request`, `/auth/otp/verify`, `/dealers/signup` |
| `Onboarding` | The five joining steps and the free trial. Each step saves by itself, so the dealer can stop and come back | `/dealer/onboarding`, and after it: `/business`, `/photos`, `/kyc`, `/deposit/later`, `/documents`, `/trial` |
| `Agreement` | The dealer reads the agreement and signs it with a code | `/dealer/onboarding/agreement`, `/dealer/onboarding/esign`, `/dealer/onboarding/esign/verify` |
| `PhotoSlot`, `CaptureModal`, `upload.ts` | One photo: take it, send it at once, and send it again if that fails | `/media/upload-slots`, `/media/<id>/complete` |

**Good to know**
- A code works for 5 minutes and allows 5 wrong tries. A new one can be asked for after 30 seconds, 5 times an hour and 10
  times a day for each number. These limits are in `apps/api/src/identity/otp.service.ts`.
- Step 4 (deposit) opens the payment window with Ramya's `usePay`.
- Staff approve dealers in Admin → Dealers, new cars in Admin → New cars, and number-plate photos in Admin → Plate masking.
