import { Inject, Injectable, Logger } from '@nestjs/common';
import type { InspectorJobView, MutationResult, SyncMutation, SyncPullResult, SyncPushResult } from '@trust-drive/contracts';
import {
  completenessIssues,
  INSPECTION_EDITABLE,
  inspectionJobMachine,
  inspectionMachine,
  normalizeRegistration,
  normalizeVin,
  type CapturedInspection,
  type InspectionStatus,
  type Severity,
} from '@trust-drive/domain';
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { DB, type Db, type Trx } from '../db/database';
import { AppError } from '../common/errors';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { advanceSubmissionForJob } from '../verified/inspection-link';
import { TemplatesService } from './templates.service';

const LEASE_HOURS = 72;
const LATE_SYNC_HOURS = 6;
/** Rejections that mean "this device must not write to this job any more": data is quarantined, never dropped. */
const QUARANTINE_CODES = new Set(['JOB_NOT_ACTIVE', 'LEASE_HELD_BY_OTHER_DEVICE']);

/** Expected, per-mutation rejection (stored as the mutation's final outcome). */
export class Reject extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type InspectionRow = { id: string; job_id: string; template_id: string; inspector_id: string; device_id: string | null; status: string; flags: string[]; device_submitted_at: Date | null };
type JobRow = { id: string; status: string; assignee_id: string | null; lock_device_id: string | null; lock_expires_at: Date | null; template_code: string; vehicle_id: string; version: number };

/**
 * Offline sync for the inspector app (docs/architecture/04-inspection-qc-offline.md §6).
 * - every mutation carries a client_mutation_id → stored per device; replays return `duplicate`
 * - mutations apply in order, each in its own transaction
 * - writes require: approved device, job assigned to the user, the job's device lease
 * - while QC reshoots are open, only the targeted items/shots/damages can change
 */
