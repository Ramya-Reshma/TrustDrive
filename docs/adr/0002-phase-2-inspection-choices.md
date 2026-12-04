# ADR 0002: Phase 2 (inspection & QC) implementation choices

- **Status:** accepted
- **Date:** 2026-12-01

## 1. Sync protocol: ordered mutations with per-device ids, one transaction each
The inspector app sends a list of typed mutations (`START_INSPECTION`, `UPSERT_ANSWER`, `ATTACH_MEDIA`,
`SUBMIT_INSPECTION`, …). Each has a client-generated id stored under `device:<id>` in
`platform.idempotency_keys`, so replays return `duplicate`. Each mutation is applied in its own transaction.
Expected rejections (`ITEM_LOCKED`, `INSPECTION_INCOMPLETE`…) are final outcomes; an unexpected server
error releases the id and stops the batch (`RETRY_LATER` / `NOT_PROCESSED`) to preserve ordering.
Lease and assignment problems put the mutation into `inspection.inspection_quarantine`, never discarding field data.

## 2. Photos are attached before their bytes arrive
`ATTACH_MEDIA` only needs the upload slot to exist. An inspection submitted while photos are still
uploading becomes `submitted_pending_media` and is promoted to `submitted` by the `media.uploaded` outbox
event once every attached file is verified. QC therefore never sees an inspection with missing photos.

## 3. QC never edits inspector data
Adjustments are stored as `qc_findings` (original + adjusted value) and applied only when the report is
generated. Reports are immutable, versioned per vehicle, and the previous report gets `superseded_by`.

## 4. Scoring (versioned with the template)
Section score = max(0, 10 − Σ weight × penalty), with minor = 1 and major = 3. Tyres form a derived section;
damage marks lower the exterior score. Red flags (flood, structural damage, odometer tampering, tread below
1.6 mm, odometer lower than history) make a car ineligible for retail regardless of score. Retail also needs
overall ≥ 6 and core ≥ 6. **These thresholds are a starting point for the pricing/QC team to tune.**

## 5. Deferred
- PDF report rendering and number-plate blurring of photos: needed only when listings go public (Phase 4).
- Geofencing of check-in against the job address: needs geocoding (a maps-provider decision).
- Damage-diagram and OBD entry screens in the app (the API supports both), background upload while the
  app is closed, and on-device image compression.
- The inspector app has not been run on a physical device yet.

## 6. Brand
Web and app use the logo's palette (green `#1f9d3a`, black `#111111`, white) in a light-only theme so the
black lettering of the logo always sits on white. The official logo file is loaded from
`apps/web/public/brand/trust-drive-logo.png` when present; otherwise a matching text wordmark is shown.
