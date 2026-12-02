# ADR 0009: Notification centre and invoices

Date: 2026-12-02 · Status: accepted

## Context

Earlier phases sent a few WhatsApp messages straight from the services that raised them. People had no
record inside the product. Dealers' money owed was a single ledger balance (account 1310), with no
document per sale and no due date. Nothing stopped a dealer who did not pay from bidding again.

## Decisions

### Notification centre

1. **One centre, driven by the outbox.** `NotificationRules` subscribes to business events that the
   services already write to the transactional outbox: evaluation done, offer sent, auction scheduled or
   decision needed, award, no sale, completion, reservation, test drive, sale delivered, refund, listing
   published or expired, trade purchase, owner sale, invoice issued and invoice overdue. Each handler
   works out who to tell (the seller, every member of a dealer organisation, or the person on an invoice)
   and returns plain messages. No service calls a messaging API directly.
2. **In-app is always on.** Every message becomes a row in `notify.notifications` with
   `channel = 'in_app'` (title, body, link, category, `read_at`). The bell in the site header shows the
   unread count. `/notifications` lists items, filters by category and marks them read.
3. **Preferences choose the outside channel.** `notify.preferences` stores a WhatsApp switch and an SMS
   switch per person; both default to on.
   - WhatsApp is sent when it is on.
   - SMS is sent when WhatsApp is off and SMS is on.
   - **Essential messages always also go by SMS**, whatever the preferences. These are decision deadlines,
     confirmations, refunds and overdue invoices; a missed one costs money.
4. **Idempotent by event.** Dedupe keys are `event-type:outbox-event-id:user:channel`. Outbox retries and
   replays never send twice. Keying by the event rather than the aggregate means a second award on the
   same auction (after a default) is still announced.

### Invoices

5. **An invoice is issued in the same transaction as the receivable.** The transaction that posts a
   receivable also writes its `finance.invoices` row. This covers:
   - auction and trade completion: the buyer's premium as `dealer_fee`, and the price of our own stock as
     `vehicle_sale`;
   - an owner sale: the success fee as `seller_fee`.

   Invoices are unique per (source, kind), so a retry cannot issue a second one. Each invoice is due in
   7 days.
6. **Receipts are allocated, append-only.** `finance.invoice_allocations` links each receipt to the
   invoices it paid. An invoice's `paid_paise` is the sum of its allocations.
   - Dealer receipts recorded as before (commission or vehicle payment) are allocated oldest-due first to
     the matching kind of invoice. Anything left over still reduces 1310, on account.
   - Finance can also record a payment against one invoice. A person's payment is a new append-only
     `finance.customer_receipts` row (Dr 1110 / Cr 1300). An organisation's payment is the dealer receipt
     path (Cr 1310). The same unique bank-reference rule applies.
7. **Credit control.** `dealerIneligibility` gains an *overdue invoices* reason, which counts issued
   invoices past their due date. Credit control therefore blocks a dealer with any overdue invoice from:
   - being invited to new auctions;
   - placing bids;
   - buying on the trade marketplace.

   Access returns the moment the invoice is paid. Nothing has to be reset by hand.
8. **Reminders.** A daily job (`invoices.remind`, 10:00 IST) raises `invoice.overdue` at most every 3 days
   per invoice (`last_reminder_at`).
9. **Not yet a tax invoice.** Until a chartered accountant confirms the GST treatment (decision D2), the
   document is titled *statement of amount due* and carries a note saying so. The printable page
   (`/invoices/[id]`) prints cleanly because the header and tab bar are hidden in print.

## Consequences

- People see a history of everything that happened to their car or account, and choose how else to hear.
- The receivables ledger (1300/1310) and the invoice register are written together. A test checks that a
  dealer whose invoices are paid has a 1310 balance of zero.
- Sales completed before migration 0014 have no invoices. The development database was backfilled with a
  one-off script. Production starts with this migration, so it needs none.
- Still to do: GST lines and GSTIN-compliant numbering once D2 is settled; credit notes or cancellation
  (the `cancelled` status exists but no flow uses it yet); push notifications for the inspector app.
