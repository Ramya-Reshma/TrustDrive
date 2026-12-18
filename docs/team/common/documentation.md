# Common documentation

Where all three of us are, and what changed for the others. Read it at the start of every session.

**Write only in your own section.** Then our changes never clash. Roles, and how to write: [README](../README.md).

## Jency: Sign-up
- **Now:** set up, and the dealer app runs on my phone. The sign-in screen has a new look (18 Dec)
- **Next:** MSG91 and DLT; the Inspector app on a phone
- **Waiting for:** the company documents for MSG91 and DLT, from Naveen

### The others must know (from Jency)
- 18 Dec, for both: please look at the new sign-in screen (`signup/Join.tsx`) as my sketch for the look: a car photo banner,
  small see-through cards with icons, a floating white card. Say soon if you would rather have something else.
- 18 Dec, for Ramya: your file, so please decide. On the branch `partners/signup-web-look` I gave the Partners website
  sign-in page (`apps/partners-web/src/app/page.tsx`) the same look and the company logo as the app's sign-in screen. Only
  the look changed, nothing it does. I know the website is frozen until the test launch: merge it now, after 31 Dec, or
  not at all. It is kept apart from my sign-up branch, so my pull requests don't depend on it.
- 18 Dec, for Ramya and Naveen: the same branch also has Admin's sign-in page as a "staff pass" and a new look for Admin
  home (`apps/admin-web/src/app/login/page.tsx`, `ops/page.tsx`), looks only. The shared sign-in form is untouched. Adding
  `apps/admin-web/public/brand/trust-drive-logo.png` makes the company logo show in Admin's header. Colours used: yard green
  `#0E3B22`, brand green `#17832C`, lime `#A3E635`, tag yellow `#F2C230`; heading font Barlow Condensed. Could the design kit
  use these, so all apps match?
- 18 Dec, for Ramya: `Join.tsx` has a few colours of its own (night green, mint, lime), in one place at the top of the file.
  When your design kit is merged, I will switch them to yours. The buttons are still the shared ones.
- 18 Dec: if the phone can't reach your computer, set the Wi-Fi to Private, allow Node.js through the firewall (and through
  any antivirus firewall), and on an iPhone allow Expo Go under Settings → Privacy → Local Network.

## Ramya: Home and money, the shared look
- **Now:** not started (17 Dec)
- **Next:** the Razorpay and Firebase accounts, then the new look in `shared/ui.tsx`, merged by the end of 19 Dec
- **Waiting for:** access to the Razorpay account, from Naveen, by 18 Dec

### The others must know (from Ramya)
- Nothing yet.

## Naveen: Auctions and won cars, test server, app builds
- **Now:** live bidding is built in the number plate look (17 Dec). I still have to look at it on my phone
- **Next:** check it on the phone; choose the hosting
- **Waiting for:** by 23 Dec, the MSG91 key from Jency, and the Razorpay, RazorpayX and Firebase keys from Ramya

### The others must know (from Naveen)
- 17 Dec, for everyone: I built the first of the [sketches of live bidding](../../plans/partners-launch/sketches/), the number
  plate. If you would rather have another, say so soon. It also shows the look of buttons for the other screens.
- 17 Dec, for Ramya: two things in your files. (1) In `App.tsx`, please hide the bottom menu while a car's page is open, and keep
  the safe space below (`insets.bottom`): a Bid button right above the menu invites bidding by mistake. (2) If you want them in
  the shared look, the big green button (62 high, 22 text) and the slide-up window are in `auctions/BidBar.tsx` and
  `auctions/BidWindows.tsx`.
- 17 Dec, for Ramya: you were busy, so I changed your Money screen (`home/Money.tsx`) and added words to `home.en.ts` and
  `home.ta.ts`: Deposit and Withdraw tabs, a statement page, and two ways to add money. Please pull `main` before you touch
  them. The website's Money page is unchanged. Still open for you: the words about paying an invoice say the Trust Drive bank
  account is in the agreement, and I did not find it there.
- 17 Dec, for Jency: in Admin → Plate masks, a photo where no number plate is found can't be approved. The page has no button for
  it, so dealers never see that photo. Close-ups of damage are like that. The server can do it already:
  `POST /v1/ops/plate-masks/<id>/correct` with `regions: []` and `confirmed_no_plate: true`, then approve. Please add a button
  before real cars go in (28 Dec).
- 17 Dec: every commit now comes with documentation, here in `docs/team/`. If you started before this, merge `main` and let your
  Claude read `CLAUDE.md` again.
- 17 Dec: the screens and words of the dealer app are now split by person: one folder and one words file each. Older branches
  still have them in the old places, so start your branch from `main`.
- 17 Dec: GitHub runs the server tests in another order than your computer. If a test fails only there, see the last row of
  [this table](../../RESUME-ON-ANOTHER-MACHINE.md#when-something-goes-wrong).

## Where to find things
Naveen's sessions keep this list right.

| Looking for | Read |
|---|---|
| Dates, rules, what can block the launch | [The plan](../../plans/partners-launch/README.md) |
| Setting up a computer, the app on a phone, test data, problems and fixes | [Setup guide](../../RESUME-ON-ANOTHER-MACHINE.md) |
| The checks before a pull request | [The plan](../../plans/partners-launch/README.md#checks-before-every-pull-request) |
| Who sets up which account or key | [The plan](../../plans/partners-launch/README.md#what-can-block-the-launch) |
| Putting the server online | [Runbook](../../runbook.md) |
