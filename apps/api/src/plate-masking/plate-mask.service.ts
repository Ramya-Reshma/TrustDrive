import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PLATE_VISIBLE_SHOTS } from '@trust-drive/domain';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type DbOrTrx, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { STORAGE, type Storage } from '../media/storage';
import { AuditService } from '../platform/audit.service';
import { loadPlateDetectionConfig } from './config';
import { PlateDetector } from './detector';
import { MaskingError, type MaskedImage, type MaskRegion } from './masker';
import { loadPlateMaskConfig } from './mask-config';
import { PlateMaskingPipeline, type PlateMaskingResult } from './pipeline';

const PERMISSION = 'media.plate_mask.review';
const URL_TTL_SECONDS = 300;

const policySchema = z.object({
  PLATE_MASK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(3),
  PLATE_MASK_BATCH: z.coerce.number().int().min(1).max(500).default(20),
});

type MaskRow = {
  id: string;
  original_media_id: string;
  version: number;
  status: string;
  attempts: number;
  row_version: number;
  masked_media_id: string | null;
};

/**
 * Plate masking in the app (docs/plate-masking/). Front, rear and corner photos (inspection shots and seller photos)
 * get a masked copy made in the background; the ORIGINAL is never changed and stays visible to sellers (their own),
 * the assigned inspector and back-office staff. Buyers and dealers only ever get a copy a person approved
 * (status public_approved): nothing is approved automatically.
 *
 * Logs carry ids and codes only: never a registration number, a storage key or a URL of an original.
 */
