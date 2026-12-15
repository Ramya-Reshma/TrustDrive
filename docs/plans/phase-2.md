# Plan: Phase 2 (Partners phone app)

Status: approved 15 Dec 2026 as part of the Partners launch (`launch-partners.md`). Dealers get the Android app at launch. Part of the [roadmap](../ROADMAP.md).

## Goal
A dealer joins, bids and completes a win on the Android app, in Tamil or English. When someone outbids them, the phone shows an alert within seconds.

## What the app has today (`apps/dealer`, Expo SDK 58)
| Part | State |
|---|---|
| Sign-in, the five onboarding steps, agreement with eSign, free trial | Built |
| Live and upcoming auctions, car report, bidding | Built, refreshed by asking the server repeatedly |
| Tamil, choice of language | Missing: every word is typed in English in the screens |
| Won cars (confirm, check, claim, pay, delivery) | Missing |
| Wallet and statement, car alerts, messages, invoices, account | Missing |
| Alerts on the phone | Missing on the app and the server (the message queue has a `push` type, but nothing sends it) |
| Tried on a phone | Never |

## Steps (each its own commit with tests)
1. **Run it on a phone first.** Fix what breaks in camera, location, uploads and sign-in. Everything else builds on this.
2. **Shared words.** Move the Partners dictionaries and the language rules from `apps/partners-web/src/i18n` to a shared package, used by the website and the app. The "no words typed in screens" test covers the app too. The language is saved on the account, so both match.
3. **Shared mobile kit.** The app and the Inspector app have their own copies of the server connection, sign-in storage, colours and buttons. Put one copy in `packages/mobile-kit`. The Inspector app moves to it in Phase 3, not now.
4. **Onboarding and auctions in the new words.** Same simple screens as the website: big bid buttons, "You are winning", "You are outbid", auto-bid. Live updates instead of repeated asking.
5. **After the win.** Home with "What to do next", and the won-car screen with its time limits.
6. **Money and the rest.** Wallet and statement, car alerts, messages, invoices, account.
7. **Alerts on the phone.**
   - New table for dealers' phones (`identity.user_devices`): person, app, push token, last seen. A token is removed at sign-out and when the push service says it is dead. The staff phone table stays as it is.
   - A push sender behind the existing message channel; the development one only logs.
   - Alerts: outbid, won, confirm/check/pay reminders, counter-offer, new auction that matches a saved alert. In the dealer's language. Tapping one opens that car.
   - No registration number, phone number or price limit in the alert text, because it shows on a locked screen.
   - Outbid alerts skip the once-a-minute queue, so they arrive within seconds.

## Tests
- API: register and remove a phone, one person's alert never reaches another, dead tokens are removed, outbid sends once.
- App: dictionaries complete, no typed words, type check, Android bundle in CI.
- By hand on a real phone: the full journey in Tamil and in English, app closed while outbid, weak network during upload.

## Needed from you
1. **Approve this plan**, or change the order.
2. **An Android phone** for step 1.
3. **A Firebase project** (free) for phone alerts, and an Expo account for builds. Both need your own sign-up. Steps 1 to 6 can start without them.

## Not in this phase
iPhone, Play Store release, the trade marketplace, SMS and WhatsApp in Tamil (they need approved templates).
