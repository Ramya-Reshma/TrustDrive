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
12. **The 10-item checklist (phase 4)** is its own template, `verified` v1: exterior, tyres, interior, engine,
    mechanical, odometer, documents, ownership, accident history and additional observations, answered **Good /
    Average / Poor / Not verified**. They are stored as the usual `ok / minor / major / na`, so scoring, QC
    adjustments and integrity checks work unchanged. "Poor" on a physical item needs a close-up photo; the inspector's
    own odometer photo is required and any number of extra photos may be added. Tyres are rated as an item, so this
    template turns tread-depth readings off (`checklist_templates.tyre_readings_required`). Verified bookings use it;
    every other route keeps `standard`.
13. **Web inspector portal** (`/inspector`, API `inspector/...`, permission `inspection.perform`): assigned, pending,
    in-progress and completed counts, and per job the TD id, registration, car details, schedule, the admin's
    instructions and the seller's 20 originals. Every query filters by assignee, so another inspector's job is
    "not found". Starting in the portal is the check-in (browser location) and records an inspection with
    `channel = 'web'` and no device; the phone app keeps `channel = 'app'` and its device lease. One inspection per
    job: whichever channel starts it finishes it. Both submit through the same step (`SyncService.submitInspection`),
    so completeness rules, QC and redo requests are identical.
14. **Seller photos for the inspector.** `media.downloadUrl` lets the inspector of the open job (assigned, in progress
    or submitted) open that submission's current seller photos; the view is logged. Reassignment or a closed job
    ends the access. A photo whose bytes match one of the seller's is flagged `seller_photo_reused` for QC.
15. **Remarks.** `notes` stay private to staff; `public_remarks` are what the inspector proposes for buyers and are
    only published after the admin's final approval (phase 5–7).
16. **Status sync.** `advanceSubmissionForJob` moves the submission in the same transaction as the inspection:
    check-in → inspection_in_progress, submit → inspection_completed, QC approval → pending_final_approval. A QC
    rejection sends it back to `under_admin_review` (new event `inspection_rejected`) with the job unlinked, and no
    automatic reinspection job is created for verified listings: the admin books the next inspection. Admins are
    notified at each step. Inspectors cannot approve, reject or publish anything.
17. **Final approval (phase 5)** happens only from `pending_final_approval`, i.e. after QC approved the report. The
    review page shows the 10 answers (with any QC change), the registration the inspector read against the seller's,
    the odometer against the seller's kilometres, private notes, the remarks proposed for buyers, and a side-by-side
    comparison of the seller's and the inspector's photos. The admin can approve, reject, ask the seller for
    corrections, or **request another inspection** (a new `reinspection` job on the same lead, the lead keeps its
    `evaluated` status; the previous inspector loses photo access). While QC is still deciding, QC's own rejection is
    the way back, so `request_reinspection` is no longer offered from `inspection_completed`.
18. **Approval publishes at once**, in the same transaction: `approved` → `published`, and a new listing on a fifth
    channel, `verified`, made from the same vehicle record, the seller's lead and the QC report, at the final agreed
    amount, with no expiry. It takes the car's single sales-channel lock like every route, so a car already live
    elsewhere cannot be approved. The final amount must be set first. The submission keeps what was approved for
    buyers: remarks (the admin's wording, from the inspector's proposal), up to 6 highlights and the ordered photo
    choice (seller originals and/or inspector photos; document, plate and key shots are never offered).
19. **Public photos are cleaned copies.** Files are never altered, so number plates cannot be blurred automatically:
    the admin confirms no plate or document is readable in the chosen photos (as for every other route). The public
    copies are re-encoded without metadata (camera, location) and turned upright; a file that cannot be decoded is
    refused rather than published as it is. Originals stay untouched in private storage.
