# Trust Partners app: test launch on 31 Dec 2026

Agreed on 17 Dec 2026. Trust Partners, the dealer app, launches for testing before the TrustDrive customer site.

Every screen of the app (`apps/dealer`) already exists and works with the server, but it has **never run on a real phone**.
So the work is to redesign every screen, make the real services work (SMS, payments, phone alerts), and test on real phones.

## Who does what

| | Jency: Sign-up | Ramya: Home and money | Naveen: Auctions and won cars |
|---|---|---|---|
| **Brief** | [a-signup-jency.md](a-signup-jency.md) | [b-home-money-ramya.md](b-home-money-ramya.md) | [c-auctions.md](c-auctions.md) |
| **Documentation** | [What was done](../../team/jency/documentation.md) | [What was done](../../team/ramya/documentation.md) | [What was done](../../team/naveen/documentation.md) |
| **Branch** | `partners/signup` | `partners/home` | `partners/auctions` |
| **The dealer sees** | Language, phone number, code, five joining steps, agreement, waiting for approval | Home and the next step, deposit, invoices, RC transfers, messages, account, phone alerts | Auction lists and filters, car page, live bidding, auto-bid, car alerts, won car to delivery |
| **Also looks after** | Real SMS, the Inspector app, getting real cars in | Razorpay, Firebase, the shared look, every shared file | Test server, app builds, this plan and `CLAUDE.md` |

Each brief lists the exact files that person may edit. Where all three of us are right now:
[common documentation](../../team/common/documentation.md).

## Already decided
- **Phone app first.** The Partners website gets the new design after the test launch.
- **Every screen is redesigned.** Very simple, short sentences, English and Tamil, one small "Call us" link.
- **Phone codes only.** There is no Aadhaar check and no Aadhaar code. Dealers upload photos of their Aadhaar and PAN, and
  staff look at them in Admin. The agreement is signed with a phone code.
- **Only Trust Drive's own cars are auctioned.** The dealer pays Trust Drive.
- **The app goes to 3-5 friendly dealers as an APK file.** The Play Store comes later.

