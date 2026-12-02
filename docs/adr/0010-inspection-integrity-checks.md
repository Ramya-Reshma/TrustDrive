# ADR 0010: Inspection integrity (fraud) checks

Date: 2026-12-02 · Status: accepted

## Context

Roadmap risk R4 is inspection fraud: the wrong car, reused photos and odometer tampering. We already
had several protections:

- the in-app camera;
- GPS and time on check-in and photos;
- a VIN photo;
- odometer history;
- the QC four-eyes rule;
- a few simple flags at sync time (`identity_mismatch`, `odometer_lower_than_history`, `duplicate_image`).

What was missing:

- **Reuse across inspections went unseen.** A photo of one car passed off as another, or last month's
  photos submitted again, was invisible because duplicates were only checked within one inspection.
- **Flags had no weight.** They were plain labels with no severity and nothing stopping approval.
- **No per-inspector view.** Nobody could see which inspectors kept producing suspicious inspections.

## Decisions

1. **Server-side picture hash.** After upload, each inspection photo gets a 64-bit difference hash
   (dHash: greyscale, 9×8, compare neighbours) computed with `sharp` from the stored file. The hash is
   kept on `media.media_objects.phash`. It is computed on the server, never trusted from the device.
   Files that are not images are marked `not_an_image` and skipped.
2. **Pure rules in the domain, facts from the API.** `packages/domain/src/integrity.ts` decides; the
   `IntegrityService` gathers the facts.

   | Signal | Severity |
   |---|---|
   | Plate seen ≠ the job's car; chassis number ≠ the one on record | critical |
   | Identical file used in another inspection, of any car | critical |
   | Same picture (≤ 5 differing bits) as a photo of **another** car | critical |
   | Odometer more than 100 km below a verified earlier reading (inspection or document, recorded before this inspection arrived; seller declarations don't count) | critical |
   | Photo taken more than a day before the visit | critical |
   | Photo taken 1 h – 1 day before the visit | warning |
   | The same picture used for several shots | warning |
   | Photo more than 1 km from the check-in point (only when check-in accuracy is ≤ 200 m) | warning |
   | No check-in | warning |
   | No odometer | warning |
   | Odometer far from the seller's figure (> 10,000 km and > 20 %) | warning |
   | More than 20 % of photos without GPS | info |
   | Over 40,000 km a year | info |

   Flags are **grouped**: one per matching inspection, one per set of identical pictures, one per kind of
   time or place problem. In the browser check, a whole inspection of reused pictures produced hundreds of
   rows before grouping; it now produces two.
3. **When the checks run.**
   - When an inspection is submitted with all its photos (outbox event `inspection.submitted`), so the QC
     queue shows counts early.
   - Again when QC claims it, because photos may have arrived since.
   - On demand, from the **Run again** button.

   Results are upserted per (inspection, code, subject).
   - A flag no longer detected becomes `resolved`, for example after a reshoot.
   - A resolved flag that comes back is opened again.
   - A **cleared** flag stays cleared.
4. **Critical flags block approval.** `qc/decision` with `approved` returns `409 INTEGRITY_FLAGS_OPEN`
   while any critical flag is open. The reviewer can request a reshoot or reject the inspection, or ask a
   QC lead to clear the flag. Clearing needs a written reason (at least 10 characters) and is audited.
   - Warnings: any QC reviewer may clear them.
   - Critical flags: only someone with `inspection.job.manage` (QC lead, ops manager) may clear them.
   - The inspector who did the inspection can never clear its flags.
5. **Inspector integrity page** (`/ops/integrity`, QC leads and ops managers). It shows, per inspector,
   over 30, 90 or 180 days:
   - inspections, approved and rejected;
   - reshoot rate;
   - inspections with critical flags, and how many of those flags were cleared.

   Inspectors with flagged inspections are listed first.

## Consequences

- **Reuse is caught across the whole archive.** Reused photos are found across every inspection ever
  done, not just within one.
- **Approval needs a recorded decision.** An inspection with a serious signal cannot be approved without
  a named person's written reason.
- **The cross-archive comparison is a full scan.** It XORs the 64-bit hash against every inspection photo
  (`bit_count`). That is fine for tens of thousands of photos. Past a few hundred thousand, move to a
  BK-tree or banded LSH index on the hash.
- **The dHash has limits.** It survives re-encoding and resizing, but not heavy crops or mirror images.
  A stronger perceptual hash, or embeddings, can replace it behind the same column.
- **Still not covered:**
  - no "same inspector, same seller" collusion signal yet;
  - no VAHAN/registry lookups for the odometer and owner history (needs an integration partner);
  - the inspector app on a real device is still to be verified.
