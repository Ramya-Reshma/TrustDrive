# Set up this computer, and run the apps on your phone

On 17 Dec 2026 the test data steps were checked on an empty database, on Windows. The phone steps were checked up to the phone
itself: nobody has run the app on a real phone yet. If a step is wrong on your computer, correct it here.

## 1. Get the code
**New computer:**

```bash
git clone https://github.com/Ramya-Reshma/TrustDrive.git
cd TrustDrive
```

**You already have the project:** commit or stash your unfinished work first, then:

```bash
git checkout main
git pull
```

Then make or open your branch. Who uses which branch: [partners-launch/README.md](plans/partners-launch/README.md).

## 2. Install and start
You need Node 22.12 or newer and pnpm 11. You don't need Docker.

```bash
pnpm install
pnpm db:setup      # first time only: makes .env with your own secrets, and the local database
pnpm db:start      # keep this terminal open
```

In a second terminal:

```bash
pnpm db:migrate
pnpm --filter @trust-drive/api run plate:download-model    # first time only: finds number plates in photos
pnpm dev:api                                               # port 4000; keep it open
```

**Wait until it says "listening",** then start these, each in its own terminal:

| Command | What it is | Address |
|---|---|---|
| `pnpm dev:worker` | Starts and ends auctions, sends messages, covers number plates | - |
| `pnpm dev:admin` | Admin, for staff: approve dealers, cars and photos | http://localhost:3002 |
| `pnpm dev:partners` | Partners website | http://localhost:3001 |
| `pnpm dev:web` | Customer site (not needed for the Partners launch) | http://localhost:3000 |

**After every pull from `main`:** run `pnpm install` and `pnpm db:migrate` again, then restart the API and the worker.

### If your `.env` is older, check these lines
Then restart the API and the worker.

```bash
WEB_ORIGINS=http://localhost:3000,http://localhost:3001,http://localhost:3002
ESIGN_PROVIDER=phone_otp       # with "simulated" the app asks for an Aadhaar number
OTP_DEV_ECHO=true              # codes show on the screen, on your own computer only
AUTH_MFA_DISABLED=true         # staff can sign in without an authenticator app, on your own computer only
```

## 3. Run the dealer app on your phone
1. Put the phone on the **same Wi-Fi** as the computer.
2. Find the computer's address: run `ipconfig` and look for "IPv4 Address", for example `192.168.1.20`. (Mac:
   `ipconfig getifaddr en0`.)
3. In the **phone's browser**, open `http://192.168.1.20:4000/healthz` with your own address. It must show
   `{"status":"ok"}`. If it doesn't, allow Node.js through the Windows Firewall, and set this Wi-Fi to "Private network" in
   Windows settings.
4. Install **Expo Go** on the phone.
5. Start the app, with your own address:

   ```powershell
   # Windows (PowerShell)
   cd apps/dealer
   npm ci
   $env:EXPO_PUBLIC_API_URL='http://192.168.1.20:4000'; npx expo start --clear
   ```

   ```bash
   # Mac or Linux
   cd apps/dealer
   npm ci
   EXPO_PUBLIC_API_URL=http://192.168.1.20:4000 npx expo start --clear
   ```

6. Scan the QR code with Expo Go. If it says the project needs another version, open <https://expo.dev/go> on the phone and
   install the one for **SDK 58**.

Codes show on the screen, and payments succeed at once. **Phone alerts don't work in Expo Go;** they need the APK
([apps/dealer/README.md](../apps/dealer/README.md#build-for-phones)).

The **Inspector app** runs the same way from `apps/inspector`.

## Test data
A new database has no staff, dealers or cars. With the API **and** the worker running, run these once, **in this order**:

```bash
# 1. Your staff login for Admin
pnpm db:seed-staff -- --phone 9000000001 --name "Test Admin" --role super_admin

# 2. A demo inspector, then an approved phone for them.
#    The second command ends with "No assigned job without an inspection". That is expected.
pnpm db:seed-staff -- --phone 9000000003 --name "Demo Inspector" --role inspector
pnpm --filter @trust-drive/api run simulate:inspection -- --phone 9000000003

# 3. Six demo cars in stock
pnpm --filter @trust-drive/api run seed:demo-auctions -- --stock-only

# 4. Five demo dealers with a deposit, bidding against each other for 2 minutes. It prints their phone numbers.
pnpm --filter @trust-drive/api run simulate:auction -- --dealers 5 --minutes 2

# 5. Six more cars: four auctions live now, two later
pnpm --filter @trust-drive/api run seed:demo-auctions
```

Then, in the dealer app:
- **A dealer who can bid, with a deposit:** sign in with one of the numbers from step 4.
- **A new dealer:** sign up with any other 10-digit number. Press "Try free for 48 hours" and the live cars
  appear after a few seconds.
- **More live cars later:** run step 5 again.
- **Other dealers bidding while you watch:** run step 3, then step 4 again.

Use different numbers for staff and dealers: one person can't be both.

## When something goes wrong

| What you see | What to do |
|---|---|
| `the database system is starting up` | Wait a few seconds and run the command again |
| The API stops with `EPERM` and `dist/db/migrations` | The API and the worker started at the same moment. Start the API, wait for "listening", then start the worker |
| `EADDRINUSE`, or the port is in use | An old server is still running. Close its terminal, then try again |
| The phone says "No connection" | Do step 3 of "Run the dealer app on your phone" again. If the computer's address changed, start Expo again with the new one |
| The app asks for an Aadhaar number | Your `.env` is old: set `ESIGN_PROVIDER=phone_otp` and restart the API |
| "Too many tries" when asking for a code | One number can ask 5 times an hour: use another number. One phone can ask 20 times an hour: set `OTP_MAX_PER_IP_PER_HOUR=200` in your `.env` and restart the API |
| `No eligible dealers in this city yet` | There is no dealer who can bid. Run the test data steps in order |
| Photos don't upload from the Partners website | `WEB_ORIGINS` in `.env` must list all three sites |
| A server test fails on GitHub but passes on your computer | GitHub runs the test files in another order, and one file can leave data behind for the next. Run them in GitHub's order: `pnpm --filter @trust-drive/api exec vitest run --no-cache` |

## Where things are

| Part | Folder |
|---|---|
| API and worker | `apps/api` |
| Dealer app | `apps/dealer/src/`: `signup/`, `home/`, `auctions/`, `shared/` |
| Inspector app | `apps/inspector` |
| Partners website, Admin, customer site | `apps/partners-web`, `apps/admin-web`, `apps/web` |
| Every word a dealer reads, English and Tamil | `packages/partners-kit/src/words/` |
| What each of us did, and how each part works | [docs/team/](team/README.md) |

- Access rules for each app: `packages/domain/src/apps.ts`. A route with no rule is refused.
- Database changes are applied by file name. The repeated numbers (0035, 0036, 0039, 0040) are fine; don't rename them.
- The two phone apps are not part of the pnpm workspace, so each needs its own `npm ci`.

## What doesn't come with git
- `.env` and the local database: every person makes their own.
- `.storage/` (uploaded photos) and `models/` (the plate model).

## Checks
The short checks before a pull request are in [partners-launch/README.md](plans/partners-launch/README.md#checks-before-every-pull-request).
All server tests (`pnpm --filter @trust-drive/api run test`) take 10 to 15 minutes; on 17 Dec 2026 all 314 passed. The
browser tests (`pnpm test:e2e`) run on your own computer only.
