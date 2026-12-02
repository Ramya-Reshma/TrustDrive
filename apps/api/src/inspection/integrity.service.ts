import { Inject, Injectable, Logger } from '@nestjs/common';
import type { IntegrityFlagView, InspectorIntegrityRow } from '@trust-drive/contracts';
import {
  INTEGRITY_POLICY,
  dhashFromPixels,
  identityFlags,
  odometerFlags,
  photoFlags,
  type IntegrityFlag,
  type PhotoFacts,
  type PhotoMatch,
} from '@trust-drive/domain';
import { sql } from 'kysely';
import sharp from 'sharp';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type DbOrTrx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { STORAGE, type Storage } from '../media/storage';
import { AuditService } from '../platform/audit.service';

/**
 * Inspection integrity (fraud) checks, roadmap risk R4. Gathers the facts for one inspection — photo hashes
 * against every earlier inspection, odometer history, check-in and photo locations and times, plate and
 * chassis — and stores the domain's flags. Runs when an inspection is submitted and again when QC claims
 * it. Critical flags block approval until a QC lead clears them with a reason.
 */
@Injectable()
export class IntegrityService {
  private readonly log = new Logger('Integrity');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- hashing
  /** Difference hash of every inspection photo that has none yet. Files that are not images are marked so. */
  async hashPhotos(inspectionId: string): Promise<void> {
    const rows = await this.db
      .selectFrom('inspection.inspection_media as im')
      .innerJoin('media.media_objects as mo', 'mo.id', 'im.media_id')
      .select(['mo.id', 'mo.bucket', 'mo.object_key', 'mo.mime'])
      .where('im.inspection_id', '=', inspectionId)
      .where('mo.phash_status', 'is', null)
      .where('mo.status', 'in', ['uploaded', 'processed'])
      .execute();
    for (const r of rows) {
      let phash: string | null = null;
      if (r.mime.startsWith('image/')) {
        try {
          const buf = await this.storage.read(r.bucket, r.object_key);
          if (buf) {
            const px = await sharp(buf).rotate().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
            phash = dhashFromPixels(px);
          }
        } catch (err) {
          this.log.warn(`Could not hash media ${r.id}: ${(err as Error).message}`);
        }
      }
      await this.db
        .updateTable('media.media_objects')
        .set({ phash, phash_status: phash ? 'done' : 'not_an_image' })
        .where('id', '=', r.id)
        .execute();
    }
  }