@Injectable()
export class SyncService {
  private readonly logger = new Logger('InspectorSync');

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly templates: TemplatesService,
    readonly transitions: TransitionService,
    readonly outbox: OutboxService,
  ) {}

  // ------------------------------------------------------------------ device
  async device(actor: Actor, deviceId: string | undefined, requireApproved: boolean) {
    if (!this.authz.hasAnywhere(actor, 'inspection.perform')) throw new AppError('FORBIDDEN', 403, 'Only inspectors can sync inspections');
    if (!deviceId || !/^[0-9a-f-]{36}$/i.test(deviceId)) throw new AppError('DEVICE_NOT_APPROVED', 403, 'X-Device-Id header is required');
    const d = await this.db
      .selectFrom('identity.staff_devices')
      .select(['id', 'status'])
      .where('id', '=', deviceId)
      .where('user_id', '=', actor.userId)
      .executeTakeFirst();
    if (!d) throw new AppError('DEVICE_NOT_APPROVED', 403, 'Unknown device. Register this device first.');
    if (requireApproved && d.status !== 'approved') {
      throw new AppError('DEVICE_NOT_APPROVED', 403, `This device is ${d.status}. Ask your supervisor to approve it.`);
    }
    return d;
  }

  // ------------------------------------------------------------------ pull
  async pull(actor: Actor, deviceId: string | undefined): Promise<SyncPullResult> {
    const device = await this.device(actor, deviceId, false);
    const serverTime = new Date().toISOString();
    if (device.status !== 'approved') return { server_time: serverTime, device, jobs: [], templates: [] };

    const jobs = await this.db
      .selectFrom('inspection.inspection_jobs as j')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'j.vehicle_id')
      .leftJoin('acquisition.acquisition_cases as c', 'c.id', 'j.case_id')
      .leftJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .leftJoin('identity.users as su', 'su.id', 'p.user_id')
      .leftJoin('acquisition.listing_submissions as ls', 'ls.inspection_job_id', 'j.id')
      .select(['j.id', 'j.job_number', 'j.purpose', 'j.status', 'j.template_code', 'j.address', 'j.scheduled_start', 'j.scheduled_end', 'j.instructions', 'v.registration_normalized', 'v.td_number', 'ls.id as submission_id', 'su.name as seller_name'])
      .where('j.assignee_id', '=', actor.userId)
      .where('j.status', 'in', ['assigned', 'in_progress', 'submitted'])
      .orderBy('j.scheduled_start')
      .execute();

    const templateIds = new Set<string>();
    const out: InspectorJobView[] = [];
    for (const j of jobs) {
      const insp = await this.db
        .selectFrom('inspection.inspections')
        .select(['id', 'status', 'template_id'])
        .where('job_id', '=', j.id)
        .where('status', '<>', 'rejected')
        .executeTakeFirst();
      const templateId = insp?.template_id ?? (await this.templates.publishedId(this.db, j.template_code));
      templateIds.add(templateId);
      const reshoot =
        insp?.status === 'reshoot_requested'
          ? await this.db
              .selectFrom('inspection.qc_findings')
              .select(['target_type', 'target_ref', 'reason_code'])
              .where('inspection_id', '=', insp.id)
              .where('finding', '=', 'reshoot')
              .where('resolved_at', 'is', null)
              .execute()
          : [];
      out.push({
        id: j.id,
        job_number: j.job_number,
        purpose: j.purpose,
        status: j.status,
        template_id: templateId,
        registration: j.registration_normalized,
        td_number: j.td_number,
        instructions: j.instructions,
        verified: !!j.submission_id,
        address: j.address,
        scheduled_start: j.scheduled_start.toISOString(),
        scheduled_end: j.scheduled_end.toISOString(),
        seller_first_name: j.seller_name?.split(' ')[0] ?? null,
        inspection: insp ? { id: insp.id, status: insp.status } : null,
        reshoot,
      });
    }
    const templates = await Promise.all([...templateIds].map(async (id) => (await this.templates.load(id)).view));
    return { server_time: serverTime, device, jobs: out, templates };
  }

  // ------------------------------------------------------------------ push
  async push(actor: Actor, deviceId: string | undefined, mutations: SyncMutation[]): Promise<SyncPushResult> {
    const device = await this.device(actor, deviceId, true);
    const scope = `device:${device.id}`;
    const results: MutationResult[] = [];

    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i]!;
      const hash = createHash('sha256').update(JSON.stringify(m)).digest('hex');
      const claimed = await this.db
        .insertInto('platform.idempotency_keys')
        .values({ scope, key: m.client_mutation_id, request_hash: hash })
        .onConflict((oc) => oc.columns(['scope', 'key']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!claimed) {
        const prev = await this.db
          .selectFrom('platform.idempotency_keys')
          .select(['request_hash', 'state', 'response_body'])
          .where('scope', '=', scope)
          .where('key', '=', m.client_mutation_id)
          .executeTakeFirstOrThrow();
        if (prev.request_hash !== hash) {
          results.push({ client_mutation_id: m.client_mutation_id, status: 'rejected', code: 'IDEMPOTENCY_MISMATCH', message: 'Mutation id reused for different content' });
        } else {
          const original = (prev.response_body ?? {}) as Partial<MutationResult>;
          results.push({ client_mutation_id: m.client_mutation_id, status: 'duplicate', ...(original.code ? { code: original.code } : {}) });
        }
        continue;
      }

      let result: MutationResult;
      try {
        await this.db.transaction().execute((trx) => this.apply(trx, actor, device.id, m));
        result = { client_mutation_id: m.client_mutation_id, status: 'applied' };
      } catch (err) {
        if (err instanceof Reject) {
          result = { client_mutation_id: m.client_mutation_id, status: 'rejected', code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) };
          if (QUARANTINE_CODES.has(err.code)) await this.quarantine(actor, device.id, m, err.code);
        } else {
          // Unexpected failure: release the key so the device retries, and stop to preserve ordering.
          this.logger.error(`Mutation ${m.type} ${m.client_mutation_id} failed: ${(err as Error).message}`);
          await this.db.deleteFrom('platform.idempotency_keys').where('id', '=', claimed.id).execute();
          results.push({ client_mutation_id: m.client_mutation_id, status: 'rejected', code: 'RETRY_LATER', message: 'Temporary server error' });
          for (const rest of mutations.slice(i + 1)) {
            results.push({ client_mutation_id: rest.client_mutation_id, status: 'rejected', code: 'NOT_PROCESSED', message: 'Retry after the earlier mutation succeeds' });
          }
          break;
        }
      }
      await this.db
        .updateTable('platform.idempotency_keys')
        .set({ state: 'completed', response_status: 200, response_body: JSON.stringify(result) })
        .where('id', '=', claimed.id)
        .execute();
      results.push(result);
    }
    return { server_time: new Date().toISOString(), results };
  }

  private async quarantine(actor: Actor, deviceId: string, m: SyncMutation, reason: string) {
    const p = m.payload as { inspection_id?: string; job_id?: string };
    await this.db
      .insertInto('inspection.inspection_quarantine')
      .values({ user_id: actor.userId, device_id: deviceId, inspection_id: p.inspection_id ?? null, job_id: p.job_id ?? null, mutation: JSON.stringify(m), reason })
      .execute();
  }

  // ------------------------------------------------------------------ apply one mutation
  private async apply(trx: Trx, actor: Actor, deviceId: string, m: SyncMutation): Promise<void> {
    if (m.type === 'START_INSPECTION') return this.start(trx, actor, deviceId, m.payload);

    const { insp, job } = await this.lockForWrite(trx, actor, deviceId, m.payload.inspection_id);
    const reshootTargets = insp.status === 'reshoot_requested' ? await this.openReshoots(trx, insp.id) : null;
    const assertUnlocked = (type: 'shot' | 'item' | 'damage' | 'none', ref?: string) => {
      if (!reshootTargets) return;
      if (type === 'none' || !reshootTargets.has(`${type}:${ref}`)) {
        throw new Reject('ITEM_LOCKED', 'Only the items QC asked to redo can be changed now', { target: type === 'none' ? m.type : `${type}:${ref}` });
      }
    };
    const id = insp.id;

    switch (m.type) {
      case 'CHECK_IN': {
        assertUnlocked('none');
        const p = m.payload;
        await trx
          .updateTable('inspection.inspections')
          .set({ checkin_at: new Date(p.at), checkin_lat: p.lat, checkin_lng: p.lng, checkin_accuracy_m: p.accuracy_m })
          .where('id', '=', id)
          .execute();
        return;
      }
      case 'SET_IDENTITY': {
        assertUnlocked('none');
        const p = m.payload;
        const reg = normalizeRegistration(p.registration_seen);
        const vin = p.vin_entered ? normalizeVin(p.vin_entered) : null;
        const vehicle = await trx
          .selectFrom('vehicle.vehicles')
          .select(['registration_normalized', 'vin_normalized'])
          .where('id', '=', job.vehicle_id)
          .executeTakeFirstOrThrow();
        const lastKm = await trx
          .selectFrom('vehicle.vehicle_odometer_readings')
          .select('km')
          .where('vehicle_id', '=', job.vehicle_id)
          .orderBy('recorded_at', 'desc')
          .limit(1)
          .executeTakeFirst();
        const flags = new Set(insp.flags);
        flags.delete('identity_mismatch');
        flags.delete('odometer_lower_than_history');
        if (vehicle.registration_normalized && vehicle.registration_normalized !== reg) flags.add('identity_mismatch');
        if (vin && vehicle.vin_normalized && vehicle.vin_normalized !== vin) flags.add('identity_mismatch');
        if (lastKm && p.odometer_km < lastKm.km) flags.add('odometer_lower_than_history');
        await trx
          .updateTable('inspection.inspections')
          .set({ registration_seen: reg, vin_entered: vin, odometer_km: p.odometer_km, flags: [...flags] })
          .where('id', '=', id)
          .execute();
        return;
      }
      case 'UPSERT_ANSWER': {
        const p = m.payload;
        assertUnlocked('item', p.item_code);
        const t = await this.templates.load(insp.template_id);
        const itemId = t.itemIds.get(p.item_code);
        const item = t.domain.items.find((x) => x.code === p.item_code);
        if (!itemId || !item) throw new Reject('VALIDATION_FAILED', `Unknown checklist item "${p.item_code}"`);
        if (item.inputType === 'condition' && p.severity === undefined) throw new Reject('VALIDATION_FAILED', 'severity is required for condition items');
        if (item.inputType === 'flag' && typeof p.value !== 'boolean') throw new Reject('VALIDATION_FAILED', 'value must be true/false for flag items');
        await trx
          .insertInto('inspection.inspection_answers')
          .values({
            id: p.answer_id,
            inspection_id: id,
            item_id: itemId,
            severity: (p.severity ?? null) as Severity | null,
            value: p.value === undefined || p.value === null ? null : JSON.stringify(p.value),
            note: p.note ?? null,
            device_updated_at: new Date(p.updated_at),
          })
          .onConflict((oc) =>
            oc
              .columns(['inspection_id', 'item_id'])
              .doUpdateSet((eb) => ({
                severity: eb.ref('excluded.severity'),
                value: eb.ref('excluded.value'),
                note: eb.ref('excluded.note'),
                device_updated_at: eb.ref('excluded.device_updated_at'),
                updated_at: sql`now()`,
              }))
              // last write wins by device time; an older edit arriving late never overwrites a newer one
              .where('inspection.inspection_answers.device_updated_at', '<=', sql<Date>`excluded.device_updated_at`),
          )
          .execute();
        return;
      }
      case 'UPSERT_DAMAGE': {
        const p = m.payload;
        assertUnlocked('damage', p.damage_id);
        const existing = await trx.selectFrom('inspection.damage_marks').select(['inspection_id']).where('id', '=', p.damage_id).executeTakeFirst();
        if (existing && existing.inspection_id !== id) throw new Reject('VALIDATION_FAILED', 'Damage mark belongs to another inspection');
        await trx
          .insertInto('inspection.damage_marks')
          .values({
            id: p.damage_id,
            inspection_id: id,
            panel_code: p.panel_code,
            x: p.x ?? null,
            y: p.y ?? null,
            damage_type: p.damage_type,
            severity: p.severity,
            note: p.note ?? null,
            deleted: p.deleted,
            device_updated_at: new Date(p.updated_at),
          })
          .onConflict((oc) =>
            oc
              .column('id')
              .doUpdateSet((eb) => ({
                panel_code: eb.ref('excluded.panel_code'),
                x: eb.ref('excluded.x'),
                y: eb.ref('excluded.y'),
                damage_type: eb.ref('excluded.damage_type'),
                severity: eb.ref('excluded.severity'),
                note: eb.ref('excluded.note'),
                deleted: eb.ref('excluded.deleted'),
                device_updated_at: eb.ref('excluded.device_updated_at'),
              }))
              .where('inspection.damage_marks.device_updated_at', '<=', sql<Date>`excluded.device_updated_at`),
          )
          .execute();
        return;
      }
      case 'UPSERT_TYRE': {
        assertUnlocked('none');
        const p = m.payload;
        await trx
          .insertInto('inspection.tyre_readings')
          .values({ inspection_id: id, position: p.position, tread_mm: p.tread_mm, brand: p.brand ?? null, dot_week_year: p.dot_week_year ?? null, condition: null })
          .onConflict((oc) => oc.columns(['inspection_id', 'position']).doUpdateSet((eb) => ({ tread_mm: eb.ref('excluded.tread_mm'), brand: eb.ref('excluded.brand'), dot_week_year: eb.ref('excluded.dot_week_year') })))
          .execute();
        return;
      }
      case 'ADD_OBD_CODE': {
        assertUnlocked('none');
        const p = m.payload;
        await trx
          .insertInto('inspection.obd_codes')
          .values({ id: p.obd_id, inspection_id: id, code: p.code.toUpperCase(), description: p.description ?? null, status: p.status })
          .onConflict((oc) => oc.column('id').doNothing())
          .execute();
        return;
      }
      case 'ATTACH_MEDIA': {
        const p = m.payload;
        if (p.shot_code) assertUnlocked('shot', p.shot_code);
        else if (p.item_code) assertUnlocked('item', p.item_code);
        else assertUnlocked('damage', p.damage_id);
        const media = await trx
          .selectFrom('media.media_objects')
          .select(['id', 'uploaded_by', 'owner_context_type', 'sha256'])
          .where('id', '=', p.media_id)
          .executeTakeFirst();
        if (!media || media.uploaded_by !== actor.userId || media.owner_context_type !== 'inspection') {
          throw new Reject('MEDIA_UNKNOWN', 'Request an upload slot (context "inspection") before attaching the photo');
        }
        const t = await this.templates.load(insp.template_id);
        if (p.shot_code && !t.domain.shots.some((s) => s.code === p.shot_code)) throw new Reject('VALIDATION_FAILED', `Unknown shot "${p.shot_code}"`);
        if (p.item_code && !t.itemIds.has(p.item_code)) throw new Reject('VALIDATION_FAILED', `Unknown item "${p.item_code}"`);
        if (p.damage_id) {
          const d = await trx.selectFrom('inspection.damage_marks').select('inspection_id').where('id', '=', p.damage_id).executeTakeFirst();
          if (d?.inspection_id !== id) throw new Reject('VALIDATION_FAILED', 'Record the damage mark before attaching its photo');
        }
        const inserted = await trx
          .insertInto('inspection.inspection_media')
          .values({
            inspection_id: id,
            media_id: p.media_id,
            shot_code: p.shot_code ?? null,
            item_code: p.item_code ?? null,
            damage_mark_id: p.damage_id ?? null,
            captured_at: new Date(p.captured_at),
            lat: p.lat ?? null,
            lng: p.lng ?? null,
          })
          .onConflict((oc) => oc.column('media_id').doNothing())
          .returning('id')
          .executeTakeFirst();
        await trx.updateTable('media.media_objects').set({ owner_context_id: id }).where('id', '=', p.media_id).execute();
        if (inserted) {
          // Same bytes already used for a different shot/item in this inspection → QC flag.
          const dup = await trx
            .selectFrom('inspection.inspection_media as im')
            .innerJoin('media.media_objects as mo', 'mo.id', 'im.media_id')
            .select('im.id')
            .where('im.inspection_id', '=', id)
            .where('mo.sha256', '=', media.sha256)
            .where('im.media_id', '<>', p.media_id)
            .executeTakeFirst();
          if (dup && !insp.flags.includes('duplicate_image')) {
            await trx.updateTable('inspection.inspections').set({ flags: sql`array_append(flags, 'duplicate_image')` }).where('id', '=', id).execute();
          }
        }
        return;
      }
      case 'SET_NOTES': {
        assertUnlocked('none');
        const p = m.payload;
        await trx
          .updateTable('inspection.inspections')
          .set({
            ...(p.notes !== undefined ? { notes: p.notes } : {}),
            ...(p.test_drive_skipped_reason !== undefined ? { test_drive_skipped_reason: p.test_drive_skipped_reason } : {}),
          })
          .where('id', '=', id)
          .execute();
        return;
      }
      case 'SUBMIT_INSPECTION':
        return this.submitInspection(trx, actor, insp, job, new Date(m.payload.submitted_at));
    }
  }

  private async start(trx: Trx, actor: Actor, deviceId: string, p: { inspection_id: string; job_id: string; template_id: string; started_at: string }) {
    const job = await this.lockJob(trx, p.job_id);
    if (!job || job.assignee_id !== actor.userId || !['assigned', 'in_progress'].includes(job.status)) {
      throw new Reject('JOB_NOT_ACTIVE', 'This job is no longer assigned to you');
    }
    this.assertLease(job, deviceId);
    const live = await trx
      .selectFrom('inspection.inspections')
      .select(['id', 'device_id'])
      .where('job_id', '=', job.id)
      .where('status', '<>', 'rejected')
      .executeTakeFirst();
    if (live && live.id !== p.inspection_id) {
      throw new Reject('INSPECTION_EXISTS', 'This job already has an inspection in progress; resume it', { inspection_id: live.id });
    }
    const t = await this.templates.load(p.template_id).catch(() => null);
    if (!t || t.domain.code !== job.template_code) throw new Reject('VALIDATION_FAILED', 'Template does not match the job');

    await this.takeLease(trx, job.id, deviceId);
    if (job.status === 'assigned') {
      await this.transitions.apply(trx, { machine: inspectionJobMachine, table: ['inspection', 'inspection_jobs'], id: job.id, event: 'start', actorUserId: actor.userId });
      await advanceSubmissionForJob(trx, this, job.id, 'start_inspection', actor.userId);
    }
    if (!live) {
      await trx
        .insertInto('inspection.inspections')
        .values({ id: p.inspection_id, job_id: job.id, template_id: p.template_id, inspector_id: actor.userId, device_id: deviceId, started_at: new Date(p.started_at) })
        .execute();
      await this.transitions.recordInitial(trx, inspectionMachine.name, p.inspection_id, 'in_progress', actor.userId);
    }
  }

  /** Completeness check and hand-over to QC; shared by the phone sync and the web inspector portal. */
  async submitInspection(trx: Trx, actor: Actor, insp: Pick<InspectionRow, 'id' | 'template_id' | 'flags'>, job: Pick<JobRow, 'id'>, deviceSubmittedAt: Date) {
    const t = await this.templates.load(insp.template_id);
    const captured = await this.loadCaptured(trx, insp.id);
    const issues = completenessIssues(t.domain, captured);
    if (issues.length) throw new Reject('INSPECTION_INCOMPLETE', `${issues.length} item(s) still missing`, issues);

    const allUploaded = captured.media.every((m) => m.uploaded);
    const lateSync = Date.now() - deviceSubmittedAt.getTime() > LATE_SYNC_HOURS * 3600_000;
    await this.transitions.apply(trx, {
      machine: inspectionMachine,
      table: ['inspection', 'inspections'],
      id: insp.id,
      event: allUploaded ? 'submit' : 'submit_pending_media',
      actorUserId: actor.userId,
      set: {
        device_submitted_at: deviceSubmittedAt,
        ...(allUploaded ? { submitted_at: new Date() } : {}),
        ...(lateSync && !insp.flags.includes('late_sync') ? { flags: [...insp.flags, 'late_sync'] } : {}),
      },
    });
    await this.transitions.apply(trx, { machine: inspectionJobMachine, table: ['inspection', 'inspection_jobs'], id: job.id, event: 'submit', actorUserId: actor.userId });
    await advanceSubmissionForJob(trx, this, job.id, 'complete_inspection', actor.userId);
    // Reshoot findings are answered by this submission.
    await trx.updateTable('inspection.qc_findings').set({ resolved_at: sql`now()` }).where('inspection_id', '=', insp.id).where('resolved_at', 'is', null).execute();
    await this.outbox.add(trx, {
      aggregateType: 'inspection',
      aggregateId: insp.id,
      eventType: 'inspection.submitted',
      payload: { inspection_id: insp.id, job_id: job.id, pending_media: !allUploaded },
    });
  }

  /** Builds the domain view of what has been captured so far (used for completeness and scoring). */
  async loadCaptured(db: Trx | Db, inspectionId: string): Promise<CapturedInspection> {
    const insp = await db.selectFrom('inspection.inspections').selectAll().where('id', '=', inspectionId).executeTakeFirstOrThrow();
    const [answers, damages, tyres, media] = await Promise.all([
      db
        .selectFrom('inspection.inspection_answers as a')
        .innerJoin('inspection.checklist_items as i', 'i.id', 'a.item_id')
        .select(['i.code', 'a.severity', 'a.value', 'a.note'])
        .where('a.inspection_id', '=', inspectionId)
        .execute(),
      db.selectFrom('inspection.damage_marks').select(['id', 'severity', 'deleted']).where('inspection_id', '=', inspectionId).execute(),
      db.selectFrom('inspection.tyre_readings').select(['position', 'tread_mm']).where('inspection_id', '=', inspectionId).execute(),
      db
        .selectFrom('inspection.inspection_media as im')
        .innerJoin('media.media_objects as mo', 'mo.id', 'im.media_id')
        .select(['im.shot_code', 'im.item_code', 'im.damage_mark_id', 'mo.status'])
        .where('im.inspection_id', '=', inspectionId)
        .execute(),
    ]);
    return {
      checkedIn: !!insp.checkin_at,
      registrationSeen: insp.registration_seen,
      odometerKm: insp.odometer_km,
      testDriveSkippedReason: insp.test_drive_skipped_reason,
      answers: answers.map((a) => ({ itemCode: a.code, severity: a.severity, value: a.value, note: a.note })),
      damages: damages.map((d) => ({ id: d.id, severity: d.severity as 1 | 2 | 3, deleted: d.deleted })),
      tyres: tyres.map((t) => ({ position: t.position, treadMm: t.tread_mm })),
      media: media.map((m) => ({ shotCode: m.shot_code, itemCode: m.item_code, damageId: m.damage_mark_id, uploaded: m.status === 'uploaded' || m.status === 'processed' })),
    };
  }

  /**
   * Called when an inspection photo finishes uploading: an inspection submitted while photos were
   * still queued becomes `submitted` (ready for QC) once every attached file has arrived.
   */
  async promoteIfMediaComplete(inspectionId: string): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const insp = await trx.selectFrom('inspection.inspections').select(['status']).where('id', '=', inspectionId).forUpdate().executeTakeFirst();
      if (insp?.status !== 'submitted_pending_media') return false;
      const captured = await this.loadCaptured(trx, inspectionId);
      if (!captured.media.every((m) => m.uploaded)) return false;
      await this.transitions.apply(trx, {
        machine: inspectionMachine,
        table: ['inspection', 'inspections'],
        id: inspectionId,
        event: 'media_complete',
        actorUserId: null,
        set: { submitted_at: new Date() },
      });
      return true;
    });
  }

  // ------------------------------------------------------------------ helpers
  private async lockJob(trx: Trx, jobId: string): Promise<JobRow | undefined> {
    return trx
      .selectFrom('inspection.inspection_jobs')
      .select(['id', 'status', 'assignee_id', 'lock_device_id', 'lock_expires_at', 'template_code', 'vehicle_id', 'version'])
      .where('id', '=', jobId)
      .forUpdate()
      .executeTakeFirst();
  }

  private assertLease(job: JobRow, deviceId: string) {
    const held = job.lock_device_id && job.lock_device_id !== deviceId && job.lock_expires_at && job.lock_expires_at.getTime() > Date.now();
    if (held) throw new Reject('LEASE_HELD_BY_OTHER_DEVICE', 'Another device is working on this job');
  }

  private async takeLease(trx: Trx, jobId: string, deviceId: string) {
    await trx
      .updateTable('inspection.inspection_jobs')
      .set({ lock_device_id: deviceId, lock_expires_at: sql`now() + make_interval(hours => ${LEASE_HOURS})`, updated_at: sql`now()` })
      .where('id', '=', jobId)
      .execute();
  }

  /** Inspection must belong to this inspector and device, and the job lease must be (re)held by this device. */
  private async lockForWrite(trx: Trx, actor: Actor, deviceId: string, inspectionId: string) {
    const insp = await trx
      .selectFrom('inspection.inspections')
      .select(['id', 'job_id', 'template_id', 'inspector_id', 'device_id', 'status', 'flags', 'device_submitted_at'])
      .where('id', '=', inspectionId)
      .forUpdate()
      .executeTakeFirst();
    if (!insp || insp.inspector_id !== actor.userId) throw new Reject('JOB_NOT_ACTIVE', 'Unknown inspection for this inspector');
    const job = await this.lockJob(trx, insp.job_id);
    if (!job || job.assignee_id !== actor.userId || job.status === 'cancelled' || job.status === 'approved') {
      throw new Reject('JOB_NOT_ACTIVE', 'This job was cancelled or reassigned; your data has been saved for the operations team');
    }
    if (insp.device_id !== deviceId) throw new Reject('LEASE_HELD_BY_OTHER_DEVICE', 'This inspection was started on another device');
    this.assertLease(job, deviceId);
    if (!INSPECTION_EDITABLE.includes(insp.status as InspectionStatus)) {
      throw new Reject('INVALID_TRANSITION', `Inspection is ${insp.status}; it can no longer be edited`);
    }
    await this.takeLease(trx, job.id, deviceId);
    return { insp, job };
  }

  private async openReshoots(trx: Trx, inspectionId: string): Promise<Set<string>> {
    const rows = await trx
      .selectFrom('inspection.qc_findings')
      .select(['target_type', 'target_ref'])
      .where('inspection_id', '=', inspectionId)
      .where('finding', '=', 'reshoot')
      .where('resolved_at', 'is', null)
      .execute();
    return new Set(rows.map((r) => `${r.target_type}:${r.target_ref}`));
  }
}
