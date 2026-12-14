import { Inject, Injectable } from '@nestjs/common';
import type { SubmissionApproveBody } from '@trust-drive/contracts';
import { listingMachine, listingSlug, listingSubmissionMachine, needsPlateMask, publicTextProblems, sellerPhotoLabel, VERIFIED_PUBLIC_PHOTOS_MIN } from '@trust-drive/domain';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import sharp from 'sharp';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { JobsService } from '../inspection/jobs.service';
import { ListingsService } from '../listing/listings.service';
import { STORAGE, type Storage } from '../media/storage';
import { approvedMasks, outsiderFile } from '../plate-masking/approved';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { inspectorPhotoLabel } from './report-view';
import { ReviewService } from './review.service';

type PublicPhoto = { listing_id: string; source_media_id: string; public_key: string; label: string; position: number; mask_id: string | null };
/** media_id: the original (seller or inspector photo); file_*: what is published (the approved masked copy for plate-showing views). */
type Choice = { media_id: string; object_key: string; bucket: 'private' | 'public'; mime: string; label: string; file_id: string; mask_id: string | null };

/**
 * The admin's final decision on a verified listing (ADR 0016, phase 5). Approval publishes the car straight away from
 * the same vehicle record: a 'verified' listing at the agreed amount, with the remarks, highlights and photos the
 * admin chose, holding the car's single sales-channel lock like every other route. Public photos are copies without
 * file metadata (camera, location); the seller's and inspector's originals are never changed. The listing never
 * carries the registration number or the TrustDrive id.
 */
