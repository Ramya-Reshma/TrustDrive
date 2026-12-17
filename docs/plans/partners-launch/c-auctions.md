# Naveen: Auctions and won cars

**Branch:** `partners/auctions` · **Dates and rules:** [README.md](README.md) · **Database change numbers:** 0070 to 0079

## Goal
A dealer finds a car, bids live against other dealers, wins it, pays and gets it. You also run the test server, build the app
and keep the plan up to date.

## Already decided
- Only Trust Drive's own cars are auctioned. The office accepts the top bid, and the dealer pays Trust Drive.
- Bids are whole thousands of rupees. A bid in the last 2 minutes adds 2 more minutes.
- The winner must confirm within 24 hours. Not confirming costs ₹10,000 from the deposit; three strikes stop the dealer.

## My files

| What | Where |
|---|---|
| Screens | `apps/dealer/src/auctions/`: `Auctions` (lists and filters), `AuctionCard`, `Auction` (car page, bidding), `Report`, `live.ts`, `Won`, `CarAlerts`, `Plate`, `BidBar`, `BidWindows`, `Photos`, `signs` |
| Words | In `packages/partners-kit/src/words/`: `auctions.en.ts`, `auctions.ta.ts` |
| Small rules | In `packages/partners-kit/src/`: `bids.ts`, `standing.ts`, `car.ts`, `history.ts`, `sse.ts`, `help.ts`, `plate.ts`, `photo-links.ts`, `live-price.ts` |
| Server | In `apps/api/src/`: `auction/`, `dealer/eligibility.ts` |
| Shared types | In `packages/contracts/src/`: `auction.ts`, `auction-v2.ts` (the wallet types are here too) |
| Admin pages (fix only what blocks the test) | `apps/admin-web/src/app/ops/auctions` |
| Server tests | Every `auction*` test except `auction-wallet`; also `alerts`, `load`, `load-live` |
| Test server and builds | `deploy/`, `apps/dealer/eas.json` |
| Documentation | [My documentation](../../team/naveen/documentation.md), my section in the [common documentation](../../team/common/documentation.md) and its list "Where to find things", [roles and how we write](../../team/README.md) |
| The plan | `CLAUDE.md`, `docs/plans/partners-launch/` (Jency and Ramya tick their own briefs) |

**Not mine. Ask first:**
- Ramya: buttons and colours (`shared/`), the payment window (`home/pay.tsx`), any new package.
- Jency: `PhotoSlot` (the claim photos use it), the Inspector app, getting cars in.

**Ramya's Home uses `AuctionCard`,** so ask before changing what goes into it.

## Accounts and things to arrange
1. **18 Dec:** send Jency the company documents for MSG91 and DLT. Give Ramya access to the Razorpay account.
2. **Test server:** a server, web addresses with https, and S3-type photo storage such as Cloudflare R2. The settings to fill in
   are in [deploy/.env.staging.example](../../../deploy/.env.staging.example), the steps in [runbook.md](../../runbook.md).
   - It won't start without the MSG91, Razorpay and RazorpayX keys. Jency and Ramya give you those by 23 Dec.
   - Put exactly **one** proxy in front of it. With two, many dealers look like one visitor, and sign-in stops for all of them
     after 20 codes in an hour.
   - Phones on the same Wi-Fi share that limit too. For the test days set `OTP_MAX_PER_IP_PER_HOUR=100`.
   - The demo-data commands refuse to run there. Only real cars and real dealers go in.
3. **Expo account** (free) to build the APK. Commands: [apps/dealer/README.md](../../../apps/dealer/README.md#build-for-phones).
   The app must know the server's https address, so the server comes first.
4. **The real help number,** in `packages/partners-kit/src/help.ts`. It is a placeholder today.
5. **A lawyer** for the dealer agreement, and **a Tamil speaker** to read every Tamil word.

## Checklist

### 18-19 Dec: set up
- [ ] Company documents sent to Jency; Razorpay access given to Ramya
- [x] The dealer app opens on my phone ([setup guide](../../RESUME-ON-ANOTHER-MACHINE.md)). An iPhone, with Expo Go; still to
      try on an Android phone
- [ ] Hosting, web address and photo storage chosen
- [ ] The three of us agreed a sketch of live bidding

### 20-22 Dec: finding a car
- [ ] Auction lists: live, coming up, my bids, won, lost, saved
- [ ] Car card: photo, price now, time left, and whether I am winning
- [ ] Filters and sorting
- [ ] Expo account opened; the lawyer and the Tamil speaker have the texts

### 23-25 Dec: bidding
- [ ] Car page: photos, report, papers
- [ ] Bidding: one-tap bids, own amount, and "are you sure" for a very high bid
- [ ] Auto-bid explained in a few short lines
- [ ] Two phones bid on the same car, and both show the new price at once. Also after the signal drops and comes back
- [ ] Test server running on https
- [ ] **First APK built by 25 Dec** and sent to Jency and Ramya. Ramya can't test alerts without it

### 26-27 Dec: won car
- [ ] Confirm, check the car, report a problem with photos, pay, delivery, RC
- [ ] Car alerts, if there is time
- [ ] Every auction screen read once in Tamil on a phone

### 28 Dec: feature stop
- [ ] Everything merged, the real help number in, and the test APK built
- [ ] Jency's approved cars are in auctions

### 31 Dec: test launch
- [ ] The APK sent to 3-5 friendly dealers

## Finished means
Two phones bid on one car and both update live. Auto-bid works. The winner goes from confirm to delivery.

## How to test
- **Cars to bid on, and other dealers bidding against you:** [test data](../../RESUME-ON-ANOTHER-MACHINE.md#test-data). Keep
  `pnpm dev:worker` running: it starts and ends the auctions.
- **Two phones:** sign in on each with a different dealer.
- **Your own auction:** Admin → Auctions → New. The shortest is 10 minutes.
- **Server tests:** `pnpm --filter @trust-drive/api run test auction alerts` (runs every `auction*` test)
- **Before a pull request:** the checks in [README.md](README.md#checks-before-every-pull-request).
