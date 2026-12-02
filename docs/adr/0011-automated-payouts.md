# ADR 0011: Automated payouts with verified bank accounts (RazorpayX)

Date: 2026-12-02 · Status: accepted

## Context

Until now, payouts to sellers, lenders and vendors worked like this:

1. Finance created the payout.
2. A second finance user approved it.
3. Someone paid it from the bank portal.
4. The bank reference (UTR) was typed back into Trust Drive.

The system held no bank details at all. Paying by hand like this is slow, easy to mistype, and open to
the most common payout fraud: changing the payee's bank account just before the money moves. The roadmap
names RazorpayX Payouts as the next step (docs/architecture/07-finance.md §7).

## Decisions

1. **Bank accounts are a record of their own** (`finance.bank_accounts`).
   - **Storage:** the number is encrypted with AES-256-GCM under a separate `BANK_ACCOUNT_KEY` (production
     refuses to start without one, or if it equals the MFA key). Only the last four digits are ever
     returned.
   - **Duplicates:** a keyed fingerprint (HMAC of IFSC + number) finds the same account given by different
     payees, and finance sees a warning.
   - **One per payee:** each payee party has at most one active account; a new one replaces the old.
2. **Every account is checked by a penny drop** (RazorpayX fund-account validation: ₹1 is sent and the bank
   reports the account holder's name).
   - **Who it must match:** the payee on record — the person's name, the organisation's legal name, or the
     payout's payee — not just what was typed. Order-insensitive, ignoring honorifics and company suffixes,
     with initials accepted; the score must be at least 0.75.
   - **Mismatch:** `name_mismatch` blocks payment until a finance user other than the one who entered the
     account accepts it, with a written reason (audited).
   - **Late answers:** validations the bank answers later are picked up by webhook or the reconciliation job.
3. **Changing your own account needs a fresh OTP.** It is bound to the action `bank_account:set`. Money then
   waits **24 hours** before it can go to that account, which blunts an account takeover. People are told
   when the account is verified or rejected.
4. **Four eyes on the money.** The person who raises a payout cannot approve it (unchanged), and whoever
   typed a payee's bank details cannot send money to them.
5. **The payout lifecycle is extended:**

   | From | Event | To |
   |---|---|---|
   | approved, failed | send | processing |
   | processing | processed | paid |
   | processing | fail | failed |
   | paid | reverse | reversed |

   Manual mark-paid stays for payments made outside the system.
   - **No double payment:** each attempt uses the idempotency key `td-payout-<id>-<attempt>` (sent as
     `X-Payout-Idempotency`), and every attempt is recorded in the append-only `finance.payout_attempts`.
     If the provider's answer is lost, the payout stays `processing` and reconciliation repeats the same
     request with the same key, so it can never pay twice.
   - **Mode:** IMPS up to ₹5,00,000, RTGS above. The narration is limited to 30 alphanumerics.
   - **Attempt limit:** after 3 attempts finance must cancel the payout and start again.
6. **The ledger moves only on the bank's word**, from a signed webhook or a direct status fetch, never from
   the request alone.

   | When | Posting |
   |---|---|
   | Processed | Dr payable (2200 / 2210 / 2300), Cr 1110 bank; fees Dr 5500, Cr 1110 |
   | Reversed | Dr 1110 bank, Cr payable (the liability is back; fees stay spent) |

   - **Reversals:** an ops task asks for new bank details. A new payout for the same purchase or expense
     is allowed once the old one is reversed (the partial unique index now excludes `reversed`).
   - **Failures:** a failed send opens a `payout_failed` task, which closes on success.
7. **Webhooks and reconciliation.**
   - **Webhooks:** `/v1/webhooks/razorpayx` checks the HMAC signature over the raw body and deduplicates
     by event id in `platform.webhook_events`.
   - **Reconciliation:** the `payouts.reconcile` job runs every minute, for payouts still processing and
     penny drops still pending.
8. **The provider is a port.** `RazorpayXProvider` (contacts → fund accounts → validations → payouts) is
   used in real environments; `SimulatedPayoutProvider` is used in development and tests. The simulated
   provider's account-number endings choose the outcome:

   | Ending | Outcome |
   |---|---|
   | 0000 | account invalid |
   | 1111 | a different name |
   | 5555 | validation stays pending |
   | 2222 | payout fails |
   | 3333 | paid, then reversed |

   Production refuses the simulated provider.

## Consequences

- Finance can pay with one click to accounts the bank has confirmed, and every rupee out has a UTR, an
  attempt record and ledger lines.
- **Operator setup is needed:** a RazorpayX current account; keys and a webhook secret; webhook URL
  `https://<api>/v1/webhooks/razorpayx` with `payout.processed`, `payout.failed`, `payout.reversed` and
  `fund_account.validation.completed`; and a new `BANK_ACCOUNT_KEY`.
- **Weaker name check without a name on record.** A person without a name on their account is compared
  with the holder name they typed. Ask for the seller's name at intake.
- **Not built yet:**
  - bulk payouts;
  - payout links (for payees without an account);
  - holding payouts while the RazorpayX balance is low (`queue_if_low_balance` lets the provider queue
    them instead);
  - moving existing manual payouts onto RazorpayX.
