import { Inject, Injectable } from '@nestjs/common';
import type {
  InspectorBucket,
  InspectorPortalCounts,
  InspectorPortalInspection,
  InspectorPortalJobSummary,
  InspectorPortalJobView,
  SubmissionPhotoView,
} from '@trust-drive/contracts';
import {
  completenessIssues,
  INSPECTION_EDITABLE,
  inspectionJobMachine,
  inspectionMachine,
  normalizeRegistration,
  SELLER_PHOTO_SLOT_CODES,
  sellerPhotoLabel,
  VERIFIED_TEMPLATE_CODE,
  type InspectionStatus,
  type Severity,
} from '@trust-drive/domain';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type DbOrTrx, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { advanceSubmissionForJob } from '../verified/inspection-link';
import { Reject, SyncService } from './sync.service';
import { TemplatesService } from './templates.service';

const OPEN_JOB = ['assigned', 'in_progress', 'submitted'] as const;
const BUCKET_STATUSES: Record<InspectorBucket, string[]> = {
  assigned: ['assigned', 'in_progress'],
  pending: ['assigned'],
  in_progress: ['in_progress'],
  completed: ['submitted', 'approved'],
};

type ReportInput = {
  registration_seen?: string;
  odometer_km?: number;
  answers?: { item_code: string; severity: Severity; note?: string | null }[];
  notes?: string | null;
  public_remarks?: string | null;
};

/**
 * Web inspector portal (ADR 0016, phase 4). An inspector only ever sees jobs assigned to them: every query is
 * filtered by `assignee_id`, and anything else answers "not found". The 10-item verified checklist can be filled
 * in here; other inspections stay in the phone app, which shares the same tables, QC and status changes.
 */
