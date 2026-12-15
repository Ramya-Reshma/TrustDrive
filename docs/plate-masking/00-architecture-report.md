# Plate masking module: Step 0 architecture report

Status: draft for approval. No code has been changed. Based on `main` at 19634f7.

## 1. The main conflict: the stack is not FastAPI/React

The spec assumes a FastAPI (Python) backend and a React frontend. The real project is:

| Part | What it is | Version |
|---|---|---|
| Monorepo | pnpm workspaces | Node 22.23.5, TypeScript 5.9.3 |
| API and worker | NestJS (`apps/api`), with jobs in `worker.ts` | @nestjs/core 11.2.12 |
| Database | PostgreSQL 16 through Kysely; plain SQL migrations (`0001`–`0034`) | kysely 0.28.20 |
| Background jobs | pg-boss, plus a transactional outbox | pg-boss 10.4.2 |
| Image processing | sharp, already used to strip metadata | sharp 0.34.4 |
| Validation and contracts | zod in `packages/contracts`; rules in `packages/domain` | zod 3.25.76 |
| Web (customer, dealer, ops) | Next.js App Router (`apps/web`) | next 15.5.29, React 19 |
| Inspector app | Expo / React Native (`apps/inspector`) | expo ~58.1, RN 0.88.1 |
| Python | available on this machine only, **not used anywhere in the project** | 3.11.9 |

I won't build a second, FastAPI backend: that would mean "rebuilding existing modules". You need to choose one of these options:

- **A. Everything in Node (recommended).** Run detection with `onnxruntime-node` on an exported ONNX model. Do the masking, branding, blur and thumbnails with `sharp`. The masking runs as a pg-boss job in the existing worker. It's one language and one deployment, and it uses the existing auth, audit and tests. Training and exporting the model stay in Python as offline scripts under `tools/plate-model/`, and nothing in production depends on them.
- **B. A small Python inference service.** FastAPI and OpenCV, internal-only and called by the Node worker over HTTP. Choose this if you want to use the Python and Ultralytics tooling directly at runtime. The cost is a second service to deploy, monitor and secure.

## 2. What exists today (the integration surface)

**Vehicle record.** In `vehicle.vehicles`, `registration_normalized` holds the plate number in plain text. `td_number` is internal and never public. The public APIs already leave the registration out.

**Photo records**
- `media.media_objects` stores id, bucket (`private` or `public`), object_key, mime, bytes, sha256, sensitivity (`internal` or `restricted`), the owner context, uploaded_by, status and uploaded_at.
- The upload contexts are `case_submission`, `vehicle_document`, `inspection`, `expense_invoice`, `dealer_document` and `seller_photo`. The allowed types are jpeg, png, webp, pdf and mp4.
- `inspection.inspection_media` links a photo to an inspection, with `shot_code` (for example `front`, `rear`, `reg_plate`), `item_code`, a damage mark, a timestamp and GPS.
- `listing.listing_media` (listing_id, source_media_id, public_key, label, position) lists the copies that are actually public.

**Upload flow** (`apps/api/src/media/`)
1. `POST /v1/media/upload-slots` returns a presigned PUT URL. Every upload goes to the **private** bucket.
2. `POST /v1/media/:id/complete` checks the size and sha256.
3. `GET /v1/media/:id/url` returns a short-lived presigned GET URL, checked against role and context.

**Storage** (`storage.ts`) is a `Storage` port with two drivers:
- `LocalStorage` (dev and test, `.storage/`, HMAC-signed `/v1/dev-storage` URLs);
- S3-compatible storage (Cloudflare R2).

It can presign, stat, read, put and copy. The public bucket is served without a signature, like a CDN.

**Inspection and QC flow** (`apps/api/src/inspection/`)
1. The inspector captures photos per shot.
2. The inspection is submitted.
3. The integrity checks run.
4. A QC reviewer claims a lease and approves or sends back.
5. The report is generated.

**Publishing photos today: the plate is never masked; it is left out.**
- `NON_PUBLIC_SHOTS = ['vin_plate','reg_plate','keys']` are never offered for publishing.
- Owner and stock listings: `listings.service.ts publish()` takes `plates_checked: true`, a checkbox ticked by a human. It records `plates_checked_by` and then **copies the original** into the public bucket. Front and rear photos can therefore show a readable plate today.
- Verified listings: `final-approval.service.ts` uses `public_photo_media_ids`, re-encodes with `stripMetadata()` (sharp, EXIF and GPS removed) and writes to the public bucket.
- The dealer auction pages (`dealer-auctions.service.ts`) presign the **private originals**, with the same shot filter. Dealers see unmasked front and rear photos.

**Roles:**
- customer, seller, dealer_member;
- inspector, senior_inspector;
- qc_reviewer, qc_lead;
- ops, pricing_manager, admin, finance, super_admin, dealer_kam.

