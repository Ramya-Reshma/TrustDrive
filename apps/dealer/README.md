# Trust Drive Partners (Expo)

The dealer app: onboarding after the web sign-up at `/partners`, then live auctions and bidding.
See `docs/dealer-onboarding/README.md` for the whole flow.

**What it does**
- Phone-OTP sign-in (token in the Keystore/Keychain) with the number used on the website.
- Onboarding in five steps: business information; owner's selfie (front camera, oval guide) and
  place-of-business photo with location; Aadhaar front/back and PAN; ₹10,000 refundable deposit or
  "I'll pay later"; business documents (camera or gallery). Each photo is uploaded straight away as a
  private dealer document (upload slot → PUT → complete).
- The dealer agreement, signed with Aadhaar eSign (Aadhaar/VID with consent, then OTP). Signing submits
  the dealer for review.
- "Explore app via free trial": 48 hours of live and upcoming auctions, car photos and reports, bidding within
  the trial limit.

**Status:** type-checked and bundled for Android (`npx expo export`), **not yet run on a phone or emulator**.

Like the inspector app it is not part of the pnpm workspace; install it on its own:

```bash
cd apps/dealer
npm install
EXPO_PUBLIC_API_URL=http://<your-computer-LAN-IP>:4000 npx expo start
```

Scan the QR code with Expo Go, or press `a` for an Android emulator (default API URL there: `http://10.0.2.2:4000`).
In development, sign-in codes and the eSign OTP (`123456`) are shown on screen.
