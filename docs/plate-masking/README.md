# Plate masking module

Finds Indian number plates in vehicle photos so they can be covered with an opaque TrustDrive plate. Detection only:
the characters are never read (no OCR). Code: `apps/api/src/plate-masking/`. Decisions: `00-architecture-report.md`,
`01-model-selection.md`.

Status: **phase 1 (detection) done**. Masking, storage, jobs, review UI and buyer-portal rules come in later phases.

## Setup

```sh
pnpm install
pnpm --filter @trust-drive/api run plate:download-model   # 7.5 MB, SHA-256 checked, saved under models/ (git-ignored)
```

Model: open-image-models `yolo-v9-t-640-license-plates-end2end` (MIT), ONNX, run on CPU by `onnxruntime-node`.

## Try it

```sh
pnpm --filter @trust-drive/api run plate:detect -- path/to/photo.jpg
```

Prints a JSON result per photo. Use only sample or consented photos.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PLATE_MODEL_PATH` | `models/plate/yolo-v9-t-640-license-plates-end2end.onnx` | ONNX file; relative to the repo root |
| `PLATE_MODEL_VERSION` | `open-image-models/…@sha256:c3c1026c` | stored with every result |
| `PLATE_CONFIDENCE_LOW` | `0.25` | below: ignored (kept in `ignored` for inspectors); no plate above it: manual review |
| `PLATE_CONFIDENCE_HIGH` | `0.6` | at or above: masked; between low and high: masked and flagged for manual review |
| `PLATE_BOX_PADDING` | `0.12` | growth of each box on every side, as a fraction of its width and height |
| `PLATE_DETECT_TIMEOUT_MS` | `20000` | decode + inference limit |
| `PLATE_MAX_INPUT_BYTES` | 40 MB | larger files are refused |
| `PLATE_MAX_INPUT_PIXELS` | 80 MP | larger images are refused (decompression-bomb guard) |

## The result

`PlateDetector.detect(buffer)` never throws. It returns:
- `status`: `detected` | `low_confidence` | `no_plates` | `failed`;
- `needs_review`: true unless the status is `detected`;
- `plate_count` and `plates[]`, each with a padded `box`, a 4-point `polygon` (TL, TR, BR, BL), the raw `detected_box` and its `confidence`;
- the oriented image size, `orientation_corrected`, `detection_scale`, `model_version` and `processing_ms`;
- `error` with a code: `EMPTY_FILE`, `FILE_TOO_LARGE`, `UNSUPPORTED_FORMAT`, `CORRUPT_IMAGE`, `IMAGE_TOO_LARGE`, `MODEL_LOAD_FAILED`, `INFERENCE_FAILED` or `TIMEOUT`.

Coordinates are full-resolution pixels after EXIF rotation. The photo is letterboxed down to 640 × 640 for the model, and the boxes are mapped back.

## Tests

```sh
pnpm --filter @trust-drive/api exec vitest run src/test/plate-detect.test.ts
```

A fake model covers the geometry and every failure path. The real-model test runs only when the model has been downloaded.

## Known limitations (phase 1)

- **Boxes only.** The model gives axis-aligned boxes, not corners. Tilted plates get a padded rectangle that covers them; a perspective fit needs a corner or OBB model later.
- **Not trained on Indian plates.** Accuracy on real Indian photos is not measured yet (phase 7 needs sample photos).
- **Small plates in very large photos.** The whole photo is scaled to 640 px, so a plate that is a tiny part of a large photo can be missed. That case goes to review (`no_plates`), never to public.
- **False boxes.** On synthetic test images the model also boxed the car body with low confidence. Low confidence always means manual review.
- **Timeouts.** A timed-out inference keeps running in the background until it finishes; it cannot be cancelled.

## Masking (phase 2)

`PlateMaskingPipeline.process(original)` detects, then draws an opaque cover over every plate at or above the low threshold:
- **at or above `PLATE_CONFIDENCE_HIGH`**: masked (`outcome: masked`);
- **between low and high**: masked and flagged (`masked_review`, reason `low_confidence_plate`);
- **below low**: not masked, recorded in `detection.ignored` for inspectors;
- **no box above low**: no copy is made (`review`, reason `no_plate_found`);
- **any error**: `failed`.

The cover is a filled 4-point polygon (sharp SVG composite) with the TrustDrive logo (`PLATE_BRAND_LOGO_PATH`, if the file exists) or "TRUST DRIVE" text. Edges are made fully opaque (no anti-aliased fringe), and every cover is checked by rendering it over black and over white. Output keeps the input format, upright, with no EXIF/GPS. Masking always starts from the ORIGINAL.

## In the app (phases 3 to 6)

**Where it runs.** The worker job `media.plate_mask` runs every minute:
1. It queues every front, rear and corner photo (inspection shots and seller photos), including ones already live (the backfill).
2. It masks a batch (`PLATE_MASK_BATCH`), retrying failures with back-off up to `PLATE_MASK_MAX_ATTEMPTS`.

**Data.** Migration `0035_plate_masking.sql` adds:
- `media.photo_masks`: one row per original and version, with status `pending → processing → processed | manual_review | failed`, then `public_approved` (only through a person) or `superseded`;
- `listing.listing_media.mask_id`.

Masked copies are new private media objects (`owner_context_type = 'plate_mask'`); originals are never changed. The undo file `src/db/migrations-down/0035_plate_masking.down.sql` is hand-written, tested inside a rolled-back transaction, and never run automatically.

**Who sees what.**

| Who | Front, rear and corner photos |
|---|---|
| Seller | Their own originals, unchanged |
| Inspector, QC, admin | Original (plate visible) beside the masked copy, at `/ops/plate-masks` (permission `media.plate_mask.review`: `qc_reviewer`, `qc_lead`, `admin`, `super_admin`) |
| Buyers: `/v1/cars`, listing photos, report PDF | Only an approved masked copy; otherwise the photo is hidden |
| Dealers: auction pages, trade marketplace | Only an approved masked copy, by a signed URL of the copy; otherwise hidden |

Publishing (stock listings and verified listings) copies the approved masked copy, never the original. If a copy is rejected or replaced, the photo disappears from buyers at once (public reads check that the mask is still approved). Approving a new version swaps it into live listings.

**Review actions.** Each of these is audited:
- **Approve**: only for a version with a masked copy.
- **Reject**: needs a note; withdraws an approved copy.
- **Mask again**: a new automatic version.
- **Correct**: `POST /v1/ops/plate-masks/:id/correct` with 4-point regions, re-drawn from the original as a new version that still needs approval. The drawing tool in the UI is not built yet.
