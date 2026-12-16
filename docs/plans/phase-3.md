# Phase 3: Inspector app on real phones (approved 16 Dec 2026, in progress)

Written 16 Dec 2026. The roadmap (`docs/ROADMAP.md` section 10) says every phase gets a plan that the owner approves
before code is written. Nothing in this plan is built yet.

## Why
Dealers only bid on cars that were inspected, and the report comes from the Inspector app. Today the app
(`apps/inspector`) is type-checked and bundled, but it has **never run on a phone or an emulator**. The "add a car"
flow was added for the Partners launch, and it is also untested on a device.

## Done when (from the roadmap)
A partly offline inspection arrives complete, and two inspectors have used it in a field pilot.

## What is already there
Phone-code sign-in, device approval, job list, guided camera, checklist, tyre depths, notes, offline queue in SQLite,
photo upload with hashes, QC reshoots, "Add a car" and "My cars".

## What is missing
1. **Real-device test.** Run on an Android emulator first (the machine has a Pixel_6 virtual phone), then on a real
   phone. Fix what breaks (camera, location, file paths, keyboard, back button).
2. **Damage diagram and OBD codes.** The API accepts both; the app has no screens for them.
3. **Photos:** compress on the phone before upload (size and time on weak networks); keep uploading when the app is in
   the background.
4. **Template-driven tyres** (roadmap): tyre positions and rules come from the passenger template, not from code.
5. **Offline checks:** a test that goes offline in the middle of an inspection and finishes later, with no lost photo
   and no duplicate submit.
6. **Remove the old inspector web page** once the app does everything it did.
7. **Words:** inspectors read English. Tamil wording is added for field labels only if the owner asks.
8. **Release:** EAS build setup, app name, icon, a signed Android build for the two pilot inspectors.

## Steps
| Step | Work | Check |
|---|---|---|
| 1 | Emulator run of the whole inspection and add-car journey; fix crashes | Journey finishes on the emulator |
| 2 | Damage diagram screen and OBD entry | API tests plus emulator run |
| 3 | Photo compression and background upload | Photo size drops; upload resumes after the app is closed |
| 4 | Template-driven tyres | Change the template, the app shows the new tyres |
| 5 | Offline test (airplane mode mid-inspection) | Arrives complete, once |
| 6 | Remove the old web page; EAS build; real-phone test | Signed build installs on a phone |
| 7 | Field pilot with 2 inspectors (needs the owner) | Both finish inspections without help |

## Needs from the owner
- Approve this plan (or change it).
- An Android phone and two inspectors for the pilot.
- An Expo account (and a Google Play account if the app is to be listed).

## Not in this phase
Admin Android app, iOS, other vehicle categories, Tamil for inspectors (unless asked).

## Progress log
- **16 Dec 2026, step 1 started.** The app runs in Expo Go on the Android emulator (Pixel_6, Android with software graphics).
  Done there: phone-code sign-in, "waiting for supervisor approval", approval, home with "My cars" and "My jobs",
  and the "Add a car" form (the location permission question appears and works). Not yet done in step 1: photos with the
  emulator camera, finishing an add-car, and a full inspection job.
- Found: the app does not send the phone model when it registers (`staff_devices.model` stays empty). Small fix, to do.
- How to repeat: emulator `Pixel_6`; Expo `EXPO_PUBLIC_API_URL=http://10.0.2.2:<api port> npx expo start --android`;
  the first start downloads Expo Go and can show "System UI isn't responding" (tap Wait).
- **16 Dec 2026, step 2 written.** New `apps/inspector/src/DamageSection.tsx`: a top view of the car with 13 tappable panels,
  damage type, size, note and a required photo, and a fault-code (OBD) entry. Marks are sent before their photos. The phone
  model is now sent when the phone registers. Type-check passes and Metro bundles it (783 modules).
  **Not yet seen running:** Expo Go on this slow emulator got stuck while loading the new bundle, so the new screen has not
  been looked at or tapped. Next: look at it on the emulator (or a real phone), then add the API-side check that a marked
  damage with its photo reaches QC complete.
- Emulator tip: it is slow with 2 GB. If Expo Go sticks at "Downloading 99.9%", close Expo Go and open the link again.
- **16 Dec 2026, step 2 seen running on the emulator.** Opened job INSP-2026-000001, tapped the Boot panel, saved without a
  photo (refused with "Take a photo of the damage first."), took a photo with the emulator camera, saved. The panel shows a
  red count and the list row shows the photo. The test database confirms the server received the mark (boot, scratch,
  size 1) and its photo. Fixed: that error text stayed on screen after a good save, and fault-code errors now have their own
  message. Not yet tried on the emulator: adding a fault code, editing or removing a mark, submitting the whole job.
- **16 Dec 2026, step 3 written.** Photos are shrunk on the phone before they are kept (at most 1600 px wide, JPEG 0.7;
  the original is used if shrinking fails, so no photo is lost). A background task (`apps/inspector/src/background.ts`)
  runs the sync when the app is closed (Android, at best every 15 minutes). Type-check passes and Metro bundles it
  (823 modules). Not yet checked on a device: the size of a shrunk photo, and the background task (Expo Go does not
  support it; it needs the EAS build of step 6).
- **16 Dec 2026, steps 4 and 5.** Tyre positions now come from the template (`tyre_positions`, with a fallback to the four road
  tyres for old cached templates); the app asks for exactly the required ones and marks the others optional. Step 5: the API
  tests that cover the offline flow pass (submit before photos upload, replayed changes reported as duplicates, late older
  edits do not overwrite newer ones). An airplane-mode run on the emulator has not been done.
- **Step 6 started.** `apps/inspector/eas.json` has a `preview` (installable APK) and a `production` profile. Its
  `EXPO_PUBLIC_API_URL` is a placeholder (`https://api.example.com`) until the real API address exists. **Not done on purpose:**
  removing the old inspector web page (`apps/admin-web/src/app/inspector`), because the plan says to remove it once the app
  is proven; it stays until the field pilot. The EAS build itself needs the owner's Expo account.
