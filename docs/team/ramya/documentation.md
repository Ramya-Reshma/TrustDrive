# Ramya's documentation: Home and money, the shared look

What was done on home, money, alerts and the shared look, day by day, and how they work. Only Ramya's sessions write here.

What to do: [brief](../../plans/partners-launch/b-home-money-ramya.md) · Everyone: [common documentation](../common/documentation.md) ·
How to write: [README](../README.md#how-to-write-it)

## Work log
One entry a day, newest on top.

### 17 Dec 2026
- **Starting point:** every home and money screen exists and works with the server, in English and Tamil
- **Not checked:** none of them has run on a real phone yet
- **Next:** the Razorpay and Firebase accounts, the project on my computer and the app on my phone, then the new look in
  `shared/ui.tsx`

## How my part works

| Screen, in `apps/dealer/src/home/` | What it does | Server routes, after `/v1` |
|---|---|---|
| `Home` | The one next thing to do, the dealer's numbers, cars to finish, live cars | `/me/dealer`, `/dealer/results`, `/dealer/auctions`, `/dealer/wallet`, `/me/invoices` |
| `Money` | The deposit: how much, what it lets the dealer buy, every change, asking for it back | `/dealer/wallet`, `/dealer/wallet/statement`, `/dealer/wallet/refund-request` |
| `pay` (`usePay`) | Opens the payment window. Also used for the deposit while joining, and for won cars | `/dealer/wallet/top-up`, `/dealer/results/<id>/pay` |
| `Invoice` | One invoice | `/me/invoices/<id>` |
| `RcTransfers` | RC transfers. The dealer can send the new RC from here | `/me/rto-transfers`, `/me/rto-transfers/<id>/proof` |
| `Messages` | Messages inside the app | `/me/notifications`, `/me/notifications/read` |
| `Account` | The dealer's name and phone number, the language, phone alerts, signing out | `/me` |
| `PhoneAlerts`, `push.ts` | Asks to show alerts, tells the server this phone's address, opens the right page when an alert is tapped | `/me/devices` |

The shared look and tools, in `apps/dealer/src/shared/`: `ui.tsx` (buttons, cards, colours), `bits.tsx` (small shared pieces),
`nav.tsx` (moving between pages), `i18n.tsx` (English and Tamil), `api.ts` (talking to the server).

**Good to know**
- Home shows one next step, in this order: confirm, check or pay for a won car (the nearest time limit first), an offer, finish
  joining, a late invoice, the deposit, waiting for an answer. The rule is in `packages/partners-kit/src/next-step.ts`.
- The server checks the amount and the payment signature. The app does not.
- With `PAYMENT_PROVIDER=simulated`, every payment succeeds at once. That is for our own computers only.