  // ---------------------------------------------------------------- running the checks
  async run(inspectionId: string): Promise<IntegrityFlag[]> {
    await this.hashPhotos(inspectionId);
    const i = await this.db
      .selectFrom('inspection.inspections as i')
      .innerJoin('inspection.inspection_jobs as j', 'j.id', 'i.job_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'j.vehicle_id')
      .select([
        'i.id',
        'i.template_id',
        'i.started_at',
        'i.received_at',
        'i.checkin_at',
        'i.checkin_lat',
        'i.checkin_lng',
        'i.checkin_accuracy_m',
        'i.registration_seen',
        'i.vin_entered',
        'i.odometer_km',
        'j.vehicle_id',
        'v.registration_normalized',
        'v.vin_normalized',
        'v.mfg_year',
      ])
      .where('i.id', '=', inspectionId)
      .executeTakeFirst();
    if (!i) throw Errors.notFound('Inspection');

    const [photos, matches, earlierKm, earlierVins] = await Promise.all([
      this.photos(inspectionId, i.template_id),
      this.matches(inspectionId, i.vehicle_id),
      this.db
        .selectFrom('vehicle.vehicle_odometer_readings')
        .select(['km', 'source', 'recorded_at'])
        .where('vehicle_id', '=', i.vehicle_id)
        .where((eb) => eb.or([eb('source_id', 'is', null), eb('source_id', '<>', inspectionId)]))
        // Only what was known before this inspection reached us (later handovers are not evidence of a rollback).
        .where('recorded_at', '<', i.received_at)
        .execute(),
      this.db
        .selectFrom('inspection.inspections as o')
        .innerJoin('inspection.inspection_jobs as oj', 'oj.id', 'o.job_id')
        .select('o.vin_entered')
        .where('oj.vehicle_id', '=', i.vehicle_id)
        .where('o.id', '<>', inspectionId)
        .where('o.status', '=', 'approved')
        .where('o.vin_entered', 'is not', null)
        .execute(),
    ]);

    const flags: IntegrityFlag[] = [
      ...identityFlags({
        vehicleRegistration: i.registration_normalized,
        registrationSeen: i.registration_seen,
        vehicleVin: i.vin_normalized,
        vinEntered: i.vin_entered,
        earlierVins: earlierVins.map((r) => r.vin_entered!),
      }),
      ...odometerFlags({ km: i.odometer_km, earlier: earlierKm.map((r) => ({ km: r.km, source: r.source, at: r.recorded_at })), mfgYear: i.mfg_year, now: new Date() }),
      ...photoFlags({
        photos,
        matches,
        checkin: i.checkin_at && i.checkin_lat !== null && i.checkin_lng !== null ? { at: i.checkin_at, lat: i.checkin_lat, lng: i.checkin_lng, accuracyM: i.checkin_accuracy_m } : null,
        visitStartedAt: i.started_at,
      }),
    ];

    await this.db.transaction().execute(async (trx) => {
      for (const f of flags) {
        await trx
          .insertInto('inspection.integrity_flags')
          .values({ inspection_id: inspectionId, code: f.code, subject: f.subject, severity: f.severity, message: f.message, detail: JSON.stringify(f.detail) })
          .onConflict((oc) =>
            oc.columns(['inspection_id', 'code', 'subject']).doUpdateSet({
              severity: f.severity,
              message: f.message,
              detail: JSON.stringify(f.detail),
              last_seen_at: sql`now()`,
              // A flag that disappeared (e.g. after a reshoot) and came back is open again; a cleared one stays cleared.
              status: sql`case when inspection.integrity_flags.status = 'resolved' then 'open' else inspection.integrity_flags.status end`,
            }),
          )
          .execute();
      }
      const seen = flags.map((f) => `${f.code}|${f.subject}`);
      await trx
        .updateTable('inspection.integrity_flags')
        .set({ status: 'resolved' })
        .where('inspection_id', '=', inspectionId)
        .where('status', '=', 'open')
        .$if(seen.length > 0, (q) => q.where(sql<string>`code || '|' || subject`, 'not in', seen))
        .execute();
      await trx.updateTable('inspection.inspections').set({ integrity_checked_at: sql`now()` }).where('id', '=', inspectionId).execute();
    });
    return flags;
  }

  private async photos(inspectionId: string, templateId: string): Promise<PhotoFacts[]> {
    const rows = await this.db
      .selectFrom('inspection.inspection_media as im')
      .innerJoin('media.media_objects as mo', 'mo.id', 'im.media_id')
      .leftJoin('inspection.shot_requirements as sr', (j) => j.onRef('sr.code', '=', 'im.shot_code').on('sr.template_id', '=', templateId))
      .leftJoin('inspection.checklist_items as ci', (j) => j.onRef('ci.code', '=', 'im.item_code').on('ci.template_id', '=', templateId))
      .select(['im.media_id', 'im.shot_code', 'im.item_code', 'im.captured_at', 'im.lat', 'im.lng', 'mo.sha256', 'mo.phash', 'sr.label as shot_label', 'ci.label as item_label'])
      .where('im.inspection_id', '=', inspectionId)
      .where('mo.status', 'in', ['uploaded', 'processed'])
      .orderBy('im.created_at')
      .execute();
    return rows.map((r) => ({
      mediaId: r.media_id,
      label: r.shot_label ?? r.item_label ?? (r.shot_code || r.item_code ? (r.shot_code ?? r.item_code)! : 'Damage photo'),
      sha256: r.sha256,
      phash: r.phash,
      capturedAt: r.captured_at,
      lat: r.lat,
      lng: r.lng,
    }));
  }

  /** Photos of this inspection that match (exactly, or by picture) a photo in any other inspection. */
  private async matches(inspectionId: string, vehicleId: string): Promise<PhotoMatch[]> {
    const rows = await sql<{ media_id: string; other_inspection_id: string; job_number: string; registration: string | null; other_vehicle_id: string; exact: boolean; bits: number }>`
      select distinct on (mine.media_id, other_i.id)
             mine.media_id, other_i.id as other_inspection_id, oj.job_number, ov.registration_normalized as registration, oj.vehicle_id as other_vehicle_id,
             (mo.sha256 = omo.sha256) as exact,
             case when mo.phash is not null and omo.phash is not null
                  then bit_count(('x' || mo.phash)::bit(64) # ('x' || omo.phash)::bit(64))::int else 0 end as bits
        from inspection.inspection_media mine
        join media.media_objects mo on mo.id = mine.media_id
        join media.media_objects omo on omo.id <> mo.id and omo.owner_context_type = 'inspection'
             and (omo.sha256 = mo.sha256
                  or (mo.phash is not null and omo.phash is not null
                      and bit_count(('x' || mo.phash)::bit(64) # ('x' || omo.phash)::bit(64)) <= ${INTEGRITY_POLICY.nearDuplicateMaxBits}))
        join inspection.inspection_media other on other.media_id = omo.id and other.inspection_id <> mine.inspection_id
        join inspection.inspections other_i on other_i.id = other.inspection_id
        join inspection.inspection_jobs oj on oj.id = other_i.job_id
        join vehicle.vehicles ov on ov.id = oj.vehicle_id
       where mine.inspection_id = ${inspectionId}
       order by mine.media_id, other_i.id, (mo.sha256 = omo.sha256) desc`.execute(this.db);
    return rows.rows.map((r) => ({
      mediaId: r.media_id,
      otherInspectionId: r.other_inspection_id,
      otherJobNumber: r.job_number,
      otherRegistration: r.registration,
      sameVehicle: r.other_vehicle_id === vehicleId,
      exact: r.exact,
      bits: Number(r.bits),
    }));
  }

  // ---------------------------------------------------------------- reading & clearing
  async flags(inspectionId: string, db: DbOrTrx = this.db): Promise<IntegrityFlagView[]> {
    const rows = await db
      .selectFrom('inspection.integrity_flags as f')
      .leftJoin('identity.users as u', 'u.id', 'f.cleared_by')
      .select(['f.id', 'f.code', 'f.severity', 'f.message', 'f.detail', 'f.status', 'f.cleared_reason', 'f.cleared_at', 'u.name as cleared_by_name'])
      .where('f.inspection_id', '=', inspectionId)
      .where('f.status', '<>', 'resolved')
      .orderBy(sql`case f.severity when 'critical' then 0 when 'warning' then 1 else 2 end`)
      .orderBy('f.first_seen_at')
      .execute();
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      severity: r.severity,
      message: r.message,
      detail: (r.detail ?? {}) as Record<string, unknown>,
      status: r.status,
      cleared_by: r.cleared_by_name ?? (r.cleared_at ? 'Staff' : null),
      cleared_reason: r.cleared_reason,
      cleared_at: r.cleared_at?.toISOString() ?? null,
    }));
  }

  async openCritical(db: DbOrTrx, inspectionId: string): Promise<number> {
    const r = await db
      .selectFrom('inspection.integrity_flags')
      .select(sql<number>`count(*)::int`.as('n'))
      .where('inspection_id', '=', inspectionId)
      .where('status', '=', 'open')
      .where('severity', '=', 'critical')
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  /**
   * Clearing records a reviewer's judgement that a flag is explained (e.g. a dealer's showroom photo of the
   * same model). Warnings: any QC reviewer. Critical flags: a QC lead or ops manager, never the inspector.
   */
  async clear(actor: Actor, inspectionId: string, flagId: string, reason: string, meta: RequestMeta): Promise<IntegrityFlagView[]> {
    await this.db.transaction().execute(async (trx) => {
      const f = await trx
        .selectFrom('inspection.integrity_flags as f')
        .innerJoin('inspection.inspections as i', 'i.id', 'f.inspection_id')
        .innerJoin('inspection.inspection_jobs as j', 'j.id', 'i.job_id')
        .select(['f.id', 'f.code', 'f.severity', 'f.status', 'i.inspector_id', 'j.city_id'])
        .where('f.id', '=', flagId)
        .where('f.inspection_id', '=', inspectionId)
        .forUpdate('f')
        .executeTakeFirst();
      if (!f || !this.authz.can(actor, 'inspection.job.read', { cityId: f.city_id })) throw Errors.notFound('Flag');
      if (f.inspector_id === actor.userId) throw new AppError('FOUR_EYES_VIOLATION', 403, 'You cannot clear flags on your own inspection');
      const needed = f.severity === 'critical' ? 'inspection.job.manage' : 'inspection.qc.review';
      if (!this.authz.can(actor, needed, { cityId: f.city_id })) {
        throw new AppError('FORBIDDEN', 403, f.severity === 'critical' ? 'A QC lead must clear critical flags' : 'You cannot clear this flag');
      }
      if (f.status !== 'open') throw Errors.invalidTransition(f.status, 'clear');
      await trx
        .updateTable('inspection.integrity_flags')
        .set({ status: 'cleared', cleared_by: actor.userId, cleared_reason: reason, cleared_at: sql`now()` })
        .where('id', '=', flagId)
        .execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'integrity.flag_cleared', entityType: 'inspection', entityId: inspectionId, after: { flag_id: flagId, code: f.code, severity: f.severity, reason }, meta });
    });
    return this.flags(inspectionId);
  }

  // ---------------------------------------------------------------- inspector metrics
  async inspectorMetrics(actor: Actor, days: number): Promise<InspectorIntegrityRow[]> {
    if (!this.authz.hasAnywhere(actor, 'inspection.job.manage')) throw Errors.forbidden();
    const rows = await sql<{
      inspector_id: string;
      name: string | null;
      inspections: number;
      approved: number;
      rejected: number;
      reshoots: number;
      critical_flags: number;
      critical_cleared: number;
      flagged_inspections: number;
      last_critical_at: Date | null;
    }>`
      with insp as (
        select i.id, i.inspector_id, i.status from inspection.inspections i
         where coalesce(i.submitted_at, i.received_at) >= now() - make_interval(days => ${days})
      )
      select insp.inspector_id, u.name,
             count(*)::int as inspections,
             count(*) filter (where insp.status = 'approved')::int as approved,
             count(*) filter (where insp.status = 'rejected')::int as rejected,
             (select count(*) from inspection.qc_reviews r join insp x on x.id = r.inspection_id where x.inspector_id = insp.inspector_id and r.outcome = 'reshoot')::int as reshoots,
             (select count(*) from inspection.integrity_flags f join insp x on x.id = f.inspection_id where x.inspector_id = insp.inspector_id and f.severity = 'critical' and f.status <> 'resolved')::int as critical_flags,
             (select count(*) from inspection.integrity_flags f join insp x on x.id = f.inspection_id where x.inspector_id = insp.inspector_id and f.severity = 'critical' and f.status = 'cleared')::int as critical_cleared,
             (select count(distinct f.inspection_id) from inspection.integrity_flags f join insp x on x.id = f.inspection_id where x.inspector_id = insp.inspector_id and f.severity = 'critical' and f.status <> 'resolved')::int as flagged_inspections,
             (select max(f.first_seen_at) from inspection.integrity_flags f join insp x on x.id = f.inspection_id where x.inspector_id = insp.inspector_id and f.severity = 'critical' and f.status <> 'resolved') as last_critical_at
        from insp join identity.users u on u.id = insp.inspector_id
       group by insp.inspector_id, u.name
       order by 9 desc, 3 desc`.execute(this.db);
    return rows.rows.map((r) => ({
      inspector_id: r.inspector_id,
      name: r.name,
      inspections: Number(r.inspections),
      approved: Number(r.approved),
      rejected: Number(r.rejected),
      reshoot_rate: Number(r.inspections) ? Math.round((Number(r.reshoots) / Number(r.inspections)) * 100) / 100 : 0,
      critical_flags: Number(r.critical_flags),
      critical_cleared: Number(r.critical_cleared),
      flagged_inspections: Number(r.flagged_inspections),
      last_critical_at: r.last_critical_at ? new Date(r.last_critical_at).toISOString() : null,
    }));
  }
}
