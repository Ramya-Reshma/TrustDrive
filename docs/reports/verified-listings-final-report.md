# TrustDrive verified listings: final report

Branch `phase-13-verified-listings` · 8 commits (`632c0cf` … phase 9) plus a merge of `main` · design record: [ADR 0016](../adr/0016-verified-listings.md)

A seller submits a car with 20 original photos. An admin reviews it, agrees the final price and books an inspector.
The inspector checks the car against the seller's photos and files the 10-item report. QC approves it, the admin gives
final approval, and the car is published straight away as **"Listed by TrustDrive"**, with a branded PDF report for
buyers. It is one connected flow on one vehicle record, added beside the four existing sales routes, which are
unchanged.

## Features completed

| Area | What works |
|---|---|
| Seller portal | Phone sign-in (first sign-in creates the account). The submission form has 20 fixed photo slots with previews, replace and remove before submitting, and JPEG/PNG/WebP up to 10 MB. Sellers track status with a full history, see correction notes and resubmit, and get links to the live car and its PDF once published. |
| Vehicle record | One permanent TrustDrive id per vehicle (`TD-NNNNNN`, set by the database, cannot be changed), stored apart from the registration. One active submission per car. The seller's details fill gaps in the vehicle record and never overwrite it. |
| Original photos | Stored unaltered in private storage; replaced photos keep their rows. Every staff view is logged. Admins and the assigned inspector see the same files byte for byte. |
| Admin back office | Nine status tiles, and search by TD id, registration, seller, phone or make and model. The review page shows both identifiers, the seller's contact, the 20 photos, and the price and status history. Admins can start a review, request corrections, reject, set the final price, assign an inspector, request another inspection, approve and publish, unpublish, publish again, and make the PDF again. |
| Pricing | The admin sets the final agreed amount; the expected amount is the seller's. Every change keeps the previous and new amount, who, when and the remark, in an append-only table. Changes after publishing update the live listing and the PDF. |
| Inspector | Web portal and phone app. Shows only the inspector's own jobs, with both identifiers, the admin's instructions and the seller's 20 originals (while the job is open). Check-in records the location. The 10-item checklist is rated Good / Average / Poor / Not verified; a close-up photo is required for Poor, plus the odometer photo and any extra photos. Private notes are kept apart from remarks for buyers. |
| QC and final approval | The existing QC flow covers verified inspections. The admin sees the 10 answers (with any QC change), the registration match, the odometer against the seller's kilometres, and the seller's photos side by side with the inspector's. Approval needs the final price and a check that no number plate is readable. |
| Publishing | A fifth listing channel, `verified`, made from the same vehicle and lead. It holds the car's single sales-channel lock, so a car can't be live on two routes. Public photos are copies re-encoded without metadata (EXIF, location). |
| Buyer side | "Listed by TrustDrive" badge and a filter. Cards and pages are built from fixed allow-lists. The page shows the 10 checks and the approved remarks. It never shows the registration (not even masked), the TrustDrive id, seller details or inspector notes. Buyers can ask questions, book test drives and save searches. |
| PDF report | A branded 2-page A4 PDF made with PDFKit, automatically on publishing and when the price changes. Versions are kept append-only, with a random public reference. Downloadable only while the car is live. |
| Privacy enforcement | (1) Text written for buyers is refused at approval if it contains a registration, a TD id, a phone number or an email. (2) Public pages are checked against the car's own identifiers before they are sent. (3) The finished PDF is read back word by word and checked before it is stored. |
| Notifications | All 8 events in the spec, through the existing notification centre (see ADR point 26). |
| Access control | Enforced on every endpoint by the API and tested as a matrix (see ADR point 27). |

## Database migrations

| Migration | What it adds |
|---|---|
| `0023_verified_listings.sql` | `vehicles.td_number` (sequence, permanence trigger, backfilled), `listing_submissions`, `submission_photos`, append-only `submission_price_history`, permissions `verified_listing.manage` and `verified_listing.price` (admin only) |
| `0024_verified_review.sql` | `inspection_jobs.instructions` (for the assigned inspector only) and `listing_submissions.inspection_job_id` (the current booking) |
| `0025_verified_inspection.sql` | The 10-item `verified` checklist template, web-portal inspections (`channel`, nullable device), `public_remarks`, a per-template tyre-readings switch |
| `0026_verified_final_approval.sql` | Listing channel `verified` and its constraint; on submissions: approval, report, listing, remarks, highlights and photo choice, with consistency checks |
| `0027_listing_report_pdfs.sql` | Append-only `listing_report_pdfs` (version, reference, file, size, SHA-256, content hash, reason) |

