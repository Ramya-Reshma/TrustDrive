# Our team documentation

Who does what for the Trust Partners launch, and where each of us writes down the work. Dates, rules and the roadmap are in
[the plan](../plans/partners-launch/README.md).

## Roles

| | Jency | Ramya | Naveen |
|---|---|---|---|
| **Part** | Sign-up | Home and money | Auctions and won cars |
| **Also looks after** | Real SMS, the Inspector app, getting real cars in | The shared look, every shared file, Razorpay, Firebase | The test server, app builds, the plan, `CLAUDE.md` |
| **Branch** | `partners/signup` | `partners/home` | `partners/auctions` |
| **What to do** | [Brief](../plans/partners-launch/a-signup-jency.md) | [Brief](../plans/partners-launch/b-home-money-ramya.md) | [Brief](../plans/partners-launch/c-auctions.md) |
| **What was done** | [Documentation](jency/documentation.md) | [Documentation](ramya/documentation.md) | [Documentation](naveen/documentation.md) |

Where all three of us are right now: [common documentation](common/documentation.md).

## The app, step by step, and who does each step

| | The dealer | Screens, in `apps/dealer/src/` | Server, in `apps/api/src/` | Who |
|---|---|---|---|---|
| 1 | Chooses the language, enters the phone number and the code | `signup/Join` | `identity/` | Jency |
| 2 | Signs up with name, state and city | `signup/Join` | `dealer/onboarding/` | Jency |
| 3 | Finishes the five joining steps and signs the agreement | `signup/Onboarding`, `signup/Agreement` | `dealer/onboarding/` | Jency |
| 4 | Waits while staff check the papers in Admin | `signup/Onboarding` | `dealer/dealers.service.ts` | Jency |
| 5 | Sees the one next thing to do | `home/Home` | The rule is in `packages/partners-kit/src/next-step.ts` | Ramya |
| 6 | Pays the deposit | `home/Money`, `home/pay` | `dealer/wallet.service.ts`, `finance/` | Ramya |
| 7 | Finds a car and bids | `auctions/Auctions`, `auctions/Auction` | `auction/` | Naveen |
| 8 | Is told "you are outbid" | `home/push`, `home/Messages` | `notify/` | Ramya |
| 9 | Wins, confirms, checks the car, pays and gets it | `auctions/Won` | `auction/` | Naveen |
| 10 | Gets the invoice and the RC | `home/Invoice`, `home/RcTransfers` | `finance/`, `vehicle/rto.service.ts` | Ramya |

Getting the cars in is Jency's: the Inspector app (`apps/inspector`), then `intake/`, `inspection/` and `plate-masking/` on the
server.

## Which file is for what

```text
docs/
  team/
    README.md                   this page: roles, and how we write things down
    common/documentation.md     all of us: where everyone is, and what changed for the others
    jency/documentation.md      Jency's work, day by day, and how sign-up works
    ramya/documentation.md      Ramya's work, day by day, and how home and money work
    naveen/documentation.md     Naveen's work, day by day, and how auctions work
  plans/partners-launch/
    README.md                   the plan: dates, rules, what can block the launch
    a-signup-jency.md           Jency's brief: files and checklist
    b-home-money-ramya.md       Ramya's brief
    c-auctions.md               Naveen's brief
```

| File | Who writes in it | When |
|---|---|---|
| Your own `documentation.md` | Only you | Every time, before a commit |
| `common/documentation.md` | All of us, **each only in their own section** | Every time, before a commit |
| Your brief | You tick your own list | When an item is really finished |
| This page, the plan, `CLAUDE.md` | Naveen | When the plan changes |

## How to write it
Your Claude does this every time, without being asked. The rule is in `CLAUDE.md`.

**In your own documentation:**
- One entry a day, newest on top. If today's entry is there, add to it.
- Short lines. Leave out a line that has nothing to say.
- Say what was **not** checked too. That is what the others need to know most.
- If the way something works has changed, correct "How my part works".

**In the common documentation:**
- Write only in your own section. Then our changes never clash.
- Replace "Now", "Next" and "Waiting for" each time.
- "The others must know" is for things that change someone else's work: a shared part, a new setting in `.env`, a package, a
  database change, a decision. Put the date in front. Delete a line when nobody needs it any more.

**Never write** keys, passwords, real phone numbers or dealers' details. Anyone can read this repository.

An example of one day:

```markdown
### 20 Dec 2026
- **Done:** "Send the code again" on the code screen (`signup/Join.tsx`)
- **Checked:** on my phone, in English and Tamil
- **Not checked:** on a weak signal
- **Problem:** the waiting time was wrong the second time. Fixed: it now comes from the server
- **Decided:** the button shows the seconds that are left
- **Next:** the sign-up form
```
