# ADR 0012: RTO transfer tracking

Date: 2026-12-02 · Status: accepted

## Context

Moving ownership in Trust Drive (`vehicle_ownerships`) is not the legal transfer. Until the RTO issues
the RC in the new owner's name, traffic challans, accident liability and tax notices still reach the old
owner. The Motor Vehicles Act gives the new owner 30 days to report the transfer. The design calls for
the transfer to be tracked as its own record (docs/architecture/03-lifecycle-and-routing.md, decision
D11), but nothing tracked it.

## Decisions

1. **Every change of owner opens a transfer.** `VehicleService.transferOwnership` (used by purchase,
   sale, auction, trade and owner-sale completion) creates a `vehicle.rto_transfers` row in the same
   transaction, one per ownership row. Each transfer is due 30 days after the change.
2. **Who files it:**

   | Change of owner | Files the transfer |
   |---|---|
   | Trust Drive buys a car or sells one to a person | Trust Drive |
   | A dealer buys from us or through our auctions or trade marketplace | The dealer |
   | Private owner sale | The buyer |

3. **Trust Drive's own transfers carry a document checklist:** Form 29, Form 30, original RC, insurance,
   PUC, the buyer's ID and address proof. Hypothecated cars (a purchase with a loan payoff) also need the
   financier's NOC and Form 35. A different person from the uploader checks each document, and a
   rejection needs a note. Filing at the RTO (office, application number, fees) is refused until every
   document is checked.
4. **Lifecycle:**

   | From | Event | To |
   |---|---|---|
   | documents_pending | submit | submitted |
   | submitted | approve (new RC: number, issue date, copy) | approved |
   | submitted | reject | rejected |
   | rejected | reopen | documents_pending |
   | documents_pending, rejected | cancel | cancelled |

   On approval, the ownership row's `rto_transfer_status` becomes `done`.
5. **Dealers and buyers send proof.** In their account or dealer portal they upload a copy of the new
   RC, which opens a review task for ops to approve or send back. The old owner (seller) sees the transfer
   too, and is told when the car is no longer in their name.
6. **Overdue transfers.** A daily job, at most every 3 days per transfer, opens one ops task and
   reminds the dealer or buyer.
7. **Decision D11 is a setting.** `rto.allow_listing_before_transfer` defaults to true. Set to false, it
   refuses to publish a car Trust Drive bought until the RC is in our name.
8. **Permission and history.** The new permission `rto.transfer.manage` goes to ops and admin. Filing
   and new-RC events appear in the vehicle history.

## Consequences

- Every ownership change has a deadline, an owner and a paper trail to the new RC.
- RTO fees are recorded on the transfer but are not yet posted to the ledger. Post them as an RTO expense
  when finance wants them on the car's P&L.
- Transfer windows differ by state (45 days inter-state). The single 30-day rule is the strict case.
