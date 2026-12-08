import type { SubmissionListingView, SubmissionReportView } from '@trust-drive/contracts';
import { conditionLabel, normalizeRegistration, sellerPhotoLabel } from '@trust-drive/domain';
import { currentPriceSql } from '../listing/listings.service';
import type { DbOrTrx } from '../db/database';

const words = (code: string) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Label of an inspector photo: the item it shows, or its shot. */
export function inspectorPhotoLabel(p: { shot_code: string | null; item_code: string | null }, items: Map<string, string>): string {
  if (p.item_code) return `${items.get(p.item_code) ?? words(p.item_code)} (close-up)`;
  if (p.shot_code === 'extra') return 'Extra photo';
  return p.shot_code ? (sellerPhotoLabel(p.shot_code) !== p.shot_code ? sellerPhotoLabel(p.shot_code) : words(p.shot_code)) : 'Photo';
}

/**
 * The latest inspection of the submission's current job, with QC's changes applied to the answers, for the admin's
 * final decision. Null until the inspector has started.
 */
export async function submissionReport(db: DbOrTrx, jobId: string | null, registration: string): Promise<SubmissionReportView | null> {
  if (!jobId) return null;
  const i = await db
    .selectFrom('inspection.inspections as i')
    .innerJoin('inspection.inspection_jobs as j', 'j.id', 'i.job_id')
    .innerJoin('inspection.checklist_templates as t', 't.id', 'i.template_id')
    .leftJoin('identity.users as u', 'u.id', 'i.inspector_id')
    .select([
      'i.id',
      'i.template_id',
      'i.channel',
      'i.status',
      'i.started_at',
      'i.submitted_at',
      'i.registration_seen',
      'i.odometer_km',
      'i.flags',
      'i.notes',
      'i.public_remarks',
      'j.job_number',
      't.code as template_code',
      'u.name as inspector_name',
    ])
    .where('i.job_id', '=', jobId)
    .orderBy('i.started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!i) return null;

  const [items, answers, adjustments, media, report] = await Promise.all([
    db
      .selectFrom('inspection.checklist_items as ci')
      .innerJoin('inspection.checklist_sections as cs', 'cs.id', 'ci.section_id')
      .select(['ci.id', 'ci.code', 'ci.label', 'cs.label as section'])
      .where('ci.template_id', '=', i.template_id)
      .orderBy('cs.position')
      .orderBy('ci.position')
      .execute(),
    db.selectFrom('inspection.inspection_answers').select(['item_id', 'severity', 'note']).where('inspection_id', '=', i.id).execute(),
    db
      .selectFrom('inspection.qc_findings as f')
      .innerJoin('inspection.qc_reviews as r', 'r.id', 'f.qc_review_id')
      .select(['f.target_ref', 'f.original_value', 'f.adjusted_value'])
      .where('f.inspection_id', '=', i.id)
      .where('f.finding', '=', 'adjust')
      .where('f.target_type', '=', 'item')
      .orderBy('r.created_at')
      .execute(),
    db
      .selectFrom('inspection.inspection_media as im')
      .innerJoin('media.media_objects as m', 'm.id', 'im.media_id')
      .select(['im.media_id', 'im.shot_code', 'im.item_code', 'im.captured_at'])
      .where('im.inspection_id', '=', i.id)
      .where('m.status', 'in', ['uploaded', 'processed'])
      .where('m.mime', 'like', 'image/%')
      .orderBy('im.captured_at')
      .execute(),
    db
      .selectFrom('inspection.inspection_reports')
      .select(['id', 'version', 'overall_score', 'red_flags', 'generated_at'])
      .where('inspection_id', '=', i.id)
      .orderBy('version', 'desc')
      .limit(1)
      .executeTakeFirst(),
  ]);
  const byItem = new Map(answers.map((a) => [a.item_id, a]));
  const labels = new Map(items.map((it) => [it.code, it.label]));
  const label = (sev: string | null) => (sev ? conditionLabel(i.template_code, sev as 'ok' | 'minor' | 'major' | 'na') : null);
  const seen = i.registration_seen ? normalizeRegistration(i.registration_seen) : null;

  return {
    inspection_id: i.id,
    job_number: i.job_number,
    channel: i.channel,
    status: i.status,
    inspector_name: i.inspector_name ?? null,
    started_at: i.started_at.toISOString(),
    submitted_at: i.submitted_at?.toISOString() ?? null,
    registration_seen: i.registration_seen,
    registration_matches: seen ? seen === normalizeRegistration(registration) : null,
    odometer_km: i.odometer_km,
    flags: i.flags,
    notes: i.notes,
    public_remarks: i.public_remarks,
    items: items.map((it) => {
      const a = byItem.get(it.id);
      const adj = adjustments.filter((x) => x.target_ref === it.code).pop();
      const severity = (adj ? adj.adjusted_value : (a?.severity ?? null)) as 'ok' | 'minor' | 'major' | 'na' | null;
      return {
        code: it.code,
        label: it.label,
        section: it.section,
        severity,
        condition: label(severity),
        qc_changed_from: adj ? label(adj.original_value as string | null) : null,
        note: a?.note ?? null,
      };
    }),
    photos: media.map((m) => ({ media_id: m.media_id, label: inspectorPhotoLabel(m, labels), shot_code: m.shot_code, item_code: m.item_code, captured_at: m.captured_at.toISOString() })),
    report: report
      ? { id: report.id, version: report.version, overall_score: Number(report.overall_score), red_flags: report.red_flags, generated_at: report.generated_at.toISOString() }
      : null,
  };
}

export async function submissionListing(db: DbOrTrx, listingId: string | null): Promise<SubmissionListingView | null> {
  if (!listingId) return null;
  const l = await db
    .selectFrom('listing.listings as l')
    .select(['l.id', 'l.listing_number', 'l.slug', 'l.status', 'l.published_at', currentPriceSql.as('price')])
    .where('l.id', '=', listingId)
    .executeTakeFirst();
  if (!l) return null;
  return { id: l.id, listing_number: l.listing_number, slug: l.slug, status: l.status, price_paise: Number(l.price), published_at: l.published_at?.toISOString() ?? null };
}