@Injectable()
export class FinalApprovalService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    private readonly review: ReviewService,
    private readonly jobs: JobsService,
    private readonly listings: ListingsService,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  /** pending_final_approval → approved → published, in one transaction. */
  async approve(actor: Actor, id: string, body: SubmissionApproveBody, meta: RequestMeta) {
    this.authz.require(actor, 'verified_listing.manage');
    const s = await this.submission(this.db, id);
    if (s.status !== 'pending_final_approval') throw Errors.invalidTransition(s.status, 'approve');
    const report = await this.approvedReport(this.db, s.inspection_job_id);
    if (!s.final_price_paise) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'Set the final agreed amount before approving');
    const highlights = [...new Set(body.highlights)];
    // Text buyers will read must not carry the registration, the TrustDrive id or contact details.
    const ids = await this.db.selectFrom('vehicle.vehicles').select(['registration_normalized', 'td_number']).where('id', '=', s.vehicle_id).executeTakeFirstOrThrow();
    const problems = [...new Set([body.public_remarks ?? '', ...highlights].flatMap((t) => publicTextProblems(t, { registration: ids.registration_normalized, tdNumber: ids.td_number })))];
    if (problems.length) throw Errors.validation(`Remarks and highlights are shown to buyers. ${problems.join('. ')}.`);
    const chosen = await this.choose(this.db, s, report.inspection_id, body.photo_media_ids);

    const listingId = randomUUID();
    const photos = await this.copyPublic(listingId, chosen);
    await this.db.transaction().execute(async (trx) => {
      const now = new Date();
      await this.review.move(trx, actor, id, 'approve', body.version, body.note ?? null, {
        approved_at: now,
        approved_by: actor.userId,
        inspection_report_id: report.id,
        public_remarks: body.public_remarks || null,
        highlights,
        public_photo_media_ids: body.photo_media_ids,
        updated_at: now,
      });
      await this.outbox.add(trx, { aggregateType: 'listing_submission', aggregateId: id, eventType: 'listing_submission.approved', payload: { submission_id: id } });
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'listing_submission.approved',
        entityType: 'listing_submission',
        entityId: id,
        after: { report_id: report.id, final_price_paise: Number(s.final_price_paise), photos: body.photo_media_ids.length, highlights, plates_checked: true },
        meta,
      });
      await this.publishListing(trx, actor, id, listingId, photos, highlights, report.id, meta);
    });
    return this.review.view(actor, id);
  }

  /** After an unpublish: the same approved choices go live again as a new listing (a withdrawn listing is final). */
  async publishAgain(actor: Actor, id: string, body: { version: number; note?: string }, meta: RequestMeta) {
    this.authz.require(actor, 'verified_listing.manage');
    const s = await this.submission(this.db, id);
    if (s.status !== 'approved') throw Errors.invalidTransition(s.status, 'publish');
    if (s.version !== body.version) throw Errors.versionConflict(s.version);
    const report = await this.db
      .selectFrom('inspection.inspection_reports')
      .select(['id', 'inspection_id', 'superseded_by'])
      .where('id', '=', s.inspection_report_id!)
      .executeTakeFirstOrThrow();
    if (report.superseded_by) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'A newer inspection report exists. Review the car again before publishing.');
    const chosen = await this.choose(this.db, s, report.inspection_id, s.public_photo_media_ids);
    const listingId = randomUUID();
    const photos = await this.copyPublic(listingId, chosen);
    await this.db.transaction().execute(async (trx) => {
      await this.publishListing(trx, actor, id, listingId, photos, s.highlights, report.id, meta, { version: body.version, note: body.note ?? null });
    });
    return this.review.view(actor, id);
  }

  /** Takes the car off sale. The submission stays approved, so it can go live again. */
  async unpublish(actor: Actor, id: string, body: { version: number; reason: string }, meta: RequestMeta) {
    this.authz.require(actor, 'verified_listing.manage');
    await this.db.transaction().execute(async (trx) => {
      const s = await this.submission(trx, id);
      if (s.status !== 'published' || !s.listing_id) throw Errors.invalidTransition(s.status, 'unpublish');
      const listing = await trx.selectFrom('listing.listings').select(['status']).where('id', '=', s.listing_id).forUpdate().executeTakeFirstOrThrow();
      // A buyer's live reservation or test drive is dealt with on the listing first; only a plain live listing is withdrawn here.
      if (listing.status !== 'published') throw new AppError('INVALID_TRANSITION', 409, `The listing is ${listing.status}; sort that out before unpublishing`);
      await this.review.move(trx, actor, id, 'unpublish', body.version, body.reason, { updated_at: new Date() });
      await this.transitions.apply(trx, {
        machine: listingMachine,
        table: ['listing', 'listings'],
        id: s.listing_id,
        event: 'withdraw',
        actorUserId: actor.userId,
        reason: body.reason,
        set: { ended_at: new Date(), end_reason: body.reason },
      });
      await this.listings.releaseChannelLock(trx, s.listing_id);
      await this.outbox.add(trx, { aggregateType: 'listing_submission', aggregateId: id, eventType: 'listing_submission.unpublished', payload: { submission_id: id, listing_id: s.listing_id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing_submission.unpublished', entityType: 'listing_submission', entityId: id, after: { listing_id: s.listing_id, reason: body.reason }, meta });
    });
    return this.review.view(actor, id);
  }

  /**
   * Another inspection after QC approved the last one: a new job with the chosen inspector, and the submission goes
   * back to inspector_assigned. The previous inspector loses access to the seller's photos.
   */
  async requestReinspection(
    actor: Actor,
    id: string,
    body: { version: number; inspector_id: string; scheduled_start: string; address: string; instructions?: string; reason: string },
    meta: RequestMeta,
  ) {
    this.authz.require(actor, 'verified_listing.manage');
    if (new Date(body.scheduled_start).getTime() < Date.now() - 60 * 60_000) throw Errors.validation('Choose an inspection time in the future');
    try {
      await this.db.transaction().execute(async (trx) => {
        const s = await this.review.move(trx, actor, id, 'request_reinspection', body.version, body.reason, { updated_at: new Date() });
        await this.jobs.replaceUnstarted(trx, actor, s.case_id, 'Replaced by the verified-listing reinspection booking', meta);
        const jobId = await this.jobs.scheduleEvaluation(
          trx,
          actor,
          s.case_id,
          { case_version: null, scheduled_start: body.scheduled_start, address: body.address, assignee_id: body.inspector_id },
          meta,
          { reinspection: true, instructions: body.instructions || null, templateCode: 'verified' },
        );
        await trx.updateTable('acquisition.listing_submissions').set({ inspection_job_id: jobId }).where('id', '=', id).execute();
        await this.outbox.add(trx, {
          aggregateType: 'listing_submission',
          aggregateId: id,
          eventType: 'listing_submission.inspector_assigned',
          payload: { submission_id: id, job_id: jobId, inspector_id: body.inspector_id, reinspection: true },
        });
        await this.audit.record(trx, {
          actorUserId: actor.userId,
          action: 'listing_submission.reinspection_requested',
          entityType: 'listing_submission',
          entityId: id,
          after: { job_id: jobId, inspector_id: body.inspector_id, scheduled_start: body.scheduled_start, reason: body.reason },
          meta,
        });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'inspection_jobs_active_case_uq')) {
        throw new AppError('INVALID_TRANSITION', 409, 'This car has an inspection that is already under way. Finish or cancel it under Inspections first.');
      }
      throw err;
    }
    return this.review.view(actor, id);
  }

  // ---------------------------------------------------------------- helpers
  private async submission(db: DbOrTrx, id: string) {
    const s = await db
      .selectFrom('acquisition.listing_submissions as s')
      .innerJoin('vehicle.makes as mk', 'mk.id', 's.make_id')
      .innerJoin('vehicle.models as md', 'md.id', 's.model_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 's.city_id')
      .select([
        's.id',
        's.status',
        's.version',
        's.vehicle_id',
        's.case_id',
        's.seller_party_id',
        's.city_id',
        's.mfg_year',
        's.final_price_paise',
        's.inspection_job_id',
        's.inspection_report_id',
        's.listing_id',
        's.highlights',
        's.public_photo_media_ids',
        'mk.name as make',
        'md.name as model',
        'ct.name as city',
      ])
      .where('s.id', '=', id)
      .executeTakeFirst();
    if (!s) throw Errors.notFound('Submission');
    return s;
  }

  /** The QC-approved, current report of the submission's job. */
  private async approvedReport(db: DbOrTrx, jobId: string | null) {
    const r = jobId
      ? await db
          .selectFrom('inspection.inspection_reports')
          .select(['id', 'inspection_id'])
          .where('job_id', '=', jobId)
          .where('superseded_by', 'is', null)
          .orderBy('version', 'desc')
          .limit(1)
          .executeTakeFirst()
      : undefined;
    if (!r) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'This car has no QC-approved inspection report');
    return r;
  }

  /**
   * The photos buyers will see, in the admin's order: the seller's current originals and the inspector's own photos of
   * this inspection. Document, plate and key shots are never offered; front, rear and corner views only as their approved
   * masked copy (plate masking), never the original.
   */
  private async choose(db: DbOrTrx, s: { id: string }, inspectionId: string, ids: string[]): Promise<Choice[]> {
    if (new Set(ids).size !== ids.length) throw Errors.validation('Each photo can be chosen once');
    if (ids.length < VERIFIED_PUBLIC_PHOTOS_MIN) throw Errors.validation(`Choose at least ${VERIFIED_PUBLIC_PHOTOS_MIN} photos for buyers`);
    const [seller, inspector, items] = await Promise.all([
      db
        .selectFrom('acquisition.submission_photos as p')
        .innerJoin('media.media_objects as m', 'm.id', 'p.media_id')
        .select(['p.media_id', 'p.slot', 'm.object_key', 'm.bucket', 'm.mime'])
        .where('p.submission_id', '=', s.id)
        .where('p.replaced_at', 'is', null)
        .where('m.status', 'in', ['uploaded', 'processed'])
        .execute(),
      db
        .selectFrom('inspection.inspection_media as im')
        .innerJoin('media.media_objects as m', 'm.id', 'im.media_id')
        .select(['im.media_id', 'im.shot_code', 'im.item_code', 'm.object_key', 'm.bucket', 'm.mime'])
        .where('im.inspection_id', '=', inspectionId)
        .where('m.status', 'in', ['uploaded', 'processed'])
        .where('m.mime', 'like', 'image/%')
        .execute(),
      db
        .selectFrom('inspection.checklist_items as ci')
        .innerJoin('inspection.inspections as i', 'i.template_id', 'ci.template_id')
        .select(['ci.code', 'ci.label'])
        .where('i.id', '=', inspectionId)
        .execute(),
    ]);
    const labels = new Map(items.map((i) => [i.code, i.label]));
    const pool = new Map<string, Choice>();
    // Front, rear and corner views show the plate: only their approved masked copy can be published.
    const heldBack = new Set<string>();
    const approved = await approvedMasks(db, [...seller.filter((p) => needsPlateMask(p.slot)), ...inspector.filter((p) => needsPlateMask(p.shot_code))].map((p) => p.media_id));
    const add = (p: { media_id: string; object_key: string; bucket: 'private' | 'public'; mime: string }, shot: string | null, label: string) => {
      const f = outsiderFile(p, shot, approved);
      if (!f) heldBack.add(p.media_id);
      else pool.set(p.media_id, { media_id: p.media_id, object_key: f.object_key, bucket: f.bucket, mime: f.mime, label, file_id: f.file_id, mask_id: f.mask_id });
    };
    for (const p of seller) add(p, p.slot, sellerPhotoLabel(p.slot));
    for (const p of inspector) add(p, p.shot_code, inspectorPhotoLabel(p, labels));
    return ids.map((mid) => {
      const c = pool.get(mid);
      if (!c && heldBack.has(mid)) throw Errors.validation('Front, rear and corner views can be published only once their masked copy is approved (Plate masking); documents, plates and keys never');
      if (!c) throw Errors.validation('Choose photos from this car’s submission or its inspection');
      return c;
    });
  }

  /**
   * Public copies, re-encoded without metadata (EXIF location, camera serial) and turned upright. Written before the
   * transaction; if it fails the copies are simply unreferenced. Originals stay as uploaded.
   */
  private async copyPublic(listingId: string, chosen: Choice[]): Promise<PublicPhoto[]> {
    const out: PublicPhoto[] = [];
    for (const [i, c] of chosen.entries()) {
      const original = await this.storage.read(c.bucket, c.object_key);
      if (!original) throw new AppError('LISTING_NOT_ELIGIBLE', 409, `Photo “${c.label}” could not be read; choose another`);
      // Never publish a file we could not clean: an unreadable image is refused rather than copied as it is.
      const { body, ext, mime } = await stripMetadata(original, c.mime).catch(() => {
        throw new AppError('LISTING_NOT_ELIGIBLE', 409, `Photo “${c.label}” is not a readable image; leave it out`);
      });
      const key = `l/${listingId}/${c.file_id}.${ext}`;
      await this.storage.put('public', key, body, mime);
      out.push({ listing_id: listingId, source_media_id: c.media_id, public_key: key, label: c.label, position: i, mask_id: c.mask_id });
    }
    return out;
  }

  /** Creates and publishes the 'verified' listing and moves the submission to published. */
  private async publishListing(
    trx: Trx,
    actor: Actor,
    id: string,
    listingId: string,
    photos: PublicPhoto[],
    highlights: string[],
    reportId: string,
    meta: RequestMeta,
    republish?: { version: number; note: string | null },
  ) {
    const s = await this.submission(trx, id);
    const now = new Date();
    const n = (await sql<{ n: string }>`select platform.next_number('LST') as n`.execute(trx)).rows[0]!.n;
    try {
      await trx
        .insertInto('listing.listings')
        .values({
          id: listingId,
          listing_number: n,
          vehicle_id: s.vehicle_id,
          channel: 'verified',
          audience: 'public',
          case_id: s.case_id,
          seller_party_id: s.seller_party_id,
          inventory_unit_id: null,
          inspection_report_id: reportId,
          city_id: s.city_id,
          hub_id: null,
          slug: listingSlug({ year: s.mfg_year, make: s.make, model: s.model, city: s.city }, listingId),
          title: `${s.mfg_year} ${s.make} ${s.model}`,
          highlights,
          created_by: actor.userId,
        })
        .execute();
    } catch (err) {
      if (isUniqueViolation(err, 'listings_live_vehicle_uq')) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'This car already has a live listing on another route');
      throw err;
    }
    await trx.insertInto('listing.listing_prices').values({ listing_id: listingId, price_paise: Number(s.final_price_paise), set_by: actor.userId, reason: 'Final agreed amount' }).execute();
    await this.transitions.recordInitial(trx, listingMachine.name, listingId, 'draft', actor.userId);
    await this.transitions.apply(trx, {
      machine: listingMachine,
      table: ['listing', 'listings'],
      id: listingId,
      event: 'publish',
      actorUserId: actor.userId,
      set: { published_at: now, plates_checked_by: actor.userId, expires_at: null },
    });
    try {
      await trx.insertInto('vehicle.vehicle_channel_locks').values({ vehicle_id: s.vehicle_id, holder_type: 'listing', holder_id: listingId }).execute();
    } catch (err) {
      if (isUniqueViolation(err, 'vehicle_channel_locks_active_uq')) throw new AppError('VEHICLE_CHANNEL_LOCKED', 409, 'This car is already live on another sales channel');
      throw err;
    }
    await trx.insertInto('listing.listing_media').values(photos).execute();

    if (republish) {
      await this.review.move(trx, actor, id, 'publish', republish.version, republish.note, { listing_id: listingId, updated_at: now });
    } else {
      // Automatic step straight after approval: same transaction, no separate version check.
      await this.transitions.apply(trx, {
        machine: listingSubmissionMachine,
        table: ['acquisition', 'listing_submissions'],
        id,
        event: 'publish',
        actorUserId: actor.userId,
        reason: 'Published automatically on final approval',
        set: { listing_id: listingId, updated_at: now },
      });
    }
    await this.outbox.add(trx, { aggregateType: 'listing', aggregateId: listingId, eventType: 'listing.published', payload: { listing_id: listingId, vehicle_id: s.vehicle_id } });
    await this.outbox.add(trx, { aggregateType: 'listing_submission', aggregateId: id, eventType: 'listing_submission.published', payload: { submission_id: id, listing_id: listingId, republish: !!republish } });
    await this.audit.record(trx, {
      actorUserId: actor.userId,
      action: 'listing_submission.published',
      entityType: 'listing_submission',
      entityId: id,
      after: { listing_id: listingId, listing_number: n, photos: photos.length, price_paise: Number(s.final_price_paise) },
      meta,
    });
  }
}

/** Re-encodes an image without any metadata, applying the camera's orientation first. */
export async function stripMetadata(buf: Buffer, mime: string): Promise<{ body: Buffer; ext: string; mime: string }> {
  const img = sharp(buf, { failOn: 'error' }).rotate();
  if (mime === 'image/png') return { body: await img.png().toBuffer(), ext: 'png', mime };
  if (mime === 'image/webp') return { body: await img.webp({ quality: 90 }).toBuffer(), ext: 'webp', mime };
  return { body: await img.jpeg({ quality: 90, mozjpeg: true }).toBuffer(), ext: 'jpg', mime: 'image/jpeg' };
}