20. **One price, one place.** Changing the final amount after publishing adds a listing price row at once (with the
    admin's remark) and the usual price-change event. The generic listing tools refuse to publish, reprice or
    withdraw a verified listing; that is done on the verified-listing page, where **unpublish** (listing withdrawn,
    lock released, submission back to `approved`) and **publish again** (a new listing from the approved choices,
    refused if a newer report exists) live. Buyers' card and detail carry `channel: 'verified'` and no registration,
    not even masked. Buying works like an owner listing (questions and test drives, no reservation through us).
21. **Notifications:** the seller is told when the car is live and when it is taken down; admins when it is published.
22. **What buyers see (phase 6).** Public cards and pages are built from explicit key lists (`PUBLIC_CARD_KEYS`,
    `PUBLIC_DETAIL_KEYS` in the contracts), so a field added to a query never reaches buyers by accident. A verified
    car shows the "Listed by TrustDrive" badge, the admin-approved remarks and the 10 checks in plain words, taken
    from the immutable QC-approved report it was published with; no inspector notes, item notes, seller details or
    identifiers. Tyre-tread and dent lists stay empty for it (the checklist rates those as items). `/v1/cars` takes
    `listed_by=trustdrive`. Buyers ask questions and book test drives as for owner listings.
23. **Three layers keep identifiers out.** (a) At approval, remarks and highlights are refused if they contain the
    car's registration (in any spacing), anything shaped like a registration, a TrustDrive id, a phone number or an
    email (`publicTextProblems`). (b) The page is checked against the car's own registration and TrustDrive id
    before it is sent: a hit fails the request (500, logged) instead of leaking, and a leaking card is left out of
    search and wishlist results. (c) Other routes keep their masked registration on the public page; verified
    listings never carry it.
24. **The PDF report (phase 7)** is made with PDFKit (0.20.2) in the worker, from the outbox: when the car is
    published, and when the price changes on a live listing. It is drawn only from the car's public page (point 22,
    already allow-listed and identifier-checked) and its clean public photo copies, so it cannot carry the
    registration, the TrustDrive id, the listing number, the seller or inspector notes. It has the vector TrustDrive
    wordmark (the PNG logo is not in the repository yet), the "Listed by TrustDrive" badge, price, highlights,
    photos, section scores, the 10 checks and the approved remarks. Text is written uncompressed so the finished file
    is read back word by word and checked again before it is stored; a hit stops it.
25. **Versions.** `listing.listing_report_pdfs` is append-only: version, a random public reference (`R-XXXXXXXX`,
    the same for every version of a listing), file, size, SHA-256, a hash of the content and why it was made
    (published, price_changed, manual). Identical content never makes a new version, so outbox replays are harmless.
    Files live in private storage and are served by `GET /v1/cars/:slug/report.pdf` (attachment, no-store) only
    while the verified listing is live; an unpublished car's report is no longer downloadable, and a republished car
    gets a new listing with its own reference. Admins see the current version on the review page and can make it
    again by hand (`POST /v1/ops/verified/:id/report-pdf`) if a generation failed.
26. **Notifications (phase 8)** cover the spec's 8 events through the existing notification centre, from outbox events
    (replays never notify twice): (1) submission → every admin; (2) inspector assigned (or re-booked) → that inspector;
    (3) inspection started and (4) completed → admins, plus QC's verdict; (5) correction request → the seller, with the
    admin's note; (6) approval → the seller, once (approval publishes at once, so there is no separate "live" message;
    a later "publish again" has its own); (7) published → the buyer listing and saved-search alerts (the existing
    alerts work for verified cars), admins told; (8) PDF made → on the car page at once, admins told of every version,
    the seller of the first. Sellers also hear about rejection, the agreed amount and unpublishing. Messages to
    sellers and buyers never carry the registration or the TrustDrive id. The seller's own page links to the live
    car and its PDF.
27. **Access control** is enforced by the API on every verified-listing endpoint and tested as a matrix: the back
    office (`/ops/verified/*`) is admin-only (signed out 401, everyone else 403, including QC and inspectors); the
    seller portal shows a seller only their own submissions (others get 404); the inspector portal is for inspectors
    and only their own jobs (another inspector gets 404 on every job route); the seller's original photos open for
    the seller, admins and the inspector of an open job only; buyers get published cars and their PDF only. Refused
    calls change nothing.

## Consequences

- The existing quick "get a direct offer" flow and the four routes are untouched; `CasesService.intake` is shared so
  a verified submission opens (or joins) the seller lead in the same transaction.
- Admins can only review a submission once photos are complete, so the review queue never shows half-filled cars.
- The seller's lead stays `evaluated` while the car is listed: the verified route is recorded on the submission, not as
  a route decision, so the routing rules and the four existing routes are unchanged.