@Injectable()
export class PlateMaskService {
  private readonly logger = new Logger('PlateMasking');
  private pipeline: PlateMaskingPipeline | null = null;
  private readonly policy = policySchema.parse(Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('PLATE_MASK_'))));

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
  ) {}

  /** Tests (and tools) can supply a pipeline, e.g. with a fake model. */
  usePipeline(p: PlateMaskingPipeline | null) {
    this.pipeline = p;
  }

  private getPipeline(): PlateMaskingPipeline {
    if (!this.pipeline) {
      const detection = loadPlateDetectionConfig();
      this.pipeline = new PlateMaskingPipeline(new PlateDetector(detection), loadPlateMaskConfig(), { maxInputPixels: detection.maxInputPixels });
    }
    return this.pipeline;
  }

  // ------------------------------------------------------------------ background job (media.plate_mask, every minute)

  /** Job step 1: queue every plate-showing original (new uploads and photos already live) that has no masking yet. */
  async scan(): Promise<number> {
    const shots = [...PLATE_VISIBLE_SHOTS];
    const r = await sql`
      insert into media.photo_masks (original_media_id, version, source)
      select m.id, 1, 'model'
        from media.media_objects m
       where m.status in ('uploaded', 'processed')
         and m.mime like 'image/%'
         and m.owner_context_type in ('inspection', 'seller_photo')
         and (exists (select 1 from inspection.inspection_media im where im.media_id = m.id and im.shot_code = any(${shots}::text[]))
              or exists (select 1 from acquisition.submission_photos sp where sp.media_id = m.id and sp.slot = any(${shots}::text[]) and sp.replaced_at is null))
         and not exists (select 1 from media.photo_masks pm where pm.original_media_id = m.id)
      on conflict do nothing`.execute(this.db);
    return Number(r.numAffectedRows ?? 0);
  }

  /** Job step 2: process queued versions (claimed with SKIP LOCKED, so several workers can run). */
  /** `only`: restrict to these originals (tools and tests that must not touch other queued photos). */
  async processDue(limit = this.policy.PLATE_MASK_BATCH, only?: string[]): Promise<{ processed: number; review: number; failed: number; retrying: number }> {
    const counts = { processed: 0, review: 0, failed: 0, retrying: 0 };
    const claimed = await sql<MaskRow>`
      update media.photo_masks set status = 'processing', attempts = attempts + 1, updated_at = now(), row_version = row_version + 1
       where id in (
         select id from media.photo_masks
          where ((status = 'pending' and (next_attempt_at is null or next_attempt_at <= now()))
             or (status = 'processing' and updated_at < now() - interval '10 minutes'))
            and (${only ?? null}::uuid[] is null or original_media_id = any(${only ?? null}::uuid[]))
          order by created_at
          limit ${limit}
          for update skip locked)
      returning id, original_media_id, version, status, attempts, row_version, masked_media_id`.execute(this.db);
    for (const row of claimed.rows) {
      const status = await this.processOne(row);
      if (status === 'processed') counts.processed++;
      else if (status === 'manual_review') counts.review++;
      else if (status === 'failed') counts.failed++;
      else counts.retrying++;
    }
    return counts;
  }

  /** Runs one version through detection and masking; returns the status it ends in. Never throws. */
  private async processOne(row: MaskRow): Promise<string> {
    let result: PlateMaskingResult | null = null;
    let errorCode: string | null = null;
    let stored: string | null = null;
    try {
      const original = await this.db.selectFrom('media.media_objects').select(['bucket', 'object_key', 'uploaded_by']).where('id', '=', row.original_media_id).executeTakeFirst();
      const body = original ? await this.storage.read(original.bucket as 'private', original.object_key) : null;
      if (!original || !body) {
        errorCode = 'ORIGINAL_MISSING';
      } else {
        result = await this.getPipeline().process(body);
        if (result.image) stored = await this.storeMasked(this.db, row, result.image, original.uploaded_by);
        errorCode = result.error?.code ?? null;
      }
    } catch {
      errorCode = 'PROCESSING_ERROR';
    }

    const outcome = result?.outcome ?? 'failed';
    let status: string;
    let nextAttempt: Date | null = null;
    if (outcome === 'masked') status = 'processed';
    else if (outcome === 'masked_review' || outcome === 'review') status = 'manual_review';
    else if (row.attempts < this.policy.PLATE_MASK_MAX_ATTEMPTS) {
      status = 'pending';
      nextAttempt = new Date(Date.now() + 60_000 * 2 ** (row.attempts - 1));
    } else status = 'failed';

    await this.db
      .updateTable('media.photo_masks')
      .set({
        status: status as 'processed',
        outcome,
        masked_media_id: stored,
        model_version: result?.detection.model_version ?? null,
        review_reasons: result?.review_reasons ?? ['detection_failed'],
        detection: result ? JSON.stringify(detectionSummary(result)) : null,
        regions: result?.image ? JSON.stringify(result.image.regions) : null,
        last_error_code: errorCode,
        next_attempt_at: nextAttempt,
        updated_at: new Date(),
        row_version: sql`row_version + 1`,
      })
      .where('id', '=', row.id)
      .where('status', '=', 'processing')
      .execute();
    this.logger.log(`mask ${row.id} v${row.version}: ${status}${errorCode ? ` (${errorCode})` : ''}`);
    return status;
  }

  /** Saves a masked copy as a new private media object (key holds ids only, never a registration). */
  private async storeMasked(db: DbOrTrx, row: { id: string; original_media_id: string; version: number }, img: MaskedImage, uploadedBy: string): Promise<string> {
    const key = `masked/${row.original_media_id}/v${row.version}-${img.sha256.slice(0, 12)}.${img.ext}`;
    await this.storage.put('private', key, img.body, img.mime);
    const m = await db
      .insertInto('media.media_objects')
      .values({
        id: randomUUID(),
        bucket: 'private',
        object_key: key,
        mime: img.mime,
        bytes: img.body.length,
        sha256: img.sha256,
        sensitivity: 'internal',
        owner_context_type: 'plate_mask',
        owner_context_id: row.id,
        uploaded_by: uploadedBy,
        status: 'processed',
        uploaded_at: new Date(),
        phash: null,
        phash_status: null,
      })
      .onConflict((oc) => oc.column('object_key').doUpdateSet({ bytes: img.body.length }))
      .returning('id')
      .executeTakeFirstOrThrow();
    return m.id;
  }

  // ------------------------------------------------------------------ back office

  async list(actor: Actor, q: { status?: string; limit?: number; offset?: number }) {
    this.authz.require(actor, PERMISSION);
    let query = this.db
      .selectFrom('media.photo_masks as pm')
      .leftJoin('inspection.inspection_media as im', 'im.media_id', 'pm.original_media_id')
      .leftJoin('acquisition.submission_photos as sp', 'sp.media_id', 'pm.original_media_id')
      .select(['pm.id', 'pm.original_media_id', 'pm.version', 'pm.status', 'pm.outcome', 'pm.review_reasons', 'pm.attempts', 'pm.last_error_code', 'pm.source', 'pm.created_at', 'pm.updated_at', 'pm.row_version', 'im.shot_code', 'sp.slot'])
      .where('pm.status', '<>', 'superseded');
    if (q.status) query = query.where('pm.status', '=', q.status as 'pending');
    const rows = await query
      .orderBy(sql`case pm.status when 'manual_review' then 0 when 'processed' then 1 when 'failed' then 2 else 3 end`)
      .orderBy('pm.updated_at', 'desc')
      .limit(Math.min(q.limit ?? 50, 200))
      .offset(q.offset ?? 0)
      .execute();
    const counts = await this.db.selectFrom('media.photo_masks').select(['status', sql<number>`count(*)::int`.as('n')]).where('status', '<>', 'superseded').groupBy('status').execute();
    return {
      data: rows.map((r) => ({ ...r, shot: r.shot_code ?? r.slot ?? null, shot_code: undefined, slot: undefined })),
      counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    };
  }

  /** Staff view: the raw original (plate visible) beside the masked copy, with the detection details. */
  async view(actor: Actor, id: string) {
    this.authz.require(actor, PERMISSION);
    const pm = await this.db.selectFrom('media.photo_masks').selectAll().where('id', '=', id).executeTakeFirst();
    if (!pm) throw Errors.notFound('Photo');
    const [original, masked, versions, shot] = await Promise.all([
      this.db.selectFrom('media.media_objects').select(['bucket', 'object_key']).where('id', '=', pm.original_media_id).executeTakeFirstOrThrow(),
      pm.masked_media_id ? this.db.selectFrom('media.media_objects').select(['bucket', 'object_key']).where('id', '=', pm.masked_media_id).executeTakeFirst() : undefined,
      this.db
        .selectFrom('media.photo_masks as v')
        .leftJoin('identity.users as u', 'u.id', 'v.decided_by')
        .select(['v.id', 'v.version', 'v.status', 'v.source', 'v.outcome', 'v.decided_at', 'v.decision_note', 'u.name as decided_by_name', 'v.created_at'])
        .where('v.original_media_id', '=', pm.original_media_id)
        .orderBy('v.version', 'desc')
        .execute(),
      this.db
        .selectFrom('inspection.inspection_media')
        .select('shot_code')
        .where('media_id', '=', pm.original_media_id)
        .unionAll(this.db.selectFrom('acquisition.submission_photos').select('slot as shot_code').where('media_id', '=', pm.original_media_id))
        .executeTakeFirst(),
    ]);
    return {
      id: pm.id,
      original_media_id: pm.original_media_id,
      version: pm.version,
      row_version: pm.row_version,
      status: pm.status,
      source: pm.source,
      outcome: pm.outcome,
      review_reasons: pm.review_reasons,
      attempts: pm.attempts,
      last_error_code: pm.last_error_code,
      model_version: pm.model_version,
      detection: pm.detection,
      regions: pm.regions,
      shot: shot?.shot_code ?? null,
      original_url: await this.storage.presignDownload(original.bucket as 'private', original.object_key, URL_TTL_SECONDS),
      masked_url: masked ? await this.storage.presignDownload(masked.bucket as 'private', masked.object_key, URL_TTL_SECONDS) : null,
      decision: pm.decided_at ? { at: pm.decided_at, note: pm.decision_note } : null,
      versions,
      actions: actionsFor(pm.status, !!pm.masked_media_id),
    };
  }

  /** A person approves the masked copy: from now on buyers and dealers get it (and only it). */
  async approve(actor: Actor, id: string, body: { row_version: number; note?: string | null }, meta: RequestMeta) {
    this.authz.require(actor, PERMISSION);
    const refresh = await this.db.transaction().execute(async (trx) => {
      const pm = await this.lock(trx, id, body.row_version);
      if (!['processed', 'manual_review'].includes(pm.status) || !pm.masked_media_id) {
        throw new AppError('INVALID_TRANSITION', 409, 'Only a masked photo waiting for review can be approved');
      }
      await trx.updateTable('media.photo_masks').set({ status: 'superseded', updated_at: new Date(), row_version: sql`row_version + 1` }).where('original_media_id', '=', pm.original_media_id).where('status', '=', 'public_approved').execute();
      await trx
        .updateTable('media.photo_masks')
        .set({ status: 'public_approved', decided_by: actor.userId, decided_at: new Date(), decision_note: body.note ?? null, updated_at: new Date(), row_version: sql`row_version + 1` })
        .where('id', '=', id)
        .execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'plate_mask.approved', entityType: 'photo_mask', entityId: id, after: { version: pm.version, original_media_id: pm.original_media_id }, meta });
      return { original: pm.original_media_id, masked: pm.masked_media_id };
    });
    await this.refreshPublished(refresh.original, id, refresh.masked);
    return this.view(actor, id);
  }

  /** The cover is wrong or incomplete: back to manual review (an approved copy is withdrawn from buyers at once). */
  async reject(actor: Actor, id: string, body: { row_version: number; note: string }, meta: RequestMeta) {
    this.authz.require(actor, PERMISSION);
    await this.db.transaction().execute(async (trx) => {
      const pm = await this.lock(trx, id, body.row_version);
      if (!['processed', 'manual_review', 'public_approved'].includes(pm.status)) throw new AppError('INVALID_TRANSITION', 409, 'This version cannot be rejected');
      await trx
        .updateTable('media.photo_masks')
        .set({ status: 'manual_review', decided_by: actor.userId, decided_at: new Date(), decision_note: body.note, updated_at: new Date(), row_version: sql`row_version + 1` })
        .where('id', '=', id)
        .execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'plate_mask.rejected', entityType: 'photo_mask', entityId: id, before: { status: pm.status }, after: { version: pm.version, note: body.note }, meta });
    });
    return this.view(actor, id);
  }

  /** Runs the automatic masking again as a new version (the current one, even if approved, is withdrawn). */
  async retry(actor: Actor, id: string, body: { row_version: number }, meta: RequestMeta) {
    this.authz.require(actor, PERMISSION);
    const next = await this.db.transaction().execute(async (trx) => {
      const pm = await this.lock(trx, id, body.row_version);
      const created = await this.newVersion(trx, pm, { source: 'model', status: 'pending', createdBy: actor.userId });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'plate_mask.retried', entityType: 'photo_mask', entityId: created.id, before: { id, version: pm.version, status: pm.status }, after: { version: created.version }, meta });
      return created.id;
    });
    return this.view(actor, next);
  }

  /**
   * A person draws or corrects the covers (rectangles or 4-point polygons; wrong detections are simply left out).
   * The masked copy is made again from the ORIGINAL, never from an earlier masked copy, as a new version that still
   * needs approval. An empty list needs `confirmed_no_plate`: the photo shows no plate at all.
   */
  async correct(actor: Actor, id: string, body: { row_version: number; regions: MaskRegion['polygon'][]; confirmed_no_plate?: boolean }, meta: RequestMeta) {
    this.authz.require(actor, PERMISSION);
    if (body.regions.length === 0 && !body.confirmed_no_plate) throw Errors.validation('Draw at least one cover, or confirm that the photo shows no plate');
    const pm0 = await this.db.selectFrom('media.photo_masks').select(['original_media_id']).where('id', '=', id).executeTakeFirst();
    if (!pm0) throw Errors.notFound('Photo');
    const original = await this.db.selectFrom('media.media_objects').select(['bucket', 'object_key', 'uploaded_by']).where('id', '=', pm0.original_media_id).executeTakeFirstOrThrow();
    const body0 = await this.storage.read(original.bucket as 'private', original.object_key);
    if (!body0) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'The original photo could not be read');
    let img: MaskedImage;
    try {
      img = await this.getPipeline().render(body0, body.regions.map((polygon) => ({ polygon, source: 'manual' })), { confirmedNoPlate: body.confirmed_no_plate === true });
    } catch (err) {
      throw Errors.validation(err instanceof MaskingError ? `The covers could not be drawn (${err.code})` : 'The covers could not be drawn');
    }
    const next = await this.db.transaction().execute(async (trx) => {
      const pm = await this.lock(trx, id, body.row_version);
      const created = await this.newVersion(trx, pm, { source: 'manual', status: 'processed', createdBy: actor.userId });
      const masked = await this.storeMasked(trx, created, img, original.uploaded_by);
      await trx
        .updateTable('media.photo_masks')
        .set({ masked_media_id: masked, outcome: 'masked', regions: JSON.stringify(img.regions), review_reasons: [] })
        .where('id', '=', created.id)
        .execute();
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'plate_mask.corrected',
        entityType: 'photo_mask',
        entityId: created.id,
        before: { id, version: pm.version, status: pm.status },
        after: { version: created.version, covers: img.regions.length, confirmed_no_plate: body.confirmed_no_plate === true },
        meta,
      });
      return created.id;
    });
    return this.view(actor, next);
  }

  private async lock(trx: Trx, id: string, rowVersion: number) {
    const pm = await trx.selectFrom('media.photo_masks').select(['id', 'original_media_id', 'version', 'status', 'row_version', 'masked_media_id']).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!pm) throw Errors.notFound('Photo');
    if (pm.row_version !== rowVersion) throw Errors.versionConflict(pm.row_version);
    if (pm.status === 'superseded') throw new AppError('INVALID_TRANSITION', 409, 'A newer version of this photo exists');
    return pm;
  }

  /** Withdraws every current version of the original (approved included) and opens a new one. */
  private async newVersion(trx: Trx, pm: { original_media_id: string }, o: { source: 'model' | 'manual'; status: 'pending' | 'processed'; createdBy: string }) {
    await trx
      .updateTable('media.photo_masks')
      .set({ status: 'superseded', updated_at: new Date(), row_version: sql`row_version + 1` })
      .where('original_media_id', '=', pm.original_media_id)
      .where('status', '<>', 'superseded')
      .execute();
    const max = await trx.selectFrom('media.photo_masks').select(sql<number>`max(version)`.as('v')).where('original_media_id', '=', pm.original_media_id).executeTakeFirstOrThrow();
    return trx
      .insertInto('media.photo_masks')
      .values({ original_media_id: pm.original_media_id, version: Number(max.v) + 1, source: o.source, status: o.status, created_by: o.createdBy })
      .returning(['id', 'version', 'original_media_id'])
      .executeTakeFirstOrThrow();
  }

  /** Cars already live that use this photo now show the newly approved masked copy. */
  private async refreshPublished(originalId: string, maskId: string, maskedMediaId: string) {
    const masked = await this.db.selectFrom('media.media_objects').select(['object_key', 'mime']).where('id', '=', maskedMediaId).executeTakeFirstOrThrow();
    const rows = await this.db.selectFrom('listing.listing_media').select(['listing_id', 'public_key']).where('source_media_id', '=', originalId).execute();
    const ext = masked.mime === 'image/png' ? 'png' : masked.mime === 'image/webp' ? 'webp' : 'jpg';
    for (const r of rows) {
      const key = `l/${r.listing_id}/${maskedMediaId}.${ext}`;
      await this.storage.copy({ bucket: 'private', key: masked.object_key }, { bucket: 'public', key });
      await this.db.updateTable('listing.listing_media').set({ public_key: key, mask_id: maskId }).where('listing_id', '=', r.listing_id).where('source_media_id', '=', originalId).execute();
    }
  }
}

function actionsFor(status: string, hasCopy: boolean): string[] {
  if (status === 'superseded') return [];
  const a: string[] = [];
  if ((status === 'processed' || status === 'manual_review') && hasCopy) a.push('approve');
  if (status === 'processed' || status === 'manual_review' || status === 'public_approved') a.push('reject');
  if (status !== 'processing') a.push('retry', 'correct');
  return a;
}

/** What is kept of a detection: geometry and confidences for staff. Never characters (there is no OCR). */
function detectionSummary(r: PlateMaskingResult) {
  const d = r.detection;
  return {
    status: d.status,
    plate_count: d.plate_count,
    plates: d.plates.map((p) => ({ polygon: p.polygon, confidence: p.confidence, needs_review: p.needs_review })),
    ignored: d.ignored.map((p) => ({ box: p.detected_box, confidence: p.confidence })),
    image: d.image,
    orientation_corrected: d.orientation_corrected,
    processing_ms: d.processing_ms,
    error: d.error,
  };
}
