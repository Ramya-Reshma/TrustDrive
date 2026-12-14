import { Logger } from '@nestjs/common';
import type { VerifiedPublicReport } from '@trust-drive/contracts';
import { conditionLabel, PLATE_VISIBLE_SHOTS, type Severity } from '@trust-drive/domain';
import { sql, type SqlBool } from 'kysely';
import { AppError } from '../common/errors';
import type { DbOrTrx } from '../db/database';

/**
 * What buyers may see (ADR 0016, phase 6). Public responses are built from explicit key lists, and a verified
 * listing's page is checked against the car's own registration and TrustDrive id before it leaves the API.
 */

/**
 * SQL condition on a `listing.listing_media` row (alias `alias`) for everything buyers read: a plate-showing view
 * (front, rear, corners, from the inspection or the seller's own photos) is shown only when the row carries a masked
 * copy that is STILL approved. Rows published before plate masking (no mask), and copies later rejected or replaced,
 * are hidden at once.
 */
export function outsiderVisibleListingMedia(alias: string) {
  const src = sql.ref(`${alias}.source_media_id`);
  const mask = sql.ref(`${alias}.mask_id`);
  const shots = [...PLATE_VISIBLE_SHOTS];
  return sql<SqlBool>`((not exists (select 1 from inspection.inspection_media pv_im where pv_im.media_id = ${src} and pv_im.shot_code = any(${shots}::text[]))
    and not exists (select 1 from acquisition.submission_photos pv_sp where pv_sp.media_id = ${src} and pv_sp.slot = any(${shots}::text[])))
    or exists (select 1 from media.photo_masks pv_pm where pv_pm.id = ${mask} and pv_pm.original_media_id = ${src} and pv_pm.status = 'public_approved'))`;
}

/** Keeps only the listed keys, in that order; anything added to the source object later never leaks. */
export function pickKeys<T extends object, K extends readonly string[]>(source: T, keys: K): { [P in K[number]]: unknown } {
  const out = {} as Record<string, unknown>;
  for (const k of keys) out[k] = (source as Record<string, unknown>)[k] ?? null;
  return out as { [P in K[number]]: unknown };
}

const TONE = { ok: 'good', minor: 'average', major: 'poor', na: 'unknown' } as const;

/**
 * The 10 checks of a verified listing, from the immutable QC-approved report it was published with (QC's changes
 * already applied), and the remarks the admin approved. No inspector notes, no item notes.
 */
export async function verifiedPublicReport(db: DbOrTrx, listingId: string, reportId: string): Promise<VerifiedPublicReport> {
  const [report, sub] = await Promise.all([
    db
      .selectFrom('inspection.inspection_reports as r')
      .innerJoin('inspection.inspections as i', 'i.id', 'r.inspection_id')
      .innerJoin('inspection.checklist_templates as t', 't.id', 'i.template_id')
      .select(['r.internal_payload', 'i.template_id', 't.code as template_code'])
      .where('r.id', '=', reportId)
      .executeTakeFirstOrThrow(),
    db.selectFrom('acquisition.listing_submissions').select(['public_remarks']).where('listing_id', '=', listingId).executeTakeFirst(),
  ]);
  const items = await db
    .selectFrom('inspection.checklist_items as ci')
    .innerJoin('inspection.checklist_sections as cs', 'cs.id', 'ci.section_id')
    .select(['ci.code', 'ci.label', 'cs.label as section'])
    .where('ci.template_id', '=', report.template_id)
    .orderBy('cs.position')
    .orderBy('ci.position')
    .execute();
  const answers = new Map(
    ((report.internal_payload as { answers?: { itemCode: string; severity: Severity | null }[] }).answers ?? []).map((a) => [a.itemCode, a.severity]),
  );
  return {
    listed_by: 'TrustDrive',
    remarks: sub?.public_remarks ?? null,
    checks: items.map((it) => {
      const sev = answers.get(it.code) ?? 'na';
      return { label: it.label, section: it.section, condition: conditionLabel(report.template_code, sev), tone: TONE[sev] };
    }),
  };
}

const log = new Logger('PublicPrivacy');
const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Last line of defence: refuses to send a public response that contains the car's registration or TrustDrive id in
 * any spacing. A hit is a bug or bad data, so the request fails (and is logged) rather than leaking.
 */
export function assertNoIdentifiers(body: unknown, ids: { registration: string | null; tdNumber: string }, where: string) {
  const text = compact(JSON.stringify(body));
  const reg = ids.registration ? compact(ids.registration) : '';
  const hit = (reg.length >= 4 && text.includes(reg)) || text.includes(compact(ids.tdNumber));
  if (hit) {
    log.error(`Blocked a public response with a vehicle identifier (${where})`);
    throw new AppError('INTERNAL', 500, 'This car can’t be shown right now');
  }
}