## Every working day
- **Morning:** *"Merge the latest main into my branch, tell me what changed, and what my next item is."*
- **Working:** one checklist item at a time, checked on a real phone.
- **Every commit:** your Claude also writes down what was done, in your documentation and in your section of the common one
  ([how](../../team/README.md#how-to-write-it)). You don't have to ask for it.
- **Evening:** *"Run the checks, tick what is finished in my brief, push my branch and open a pull request."* One teammate
  looks at it, also that the work is written down, then it is merged.
- **One 10-minute call:** what was merged, what is blocked, who needs a shared file changed.

## Rules that stop conflicts
1. **Edit only your own files.** If you need a change in someone else's file, ask them. The common documentation is the one file
   we all write in, each only in their own section.
2. **Ramya owns every shared file,** and any file that no brief lists. These changes go in their own small pull request, merged
   the same day.
3. **New packages go through Ramya,** one at a time. Two people adding packages at once always clash.
4. **A new word on a screen goes in your own words file,** in English and Tamil together. The Partners website uses the same
   words, so don't delete or rename a line it still uses (`pnpm typecheck` tells you).
5. **Some parts are used by more than one person.** Ask the others before changing what goes into or comes out of them:

   | Part | Owner | Also used in |
   |---|---|---|
   | `signup/PhotoSlot.tsx` | Jency | Won car (photos for a claim) |
   | `home/pay.tsx` (`usePay`) | Ramya | Joining step 4 (deposit), Won car |
   | `auctions/AuctionCard.tsx` | Naveen | Home |

6. **Database changes get new files.** Jency uses numbers 0050-0059, Ramya 0060-0069, Naveen 0070-0079. Never edit an old one.
7. **Nobody pushes straight to `main`.** Make small pull requests and merge at least every two days.
8. **On GitHub choose "Create a merge commit", never "Squash and merge".** Squashing makes a branch you keep working on clash
   with itself the next time.
9. **Keys and passwords never go in the repository or a group chat.** Treat the repository as if anyone can read it. Each
   person has their own `.env` and their own local database.
10. **Nobody works on the Partners website or the TrustDrive site** until the test launch is out.

## Roadmap

| When | Jency: Sign-up | Ramya: Home and money | Naveen: Auctions and won cars |
|---|---|---|---|
| **18-19 Dec** Set up | MSG91 and DLT; Inspector app on a real phone | **Design kit, merged by the end of 19 Dec** | Dealer app on a real phone; choose hosting |
| **20-22 Dec** Redesign 1 | Language, phone number, code | Home and the next-step card | Auction lists and the car card |
| **23-25 Dec** Redesign 2 | Five joining steps, camera, location | Deposit and money, with Razorpay test keys | Car page, live bidding; test server and first APK |
| **26-27 Dec** Redesign 3 | Agreement, waiting and rejected, real SMS | Account, messages, phone alerts | Won car: confirm, claim, pay, delivery |
| **28 Dec** Feature stop | Everything merged; 5-10 real cars added | Everything merged | Everything merged; test APK built |
| **29-30 Dec** Test | All three do the whole journey on real phones, in English and Tamil, and fix bugs | same | same |
| **31 Dec** Launch | 3-5 friendly dealers get the app | same | same |

**On 18-19 Dec, agree the look together:** one sketch each of the code screen, Home and live bidding. After that nobody
invents new buttons or colours.

There are no spare days. **If time runs short, skip the redesign of these, in this order:** RC transfers, car alerts, invoices,
messages. They keep today's look and still work. Never skip sign-up, deposit, bidding or won car.

### Who is waiting for whom

| By | From | To | What |
|---|---|---|---|
| 18 Dec | Naveen | Jency | The company documents that MSG91 and DLT ask for |
| 18 Dec | Naveen | Ramya | Access to the company's Razorpay account |
| 19 Dec, end of day | Ramya | Both | The design kit, merged |
| 23 Dec | Jency | Naveen | MSG91 key and code template id. The test server won't start without them |
| 23 Dec | Ramya | Naveen | Razorpay and RazorpayX test keys, the Firebase key. The test server won't start without the first two |
| 25 Dec | Naveen | Both | The test server's address and the first APK. Phone alerts can't be tested without an APK |
| 28 Dec | Jency | Naveen | 5-10 approved cars to put in auctions |

Send keys privately, person to person.

## What can block the launch

| Item | Who | Why it matters |
|---|---|---|
| **MSG91 and DLT approval** | Jency | The biggest risk: approval can take days, and without it nobody can sign in on the test server. **If it isn't approved by 27 Dec, the dealer test moves.** Never show codes on the screen instead: anyone could then sign in as any dealer |
| **Real cars** | Jency | Cars are added only in the Inspector app, which has never run on a real phone. Staff then approve the car and its photos in Admin. Until then dealers don't see the outside photos |
| **RazorpayX keys** | Ramya | The test server won't start without them, although this launch pays no sellers. Get test keys, or add an "off" setting |
| **Razorpay test keys** | Ramya | For deposits and car payments. Test keys first, so no real money moves |
| **Server, web address, https, photo storage** | Naveen | A finished Android app refuses plain http |
| **Help number, lawyer, Tamil check** | Naveen | The "Call us" number is a placeholder. Real dealers will sign the agreement and upload ID photos |

## Checks before every pull request
From the main folder:

```bash
pnpm typecheck
pnpm --filter @trust-drive/partners-kit --filter @trust-drive/partners-web run test
```

From `apps/dealer`:

```bash
npx tsc --noEmit
npx expo export --platform android
```

If you changed the server, also run your own server tests (listed in your brief). `pnpm db:start` must be running:

```bash
pnpm --filter @trust-drive/api run test dealer-onboarding agreement-otp
```

GitHub runs everything again on each pull request. Don't merge one with a red cross.

## The full test on 29-30 Dec
Do it once in English, once in Tamil and once with a weak signal:

- [ ] A new dealer signs up with a real SMS code and finishes all five steps
- [ ] The dealer signs the agreement; staff check the papers in Admin and approve
- [ ] The dealer pays the deposit (Razorpay test mode)
- [ ] Two phones bid on the same car, and both show the new price at once
- [ ] The "outbid" alert arrives with the app closed, and opens the right car
- [ ] The dealer wins, confirms, checks the car, pays, and sees the delivery
- [ ] "Call us" rings the real number

## After the test launch
Fix what dealers report. Then: the new design on the Partners website (same split), the Play Store, Aadhaar checks once a
provider is contracted, and TrustDrive.
