# Trust Drive Inspector (Expo)

Phase 0 shell for field inspectors: phone-OTP login (token in the Keystore/Keychain via
`expo-secure-store`) and device registration with supervisor approval.

**Status:** written against Expo SDK 58 (React Native 0.88). It has **not yet been installed or
run** in this repository's CI; install and smoke-test it on a device before Phase 2 work starts.

It is intentionally **not** part of the pnpm workspace (React Native's Metro bundler and the
Next.js app pin different React versions), so install it on its own:

```bash
cd apps/inspector
npm install
npx expo install --fix      # aligns native module versions with the SDK
EXPO_PUBLIC_API_URL=http://<your-computer-LAN-IP>:4000 npx expo start
```

Then scan the QR code with Expo Go, or press `a` for an Android emulator
(the default API URL for the emulator is `http://10.0.2.2:4000`).

A staff account needs a field role first (e.g. an admin assigns `inspector` from the back office,
or locally: `pnpm db:seed-staff -- --phone 9xxxxxxxxx --role inspector`). After sign-in the device
shows as *pending* until a `qc_lead` or admin approves it via `POST /v1/ops/staff-devices/:id/approve`.

Next (Phase 2): jobs list, guided photo capture, offline SQLite + upload queue, as designed in
[docs/architecture/04-inspection-qc-offline.md](../../docs/architecture/04-inspection-qc-offline.md).