@Injectable()
export class InspectorPortalService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly templates: TemplatesService,
    private readonly sync: SyncService,
    readonly transitions: TransitionService,
    readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- dashboard
  async counts(actor: Actor): Promise<InspectorPortalCounts> {
    this.assertInspector(actor);
    const rows = await this.db
      .selectFrom('inspection.inspection_jobs')
      .select(['status', sql<number>`count(*)::int`.as('n')])
      .where('assignee_id', '=', actor.userId)
      .groupBy('status')
      .execute();
    const n = (statuses: string[]) => rows.filter((r) => statuses.includes(r.status)).reduce((s, r) => s + r.n, 0);
    return {
      assigned: n(BUCKET_STATUSES.assigned),
      pending: n(BUCKET_STATUSES.pending),
      in_progress: n(BUCKET_STATUSES.in_progress),
      completed: n(BUCKET_STATUSES.completed),
    };
  }

  async list(actor: Actor, bucket: InspectorBucket = 'assigned'): Promise<InspectorPortalJobSummary[]> {
    this.assertInspector(actor);
    const rows = await this.summaryQuery(actor)
      .where('j.status', 'in', BUCKET_STATUSES[bucket])
      .orderBy('j.scheduled_start', bucket === 'completed' ? 'desc' : 'asc')
      .limit(200)
      .execute();
    return rows.map((r) => this.toSummary(r));
  }

  // ---------------------------------------------------------------- one job
  async view(actor: Actor, jobId: string): Promise<InspectorPortalJobView> {
    this.assertInspector(actor);
    const r = await this.summaryQuery(actor)
      .select([
        'j.scheduled_end',
        'j.instructions',
        'j.template_code',
        'v.fuel as v_fuel',
        's.fuel as s_fuel',
        's.km_driven',
        's.owner_number',
      ])
      .where('j.id', '=', jobId)
      .executeTakeFirst();
    if (!r) throw Errors.notFound('Inspection job');

    const insp = await this.liveInspection(this.db, jobId);
    const templateId = insp?.template_id ?? (await this.templates.publishedId(this.db, r.template_code));
    const template = await this.templates.load(templateId);
    const open = (OPEN_JOB as readonly string[]).includes(r.status);

    return {
      ...this.toSummary(r),
      scheduled_end: r.scheduled_end.toISOString(),
      instructions: r.instructions,
      vehicle: {
        make: r.s_make ?? r.v_make,
        model: r.s_model ?? r.v_model,
        mfg_year: r.s_year ?? r.v_year,
        fuel: r.s_fuel ?? r.v_fuel,
        km_driven: r.km_driven,
        owner_number: r.owner_number,
      },
      seller_photos: r.submission_id && open ? await this.sellerPhotos(r.submission_id) : [],
      template: template.view,
      inspection: insp ? await this.inspectionView(insp, template.domain) : null,
      web_supported: r.template_code === VERIFIED_TEMPLATE_CODE,
    };
  }

  /** Arrival: checks the inspector in at the browser's location and opens a web inspection on the job. */
  async start(actor: Actor, jobId: string, at: { lat: number; lng: number; accuracy_m: number }, meta: RequestMeta) {
    this.assertInspector(actor);
    await this.db.transaction().execute(async (trx) => {
      const job = await this.lockJob(trx, actor, jobId);
      if (job.template_code !== VERIFIED_TEMPLATE_CODE) {
        throw new AppError('INVALID_TRANSITION', 409, 'Use the Trust Drive Inspector app for this inspection.');
      }
      if (!['assigned', 'in_progress'].includes(job.status)) throw Errors.invalidTransition(job.status, 'start');
      const live = await this.liveInspection(trx, jobId);
      if (live) {
        if (live.channel === 'app') throw new AppError('INVALID_TRANSITION', 409, 'This inspection was started in the Trust Drive Inspector app. Finish it there.');
        return; // already started here: starting again is harmless
      }
      const id = randomUUID();
      const templateId = await this.templates.publishedId(trx, job.template_code);
      const now = new Date();
      await trx
        .insertInto('inspection.inspections')
        .values({
          id,
          job_id: jobId,
          template_id: templateId,
          inspector_id: actor.userId,
          device_id: null,
          channel: 'web',
          started_at: now,
          checkin_at: now,
          checkin_lat: at.lat,
          checkin_lng: at.lng,
          checkin_accuracy_m: at.accuracy_m,
        })
        .execute();
      await this.transitions.recordInitial(trx, inspectionMachine.name, id, 'in_progress', actor.userId);
      if (job.status === 'assigned') {
        await this.transitions.apply(trx, { machine: inspectionJobMachine, table: ['inspection', 'inspection_jobs'], id: jobId, event: 'start', actorUserId: actor.userId });
        await advanceSubmissionForJob(trx, this, jobId, 'start_inspection', actor.userId);
      }
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'inspection.started_web', entityType: 'inspection', entityId: id, after: { job_id: jobId }, meta });
    });
    return this.view(actor, jobId);
  }

  /** Saves the form as it stands. While QC has asked for a redo, only the items it named may change. */
  async saveReport(actor: Actor, jobId: string, body: ReportInput) {
    this.assertInspector(actor);
    await this.db.transaction().execute(async (trx) => {
      const { insp, job, reshoot } = await this.lockWebInspection(trx, actor, jobId);
      const t = await this.templates.load(insp.template_id);
      const locked = (target: string) => {
        if (reshoot && !reshoot.has(target)) throw new AppError('ITEM_LOCKED', 409, 'Only the items QC asked to redo can be changed now', { target });
      };

      const set: Record<string, unknown> = {};
      const flags = new Set(insp.flags);
      if (body.registration_seen !== undefined) {
        locked('identity');
        const reg = normalizeRegistration(body.registration_seen);
        const v = await trx.selectFrom('vehicle.vehicles').select('registration_normalized').where('id', '=', job.vehicle_id).executeTakeFirstOrThrow();
        flags.delete('identity_mismatch');
        if (v.registration_normalized && v.registration_normalized !== reg) flags.add('identity_mismatch');
        set.registration_seen = reg;
      }
      if (body.odometer_km !== undefined) {
        locked('identity');
        const last = await trx
          .selectFrom('vehicle.vehicle_odometer_readings')
          .select('km')
          .where('vehicle_id', '=', job.vehicle_id)
          .orderBy('recorded_at', 'desc')
          .limit(1)
          .executeTakeFirst();
        flags.delete('odometer_lower_than_history');
        if (last && body.odometer_km < last.km) flags.add('odometer_lower_than_history');
        set.odometer_km = body.odometer_km;
      }
      if (body.notes !== undefined) {
        locked('notes');
        set.notes = body.notes || null;
      }
      if (body.public_remarks !== undefined) {
        locked('notes');
        set.public_remarks = body.public_remarks || null;
      }
      if (Object.keys(set).length) {
        await trx.updateTable('inspection.inspections').set({ ...set, flags: [...flags] }).where('id', '=', insp.id).execute();
      }

      for (const a of body.answers ?? []) {
        const itemId = t.itemIds.get(a.item_code);
        const item = t.domain.items.find((x) => x.code === a.item_code);
        if (!itemId || item?.inputType !== 'condition') throw Errors.validation(`Unknown checklist item "${a.item_code}"`);
        locked(`item:${a.item_code}`);
        await trx
          .insertInto('inspection.inspection_answers')
          .values({ id: randomUUID(), inspection_id: insp.id, item_id: itemId, severity: a.severity, value: null, note: a.note || null, device_updated_at: new Date() })
          .onConflict((oc) =>
            oc.columns(['inspection_id', 'item_id']).doUpdateSet((eb) => ({
              severity: eb.ref('excluded.severity'),
              note: eb.ref('excluded.note'),
              device_updated_at: eb.ref('excluded.device_updated_at'),
              updated_at: sql`now()`,
            })),
          )
          .execute();
      }
    });
    return this.view(actor, jobId);
  }

  /** Adds one of the inspector's own photos (kept apart from the seller's originals). */
  async addPhoto(actor: Actor, jobId: string, body: { media_id: string; shot_code?: string; item_code?: string }) {
    this.assertInspector(actor);
    await this.db.transaction().execute(async (trx) => {
      const { insp, reshoot } = await this.lockWebInspection(trx, actor, jobId);
      const target = body.shot_code ? `shot:${body.shot_code}` : `item:${body.item_code}`;
      if (reshoot && !reshoot.has(target)) throw new AppError('ITEM_LOCKED', 409, 'Only the photos QC asked to redo can be added now', { target });
      const t = await this.templates.load(insp.template_id);
      if (body.shot_code && !t.domain.shots.some((s) => s.code === body.shot_code)) throw Errors.validation(`Unknown photo "${body.shot_code}"`);
      if (body.item_code && !t.itemIds.has(body.item_code)) throw Errors.validation(`Unknown checklist item "${body.item_code}"`);
      const media = await trx
        .selectFrom('media.media_objects')
        .select(['id', 'uploaded_by', 'owner_context_type', 'status', 'sha256'])
        .where('id', '=', body.media_id)
        .executeTakeFirst();
      if (!media || media.uploaded_by !== actor.userId || media.owner_context_type !== 'inspection') {
        throw Errors.validation('Upload the photo first (purpose "inspection")');
      }
      if (media.status !== 'uploaded' && media.status !== 'processed') throw new AppError('UPLOAD_INCOMPLETE', 409, 'The photo has not finished uploading');
      const inserted = await trx
        .insertInto('inspection.inspection_media')
        .values({ inspection_id: insp.id, media_id: media.id, shot_code: body.shot_code ?? null, item_code: body.item_code ?? null, captured_at: new Date() })
        .onConflict((oc) => oc.column('media_id').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!inserted) return;
      await trx.updateTable('media.media_objects').set({ owner_context_id: insp.id }).where('id', '=', media.id).execute();

      // Fraud checks for QC: the same file twice in this report, or one of the seller's own photos passed off
      // as an inspection photo.
      const flags = new Set(insp.flags);
      const sameFile = await trx
        .selectFrom('inspection.inspection_media as im')
        .innerJoin('media.media_objects as mo', 'mo.id', 'im.media_id')
        .select('im.id')
        .where('im.inspection_id', '=', insp.id)
        .where('mo.sha256', '=', media.sha256)
        .where('im.media_id', '<>', media.id)
        .executeTakeFirst();
      if (sameFile) flags.add('duplicate_image');
      const sellerCopy = await trx
        .selectFrom('acquisition.listing_submissions as s')
        .innerJoin('acquisition.submission_photos as p', 'p.submission_id', 's.id')
        .innerJoin('media.media_objects as mo', 'mo.id', 'p.media_id')
        .select('p.id')
        .where('s.inspection_job_id', '=', jobId)
        .where('mo.sha256', '=', media.sha256)
        .executeTakeFirst();
      if (sellerCopy) flags.add('seller_photo_reused');
      if (flags.size !== insp.flags.length) await trx.updateTable('inspection.inspections').set({ flags: [...flags] }).where('id', '=', insp.id).execute();
    });
    return this.view(actor, jobId);
  }

  async removePhoto(actor: Actor, jobId: string, mediaId: string) {
    this.assertInspector(actor);
    await this.db.transaction().execute(async (trx) => {
      const { insp, reshoot } = await this.lockWebInspection(trx, actor, jobId);
      const row = await trx.selectFrom('inspection.inspection_media').select(['id', 'shot_code', 'item_code']).where('inspection_id', '=', insp.id).where('media_id', '=', mediaId).executeTakeFirst();
      if (!row) throw Errors.notFound('Photo');
      const target = row.shot_code ? `shot:${row.shot_code}` : `item:${row.item_code}`;
      if (reshoot && !reshoot.has(target)) throw new AppError('ITEM_LOCKED', 409, 'Only the photos QC asked to redo can be changed now', { target });
      await trx.deleteFrom('inspection.inspection_media').where('id', '=', row.id).execute();
    });
    return this.view(actor, jobId);
  }

  /**
   * Hands the report to QC through the same step as the phone app: the car becomes "inspection completed" and the
   * admins are told. Inspectors never approve or publish; that stays with QC and the admin.
   */
  async submit(actor: Actor, jobId: string, meta: RequestMeta) {
    this.assertInspector(actor);
    await this.db.transaction().execute(async (trx) => {
      const { insp, job } = await this.lockWebInspection(trx, actor, jobId);
      try {
        await this.sync.submitInspection(trx, actor, insp, job, new Date());
      } catch (err) {
        if (err instanceof Reject) throw new AppError(err.code as 'INSPECTION_INCOMPLETE', 422, err.message, err.details);
        throw err;
      }
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'inspection.submitted_web', entityType: 'inspection', entityId: insp.id, after: { job_id: jobId }, meta });
    });
    return this.view(actor, jobId);
  }

  // ---------------------------------------------------------------- helpers
  private assertInspector(actor: Actor) {
    if (!this.authz.hasAnywhere(actor, 'inspection.perform')) throw new AppError('FORBIDDEN', 403, 'Only inspectors can use the inspector portal');
  }

  private summaryQuery(actor: Actor) {
    return this.db
      .selectFrom('inspection.inspection_jobs as j')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'j.vehicle_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 'j.city_id')
      .leftJoin('acquisition.listing_submissions as s', 's.inspection_job_id', 'j.id')
      .leftJoin('vehicle.makes as smk', 'smk.id', 's.make_id')
      .leftJoin('vehicle.models as smd', 'smd.id', 's.model_id')
      .leftJoin('vehicle.makes as vmk', 'vmk.id', 'v.make_id')
      .leftJoin('vehicle.models as vmd', 'vmd.id', 'v.model_id')
      .select([
        'j.id',
        'j.job_number',
        'j.purpose',
        'j.status',
        'j.address',
        'j.scheduled_start',
        'v.td_number',
        'v.registration_normalized',
        'ct.name as city',
        's.id as submission_id',
        'smk.name as s_make',
        'smd.name as s_model',
        (eb) =>
          eb
            .selectFrom('inspection.inspections as i')
            .select('i.status')
            .whereRef('i.job_id', '=', 'j.id')
            .where('i.status', '<>', 'rejected')
            .limit(1)
            .as('inspection_status'),
        'vmk.name as v_make',
        'vmd.name as v_model',
        'v.mfg_year as v_year',
        's.mfg_year as s_year',
      ])
      .where('j.assignee_id', '=', actor.userId)
      .where('j.status', '<>', 'cancelled');
  }

  private toSummary(r: {
    id: string;
    job_number: string;
    purpose: string;
    status: string;
    address: string;
    scheduled_start: Date;
    td_number: string;
    registration_normalized: string | null;
    city: string;
    submission_id: string | null;
    s_make: string | null;
    s_model: string | null;
    inspection_status: string | null;
    v_make: string | null;
    v_model: string | null;
    v_year: number | null;
    s_year: number | null;
  }): InspectorPortalJobSummary {
    const make = r.s_make ?? r.v_make;
    const model = r.s_model ?? r.v_model;
    const name = make && model ? `${make} ${model}` : null;
    const year = r.s_year ?? r.v_year;
    return {
      id: r.id,
      job_number: r.job_number,
      purpose: r.purpose,
      status: r.status,
      td_number: r.td_number,
      registration: r.registration_normalized,
      title: name ? `${year ? `${year} ` : ''}${name}` : 'Vehicle',
      city: r.city,
      address: r.address,
      scheduled_start: r.scheduled_start.toISOString(),
      verified: !!r.submission_id,
      inspection_status: r.inspection_status,
    };
  }

  private async sellerPhotos(submissionId: string): Promise<SubmissionPhotoView[]> {
    const rows = await this.db
      .selectFrom('acquisition.submission_photos')
      .select(['slot', 'media_id', 'created_at'])
      .where('submission_id', '=', submissionId)
      .where('replaced_at', 'is', null)
      .execute();
    const order = new Map(SELLER_PHOTO_SLOT_CODES.map((c, i) => [c as string, i]));
    return rows
      .sort((a, b) => (order.get(a.slot) ?? 99) - (order.get(b.slot) ?? 99))
      .map((p) => ({ slot: p.slot, label: sellerPhotoLabel(p.slot), media_id: p.media_id, uploaded_at: p.created_at.toISOString() }));
  }

  private liveInspection(db: DbOrTrx, jobId: string) {
    return db
      .selectFrom('inspection.inspections')
      .selectAll()
      .where('job_id', '=', jobId)
      .where('status', '<>', 'rejected')
      .executeTakeFirst();
  }

  private async inspectionView(
    insp: NonNullable<Awaited<ReturnType<InspectorPortalService['liveInspection']>>>,
    template: Awaited<ReturnType<TemplatesService['load']>>['domain'],
  ): Promise<InspectorPortalInspection> {
    const [answers, photos, reshoot, captured] = await Promise.all([
      this.db
        .selectFrom('inspection.inspection_answers as a')
        .innerJoin('inspection.checklist_items as i', 'i.id', 'a.item_id')
        .select(['i.code', 'a.severity', 'a.note'])
        .where('a.inspection_id', '=', insp.id)
        .execute(),
      this.db
        .selectFrom('inspection.inspection_media')
        .select(['media_id', 'shot_code', 'item_code', 'captured_at'])
        .where('inspection_id', '=', insp.id)
        .orderBy('captured_at')
        .execute(),
      insp.status === 'reshoot_requested'
        ? this.db
            .selectFrom('inspection.qc_findings')
            .select(['target_type', 'target_ref', 'reason_code'])
            .where('inspection_id', '=', insp.id)
            .where('finding', '=', 'reshoot')
            .where('resolved_at', 'is', null)
            .execute()
        : Promise.resolve([]),
      this.sync.loadCaptured(this.db, insp.id),
    ]);
    return {
      id: insp.id,
      channel: insp.channel,
      status: insp.status,
      started_at: insp.started_at.toISOString(),
      checked_in_at: insp.checkin_at?.toISOString() ?? null,
      registration_seen: insp.registration_seen,
      odometer_km: insp.odometer_km,
      notes: insp.notes,
      public_remarks: insp.public_remarks,
      answers: answers.map((a) => ({ item_code: a.code, severity: a.severity as Severity | null, note: a.note })),
      photos: photos.map((p) => ({ media_id: p.media_id, shot_code: p.shot_code, item_code: p.item_code, captured_at: p.captured_at.toISOString() })),
      submitted_at: insp.submitted_at?.toISOString() ?? null,
      reshoot,
      editable: insp.channel === 'web' && INSPECTION_EDITABLE.includes(insp.status as InspectionStatus),
      missing: completenessIssues(template, captured),
    };
  }

  private async lockJob(trx: Trx, actor: Actor, jobId: string) {
    const job = await trx
      .selectFrom('inspection.inspection_jobs')
      .select(['id', 'status', 'assignee_id', 'template_code', 'vehicle_id'])
      .where('id', '=', jobId)
      .forUpdate()
      .executeTakeFirst();
    // Someone else's job looks exactly like a missing one.
    if (!job || job.assignee_id !== actor.userId || job.status === 'cancelled') throw Errors.notFound('Inspection job');
    return job;
  }

  /** The job's web inspection, locked, still editable; with the open QC redo targets when there are any. */
  private async lockWebInspection(trx: Trx, actor: Actor, jobId: string) {
    const job = await this.lockJob(trx, actor, jobId);
    const insp = await trx
      .selectFrom('inspection.inspections')
      .select(['id', 'template_id', 'status', 'flags', 'channel', 'inspector_id'])
      .where('job_id', '=', jobId)
      .where('status', '<>', 'rejected')
      .forUpdate()
      .executeTakeFirst();
    if (!insp) throw new AppError('INVALID_TRANSITION', 409, 'Check in to start the inspection first');
    if (insp.channel !== 'web') throw new AppError('INVALID_TRANSITION', 409, 'This inspection is being done in the Trust Drive Inspector app');
    if (insp.inspector_id !== actor.userId) throw Errors.notFound('Inspection job');
    if (!INSPECTION_EDITABLE.includes(insp.status as InspectionStatus)) {
      throw new AppError('INVALID_TRANSITION', 409, 'This report has been submitted and can no longer be changed');
    }
    let reshoot: Set<string> | null = null;
    if (insp.status === 'reshoot_requested') {
      const rows = await trx
        .selectFrom('inspection.qc_findings')
        .select(['target_type', 'target_ref'])
        .where('inspection_id', '=', insp.id)
        .where('finding', '=', 'reshoot')
        .where('resolved_at', 'is', null)
        .execute();
      reshoot = new Set(rows.map((r) => `${r.target_type}:${r.target_ref}`));
    }
    return { insp, job, reshoot };
  }
}
