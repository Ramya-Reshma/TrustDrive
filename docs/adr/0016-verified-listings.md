# ADR 0016: TrustDrive verified listings

Date: 2026-12-08 · Status: accepted (built in phases; this record grows with each phase)

## Context

Sellers want TrustDrive to verify their car and list it for buyers at a price agreed with them, branded
"Listed by TrustDrive", without exposing who they are. The platform already had seller leads, inspections, QC,
listings and notifications, and four sales routes (Trust Drive buys the car, dealer auction, owner listing, trade
marketplace). Those routes must keep working unchanged.

## Decisions

1. **An additional route, not a replacement.** A verified listing reuses the seller lead (`acquisition_cases`), the
   vehicle record, inspections, QC and listings. Nothing is copied between portals: the submission points at the
   one vehicle and the one lead.
2. **Permanent TrustDrive vehicle id.** Every vehicle gets `td_number` (`TD-000001`…) from its own sequence, set by
   the database, never reused or changed (a trigger refuses updates), and stored apart from the registration
   number. Admins and the assigned inspector see both; buyers, public APIs and PDF reports see neither.
3. **Submission lifecycle** (`acquisition.listing_submissions`, machine `listing_submission`):

   | Status | Meaning |
   |---|---|
   | pending_admin_review | Seller submitted (or resubmitted after corrections) |
   | under_admin_review | An admin is reviewing details, photos and price |
   | inspector_assigned | Inspection booked with an inspector |
   | inspection_in_progress | The inspector has started |
   | inspection_completed | Report submitted, waiting for QC |
   | correction_required | The seller must change something; the note says what |
   | pending_final_approval | Inspection approved; the admin's final decision is due |
   | approved | Final approval given |
   | published | Visible to buyers |
   | rejected | Final; reason recorded and shown to the seller |
   | sold | Final |

   Every change goes through `TransitionService`, so `platform.status_transitions` holds the previous status, new
   status, who, when and the remark. Only correction and rejection notes are shown to the seller.
4. **Twenty required seller photos** in fixed slots (front, sides, interior, odometer, engine bay, four tyres…; no
   documents or number plates on their own). JPEG/PNG/WebP up to 10 MB each, uploaded straight to private storage
   as `seller_photo` media with **restricted** sensitivity, so every staff view is logged. Files are never altered.
   A photo replaced during corrections keeps its row (`replaced_at`), so the original stays on record.
5. **One active submission per car** (partial unique index). A car already with TrustDrive for another person is
   refused without revealing anything about it.
6. **Prices.** The seller's expected amount and the admin's final agreed amount are kept on the submission; every
   change is appended to `submission_price_history` (field, previous, new, who, when, remark). The table is
   append-only (`platform.forbid_mutation`). Only `verified_listing.price` (admin) may set the final amount.
7. **Permissions.** `verified_listing.manage` (review, inspector assignment, final approval) and
   `verified_listing.price` are admin-only. Sellers and buyers are the existing `customer` role and only ever see
   their own submissions.
8. **Notifications** go through the existing notification centre from outbox events, so replays never notify twice:
   a new or corrected submission tells every active admin.

9. **Admin review (phase 3).** `/ops/verified` shows nine counters (total, pending review, inspector assigned,
   inspection in progress, inspection completed, pending final approval, approved, rejected, published), search by
   TD id, registration, seller, phone or make/model, and the review page with both identifiers, the seller's
   contact, all 20 original photos, price and status history. Buttons follow the lifecycle and the admin's
   permissions (`actions` in the response), so nothing is offered that the API would refuse.
10. **Booking the inspection** reuses evaluation scheduling inside the same transaction as the status change
    (`JobsService.scheduleEvaluation`): it qualifies the seller lead if nobody had, books the job with the chosen
    inspector, date, address and the admin's **instructions** (new column on `inspection_jobs`, shown only to the
    assigned inspector), and links the job to the submission. The inspector is notified straight away.
11. **Corrections and rejection.** A correction request puts the note in front of the seller and reopens the form;
    their resubmission returns to `pending_admin_review` and tells the admins. Rejection is final: it records the
    reason for the seller, cancels a booked inspection and closes the seller lead where those can still move, and
    the car may be submitted again later.

## Consequences

- The existing quick "get a direct offer" flow and the four routes are untouched; `CasesService.intake` is shared so
  a verified submission opens (or joins) the seller lead in the same transaction.
- Admins can only review a submission once photos are complete, so the review queue never shows half-filled cars.
- Later phases add the admin review and pricing, inspector access to the seller's photos, final approval with
  automatic publishing, the privacy-checked buyer API and the PDF report.
