# Real phone-code and Aadhaar verification: what exists and what is needed

Written 16 Dec 2026. Nothing here goes live until the owner supplies the items under "Needs".

## State of the code
| Part | Today |
|---|---|
| Phone codes for sign-in, step-up and the dealer agreement | `SMS_DRIVER=msg91` is built (`apps/api/src/identity/sms.ts`). It has **never sent a real SMS**. On 16 Dec 2026 it was hardened (timeout, reads MSG91's error answer, no secrets in errors; 4 tests). In development the code is shown on screen (`OTP_DEV_ECHO`), and production refuses that and `console`. |
| Aadhaar verification | **Not built.** There is no live check of an Aadhaar number. Dealers upload Aadhaar photos and staff look at them (and the PAN is checked by staff). |
| Aadhaar eSign of the dealer agreement | Built behind `EsignProvider` (`dealer/onboarding/esign.ts`) with a simulated provider only (OTP 123456, refused in production). At launch the agreement is signed with a phone code (`ESIGN_PROVIDER=phone_otp`), so no Aadhaar provider is called. |

## What "verify an Aadhaar number in real time" means in India
Only a licensed party may ask UIDAI to check an Aadhaar. Trust Drive cannot call UIDAI itself; it buys the check from an
approved provider (an aggregator that holds the licence), which sends an OTP to the phone linked to that Aadhaar and returns the
holder's name, year of birth and address. Two different things are often mixed up:
1. **Aadhaar OTP check (eKYC):** proves the person controls an Aadhaar and gives their name and address. Needs a provider contract.
2. **Aadhaar eSign:** a legally valid signature on a document. Needs an eSign provider, and is what `EsignProvider` is for.
Rules that apply either way: the full Aadhaar number is never stored or logged (the code keeps the last four digits only, as it
does now), the person gives clear consent first, and the data is kept only as long as needed.

## Needs from the owner
1. **MSG91 account (real phone codes):** a paid account with balance; the auth key; **DLT registration** (a registered business
   entity, a sender ID, and an approved OTP template with the `##OTP##` variable). DLT approval can take days, so start now.
   Then set `SMS_DRIVER=msg91`, `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`; the template id for the agreement code too if it differs.
2. **An Aadhaar provider, chosen by the owner** (for example Digio, Signzy, Setu, Surepass, Karza or Protean; prices and
   licences differ): a signed contract, sandbox and production API keys, the provider's API documents, and which service:
   Aadhaar OTP check, eSign, or both. Without the documents I cannot write the real adapter, and I will not guess an API.
3. **Legal and privacy sign-off:** consent wording, what is kept and for how long (a lawyer; the dealer agreement already needs one).
4. **A test phone and a test Aadhaar** from the provider's sandbox for the first real run.
5. **Money decision:** each Aadhaar check and each eSign costs a fee; who pays (Trust Drive or the dealer)?

## What I will build once items 1 and 2 exist
- The real `EsignProvider` (and, if wanted, an `AadhaarVerifier` interface in the same style): start, verify, timeouts, one
  attempt per request, no Aadhaar in logs or errors, last four digits only, test with a fake provider, a sandbox run.
- Onboarding step "verify Aadhaar" on the Partners site and app (simple words, English and Tamil), with staff still reviewing.
- Config checks so production refuses the simulated provider (already true) and a missing key.