## API endpoints

All under `/v1`. Each one checks permissions on the server.

**Seller (signed-in customer, own submissions only)**
- `POST /me/listing-submissions` (idempotent), `GET /me/listing-submissions`, `GET /me/listing-submissions/:id`, `PUT /me/listing-submissions/:id` (resubmit after corrections)

**Admin (`verified_listing.manage`; final price also needs `verified_listing.price`)**
- `GET /ops/verified/summary`, `GET /ops/verified/inspectors`, `GET /ops/verified`, `GET /ops/verified/:id`
- `POST /ops/verified/:id/start-review`, `…/request-correction`, `…/reject`, `PUT …/final-price`, `POST …/assign-inspector`
- `POST …/approve` (publishes at once), `…/request-reinspection`, `…/unpublish`, `…/publish`, `…/report-pdf`

**Inspector (`inspection.perform`, own jobs only)**
- `GET /inspector/summary`, `GET /inspector/jobs`, `GET /inspector/jobs/:id`
- `POST /inspector/jobs/:id/start`, `PUT …/report`, `POST …/photos`, `DELETE …/photos/:mediaId`, `POST …/submit`
- Extended: `GET /inspector/sync` (TD id, instructions, verified flag) and `GET /media/:id/url` (the assigned inspector may open the seller's photos while the job is open)

**Public**
- `GET /cars?listed_by=trustdrive`, `GET /cars/:slug` (verified cars carry `verified` and `report_pdf_url`), `GET /cars/:slug/report.pdf`

## Files

The diff from `632c0cf^` touches 71 files (about 9,200 lines added), plus this report and the end-to-end test.

**Created (37)**
- API: `verified/{verified.module, submissions.service, review.service, final-approval.service, inspection-link, report-view}.ts`, `inspection/portal.service.ts`, `listing/{public-view, report-pdf.service}.ts`, migrations 0023–0027
- API tests: `test/verified-{listings, review, inspection, final, buyer, pdf, access, e2e}.test.ts`
- Shared: `packages/domain/src/verified.ts` (+ test), `packages/contracts/src/verified.ts`
- Web: `sell/listing`, `my-submissions/[id]`, `ops/verified` (list, review page, `final.tsx`), `inspector` (layout, dashboard, job page); components `listing-form`, `photo-grid`
- Phone app: `apps/inspector/src/SellerPhotos.tsx`
- Docs: `docs/adr/0016-verified-listings.md`, this report

**Modified (35)**
- API:
  - `acquisition/cases.service` (shared intake; booking a reinspection for an evaluated lead)
  - inspection `jobs`, `qc`, `sync`, `templates` and module (status sync, verified template, web channel)
  - `listing/listings.service` and module (verified channel, allow-listed public shape, guards, PDF route)
  - `media/{media.service, storage}` (inspector photo access, `put`)
  - `platform/transition.service` (history timestamps keep their order inside one transaction)
  - `db/types`, `app.module`, `package.json` (pdfkit 0.20.2), test fixtures
- Web: buyer pages (`buy`, `cars/[slug]`, car card), back office (`ops/layout`, `ops/listings/[id]`), `sell`, `account`, shell, ui, upload
- Phone app: `InspectionScreen.tsx`, `store.ts`
- Shared: contracts (`commerce`, `index`, `inspection`), domain (`inspection`, `permissions`, `index`)

## Test results (final run)

| Suite | Result |
|---|---|
| API (Vitest against PostgreSQL, real HTTP) | **136 / 136 passed** (29 files, after merging main: all routes including the four existing ones and PR #12) |
| Shared rules (`packages/domain`) | **82 / 82 passed** |
| Typecheck | Web, phone app and contracts: clean. API: clean (built with `nest build`) |
| Builds | `pnpm run build` (packages, API, web incl. lint): clean |

The verified-listing tests in that run:

| File | Tests | Covers |
|---|---|---|
| `verified-listings` | 5 | Submission, 20 photos, TD ids, one active submission per car |
| `verified-review` | 6 | Admin dashboard, search, price history (append-only), corrections, booking, rejection |
| `verified-inspection` | 4 | Inspector-only access, web report, QC outcomes, phone-app path |
| `verified-final` | 4 | Report review, approve-and-publish, clean photo copies, price sync, unpublish and republish, reinspection |
| `verified-buyer` | 3 | Allow-listed public shape, 10 checks, no identifiers anywhere a buyer looks, text checks, page guard |
| `verified-pdf` | 3 | Contents and leaks of the PDF, versions, download rules, the file-level check |
| `verified-access` | 2 | All 8 notifications; access matrix across 8 kinds of user |
| `verified-e2e` | 6 | **The spec's 19-step scenario** and its 6 negative scenarios |

### The mandatory scenario (all 19 steps pass, in `verified-e2e.test.ts`)

1. Seller registers and logs in (phone and code). 2–3. Submits the details with 20 original photos.
4. A `TD-NNNNNN` id is generated, stored apart from the registration and cannot be changed (the spec's `TD-000125` is the format; the number comes from the database sequence).
5. The admin is notified and sees the submission in the queue. 6. Sees the registration and the TD id.
7. Sets the final price twice; both changes are recorded with who, when and the remark. 8. Assigns an inspector.
9. The inspector is notified and sees the job. 10. Sees both identifiers and the 20 originals, byte-identical to the seller's files, EXIF intact.
11. Checks in, rates the 10 items and uploads odometer and extra photos. 12. Submits (then QC approves).
13. The admin reviews the report (10 items, registration match, odometer, photos). 14–15. Approves; the car is published automatically and is in the buyer search.
16. The buyer sees the TrustDrive badge and no registration or TD id. 17. No seller name, phone or notes, and the private endpoints are refused.
18. The buyer downloads the PDF (`application/pdf`, attachment).
19. The PDF contains the car, price, km, fuel, city, highlights, the 10 checks and the approved remarks. It does not contain the registration, TD id, seller name or phone, private notes, item notes or photo metadata.

**Negative scenarios, all passing:**
- Rejected cars never appear in buyer listings, and pending ones neither; a rejected car can't be approved or published afterwards.
- An inspector can't reach another inspector's car on the portal, the photos or the phone sync.
- Buyers get nothing private (back office, submissions, seller photos, inspection photos, inspection detail, inspector jobs).
- Only admins approve or publish, through the verified route only (the generic listing tools refuse it).
- PDF links never expose private files: the link is an API route, not a storage key; the file isn't public; unsigned reads and path tricks are refused; the link stops working when the car is unpublished.

The browser was used to check each phase at phone width (375 px), with real data in the dev database (TD-000002 is live with its PDF).

## Remaining issues and notes

1. **Logo:** `apps/web/public/brand/trust-drive-logo.png` is not in the repository, so the PDF draws the wordmark as vector shapes. Adding the PNG will need a small change to embed it.
2. **Number plates are not blurred automatically.** Originals are never altered, so the admin confirms that no plate is readable in the photos chosen for buyers (as on the other routes).
3. **Rupee sign:** the PDF's standard fonts have no ₹, so prices print as "Rs. 8,20,000". Embedding a Unicode font would fix this.
4. **Phone app:** the verified checklist and the seller-photo viewer typecheck and use the same tested API, but haven't been tried on a phone.
5. **File picker:** the browser pane can't open a file chooser, so photo uploads from the picker were not clicked through by hand. The API path is covered by the tests, and the dev demo used the page's own upload calls.
6. **Extra seller message:** a seller also gets the older generic "Inspection report ready" message from the lead flow when QC approves. It is harmless but redundant for verified cars.
7. **Seller lead status:** the lead stays `evaluated` while the car is listed; the verified route lives on the submission, not as a route decision (ADR 0016), so the routing rules are unchanged.
8. **Dev data:** TD-000002's PDF version 1 was made from the wrong folder during the Phase 7 backfill and its file was removed. Version 2 is the one served. This affects the dev database only.
9. **Merged with `main`** (PRs #1–#12 were already merged there): the verified-listing migrations are numbered 0023–0027 after main's 0021–0022, and 7 overlapping files were reconciled (see the merge commit).