Permissions are checked with `authz.require` against `packages/domain/src/permissions.ts`, scoped by city, and some actions need a second person.

## 3. Proposed integration points by phase

The spec's phases are mapped onto existing parts; nothing is replaced.

| Phase | Where it plugs in |
|---|---|
| 1. Model selection and detection | `apps/api/src/plate-masking/detector.ts`, behind a `PlateDetector` port: an ONNX driver, plus a fake driver for tests. Model weights are kept outside git and downloaded by a script, with a checksum. Offline training and evaluation go in `tools/plate-model/`. |
| 2. Data model | Migration `0035_plate_masking.sql`: `media.plate_mask_jobs` (status, model version, boxes, confidence, attempts, error code), plus a link from the processed media back to the original (`derived_from_media_id`, `variant`). Originals are never overwritten; a processed image is a new private `media_objects` row. Types go in `db/types.ts`, the contracts in `packages/contracts/src/plate-masking.ts`, and the status machine in `packages/domain`. |
| 3. Processing pipeline | A pg-boss queue `media.plate_mask`, queued from the outbox when an inspection photo or seller photo completes. Steps: detect → fail-closed decision → sharp compositing (a 100 % opaque TrustDrive branding panel, no blur) → EXIF stripped → stored as a new private object. |
| 4. Review (human in the loop) | Ops/QC endpoints: list photos that need review, approve, adjust the box by hand, reject. Permissions are new, `media.plate_mask.review` (qc_reviewer, qc_lead, admin). Pages go in `apps/web/src/app/ops/plate-masking/`. **Nothing becomes `PUBLIC_APPROVED` without a person.** |
| 5. Publishing | The two existing publish paths and the dealer auction photos switch from the original to the approved masked variant. A photo without an approved mask is refused, and the `plates_checked` checkbox is kept as an extra check. The `reg_plate`, `vin_plate` and `keys` shots stay non-public. |
| 6. Audit, logging and tests | `AuditService` for every decision. Logs carry ids only, never the registration or an original URL; a test checks the logs for both. Vitest suites come with synthetic test images, never real customer photos. |

**Files I expect to create:**
- `apps/api/src/plate-masking/` (module, detector port and drivers, masking service, review service, controller, job handler);
- `migrations/0035_plate_masking.sql`;
- `packages/contracts/src/plate-masking.ts`;
- `packages/domain/src/plate-masking.ts`;
- the web pages in `apps/web/src/app/ops/plate-masking/`;
- `tools/plate-model/` (Python scripts, only if option A or B needs them);
- tests and ADR 0018.

**Files I expect to modify:**
- `media.service.ts` (queue the job on completion);
- `listings.service.ts` and `final-approval.service.ts` (publish the masked variant);
- `dealer-auctions.service.ts` (show the masked variant);
- `jobs/queues.ts`, `worker.ts`, `app.module.ts`;
- `permissions.ts`;
- `db/types.ts`;
- `.env.example`;
- `README` and the runbook.

## 4. Risks and open questions

1. **Stack choice (option A or B):** see section 1.
2. **Model licences.** Most "Indian number plate" YOLO models are built on Ultralytics YOLOv5/v8/v11, which are **AGPL-3.0**. Serving one over the network may oblige us to publish our source, unless we buy an Ultralytics Enterprise licence. Datasets on Roboflow or Kaggle often carry their own licences, sometimes CC BY-NC (no commercial use). As the spec asks, I will list 2–3 candidates with their licences in Phase 1 and wait for your approval before using any.
3. **Migrations have no downgrade.** The project only moves forward, with SQL files tracked by filename. The spec's "upgrade/downgrade check" would need a hand-written `0035_plate_masking.down.sql` that is tested but never run automatically. Is that acceptable?
4. **Status names.** The spec's statuses (for example `PUBLIC_APPROVED`) will be stored in lower case, `public_approved`, to match every other machine in the project. Is that fine?
5. **Existing published photos** were copied unmasked. Should a backfill re-process live listings, or does the module apply to new publishes only?
6. **Dealer auction photos** are private originals today. Should dealers also see masked photos only? I would say yes, because dealers are outside TrustDrive.
7. **Test image path.** The spec says "<path>", but no path was given. Do you have sample photos to use? They would stay outside git; synthetic images are committed instead.
8. **Branding asset.** Which logo or panel design should be used for the opaque cover: an existing file, or a plain panel with the text "TrustDrive"?
9. **Performance on CPU.** ONNX on a CPU takes roughly 100–300 ms per photo. That is fine for a background job, but a GPU is not assumed.
10. **No OCR.** Detection finds the plate's box only, and the text is never read. The registration in `vehicle.vehicles` is not touched or matched.
