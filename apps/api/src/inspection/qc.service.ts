import { Inject, Injectable } from '@nestjs/common';
import type { InspectionDetailView, QcDecisionBody, QcQueueItem, ReportView } from '@trust-drive/contracts';
import { inspectionJobMachine, inspectionMachine, scoreInspection, type CapturedInspection, type Severity } from '@trust-drive/domain';
import { sql } from 'kysely';
import { CasesService } from '../acquisition/cases.service';
import { DB, type Db, type Trx } from '../db/database';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { VehicleService } from '../vehicle/vehicle.module';
import { IntegrityService } from './integrity.service';
import { JobsService } from './jobs.service';
import { SyncService } from './sync.service';
import { TemplatesService } from './templates.service';
import { advanceSubmissionForJob } from '../verified/inspection-link';

const QC_LEASE_MINUTES = 30;

/** QC review loop and report generation (docs/architecture/04-inspection-qc-offline.md §2.5, §5). */
@Injectable()
export class QcService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    readonly transitions: TransitionService,
    private readonly templates: TemplatesService,
    private readonly sync: SyncService,
    private readonly jobs: JobsService,
    private readonly cases: CasesService,
    private readonly vehicles: VehicleService,
    private readonly tasks: OpsTaskService,
    readonly outbox: OutboxService,
    private readonly integrity: IntegrityService,
    private readonly audit: AuditService,
  ) {}

  async queue(actor: Actor): Promise<QcQueueItem[]> {
    const scope = this.authz.cityScope(actor, 'inspection.qc.review');
    if (scope !== 'all' && scope.length === 0) throw Errors.forbidden();
    let q = this.db
      .selectFrom('inspection.inspections as i')
      .innerJoin('inspection.inspection_jobs as j', 'j.id', 'i.job_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'j.vehicle_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 'j.city_id')
      .innerJoin('identity.users as u', 'u.id', 'i.inspector_id')
      .select(['i.id', 'i.job_id', 'j.job_number', 'j.purpose', 'v.registration_normalized', 'ct.name as city', 'u.name', 'i.submitted_at', 'i.status', 'i.flags', 'i.qc_lease_user_id', 'i.qc_lease_expires_at', 'i.inspector_id'])
      .select([
        sql<number>`(select count(*) from inspection.integrity_flags f where f.inspection_id = i.id and f.status = 'open' and f.severity = 'critical')::int`.as('critical'),
        sql<number>`(select count(*) from inspection.integrity_flags f where f.inspection_id = i.id and f.status = 'open' and f.severity = 'warning')::int`.as('warning'),
      ])
      .where((eb) =>
        eb.or([
          eb('i.status', '=', 'submitted'),
          eb.and([eb('i.status', '=', 'in_qc'), eb.or([eb('i.qc_lease_user_id', '=', actor.userId), eb('i.qc_lease_expires_at', '<', new Date())])]),
        ]),
      )
      .where('i.inspector_id', '<>', actor.userId)
      // A cancelled job (e.g. its lead was closed) needs no review.
      .where('j.status', '<>', 'cancelled');
    if (scope !== 'all') q = q.where('j.city_id', 'in', scope);
    const rows = await q.orderBy('i.submitted_at').limit(100).execute();
    return rows.map((r) => ({
      inspection_id: r.id,
      job_id: r.job_id,
      job_number: r.job_number,
      purpose: r.purpose,
      registration: r.registration_normalized,
      city: r.city,
      inspector_name: r.name,
      submitted_at: r.submitted_at?.toISOString() ?? null,
      status: r.status,
      flags: r.flags,
      integrity: { critical: Number(r.critical), warning: Number(r.warning) },
      claimed_by_me: r.qc_lease_user_id === actor.userId,
    }));
  }

  async claim(actor: Actor, inspectionId: string, meta: RequestMeta): Promise<InspectionDetailView> {
    // Fresh integrity checks before anyone reviews (photos may have arrived since submission).
    const pre = await this.db.selectFrom('inspection.inspections').select(['status', 'inspector_id']).where('id', '=', inspectionId).executeTakeFirst();
    if (pre && pre.inspector_id !== actor.userId && (pre.status === 'submitted' || pre.status === 'in_qc')) await this.integrity.run(inspectionId);
    await this.db.transaction().execute(async (trx) => {
      const i = await this.lockScoped(trx, actor, inspectionId, 'inspection.qc.review');
      if (i.inspector_id === actor.userId) throw new AppError('FOUR_EYES_VIOLATION', 403, 'You cannot review your own inspection');
      const leaseActive = i.qc_lease_expires_at && i.qc_lease_expires_at.getTime() > Date.now();
      if (i.status === 'in_qc' && leaseActive && i.qc_lease_user_id !== actor.userId) {
        throw new AppError('QC_LEASE_HELD', 409, 'Another reviewer is working on this inspection');
      }
      const leaseUntil = new Date(Date.now() + QC_LEASE_MINUTES * 60_000);
      if (i.status === 'submitted') {
        await this.transitions.apply(trx, {
          machine: inspectionMachine,
          table: ['inspection', 'inspections'],
          id: inspectionId,
          event: 'claim',
          actorUserId: actor.userId,
          set: { qc_lease_user_id: actor.userId, qc_lease_expires_at: leaseUntil },
        });
      } else if (i.status === 'in_qc') {
        await trx
          .updateTable('inspection.inspections')
          .set({ qc_lease_user_id: actor.userId, qc_lease_expires_at: leaseUntil, version: sql`version + 1` })
          .where('id', '=', inspectionId)
          .execute();
      } else {
        throw Errors.invalidTransition(i.status, 'claim');
      }
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'qc.claimed', entityType: 'inspection', entityId: inspectionId, meta });
    });
    return this.detail(actor, inspectionId);
  }

  async decide(actor: Actor, inspectionId: string, body: QcDecisionBody, meta: RequestMeta): Promise<{ status: string; report_id: string | null; reinspection_job_id: string | null }> {
    return this.db.transaction().execute(async (trx) => {
      const i = await this.lockScoped(trx, actor, inspectionId, 'inspection.qc.review');
      if (i.inspector_id === actor.userId) throw new AppError('FOUR_EYES_VIOLATION', 403, 'You cannot review your own inspection');
      if (i.status !== 'in_qc') throw Errors.invalidTransition(i.status, body.outcome);
      if (i.qc_lease_user_id !== actor.userId || !i.qc_lease_expires_at || i.qc_lease_expires_at.getTime() < Date.now()) {
        throw new AppError('QC_LEASE_HELD', 409, 'Claim the inspection before deciding (your review lease may have expired)');
      }
      if (i.version !== body.version) throw Errors.versionConflict(i.version);
      if (body.outcome === 'approved') {
        const blocking = await this.integrity.openCritical(trx, inspectionId);
        if (blocking > 0) {
          throw new AppError('INTEGRITY_FLAGS_OPEN', 409, `${blocking} critical integrity flag${blocking === 1 ? ' is' : 's are'} open. A QC lead must clear ${blocking === 1 ? 'it' : 'them'} with a reason, or request a reshoot or reject.`);
        }
      }

      const template = await this.templates.load(i.template_id);
      const captured = await this.sync.loadCaptured(trx, inspectionId);
      for (const f of body.findings) this.assertTargetExists(template.domain, captured, f);

      const review = await trx
        .insertInto('inspection.qc_reviews')
        .values({ inspection_id: inspectionId, reviewer_id: actor.userId, outcome: body.outcome, notes: body.notes ?? null })
        .returning('id')
        .executeTakeFirstOrThrow();
      for (const f of body.findings) {
        const original = f.target_type === 'item' ? (captured.answers.find((a) => a.itemCode === f.target_ref)?.severity ?? null) : null;
        await trx
          .insertInto('inspection.qc_findings')
          .values({
            qc_review_id: review.id,
            inspection_id: inspectionId,
            target_type: f.target_type,
            target_ref: f.target_ref,
            finding: f.finding,
            reason_code: f.reason_code,
            original_value: JSON.stringify(original),
            adjusted_value: f.adjusted_severity ? JSON.stringify(f.adjusted_severity) : null,
            // adjustments are applied now; reshoots stay open until the inspector resubmits
            resolved_at: f.finding === 'adjust' ? new Date() : null,
          })
          .execute();
      }

      const clearLease = { qc_lease_user_id: null, qc_lease_expires_at: null };
      let reportId: string | null = null;
      let reinspectionJobId: string | null = null;

      if (body.outcome === 'approved') {
        await this.transitions.apply(trx, { machine: inspectionMachine, table: ['inspection', 'inspections'], id: inspectionId, event: 'approve', actorUserId: actor.userId, set: clearLease });
        await this.transitions.apply(trx, { machine: inspectionJobMachine, table: ['inspection', 'inspection_jobs'], id: i.job_id, event: 'approve', actorUserId: actor.userId, set: { lock_device_id: null, lock_expires_at: null, updated_at: new Date() } });
        reportId = await this.generateReport(trx, actor, i, captured, review.id);
        if (i.odometer_km !== null) await this.vehicles.recordOdometer(trx, i.vehicle_id, i.odometer_km, 'inspection', inspectionId);
        if (i.case_id && (i.purpose === 'evaluation' || i.purpose === 'reinspection')) await this.cases.markEvaluated(trx, i.case_id, actor.userId, reportId);
        await advanceSubmissionForJob(trx, this, i.job_id, 'inspection_approved', actor.userId);
        await this.outbox.add(trx, { aggregateType: 'inspection', aggregateId: inspectionId, eventType: 'inspection.approved', payload: { inspection_id: inspectionId, report_id: reportId, job_id: i.job_id } });
      } else if (body.outcome === 'reshoot') {
        await this.transitions.apply(trx, { machine: inspectionMachine, table: ['inspection', 'inspections'], id: inspectionId, event: 'request_reshoot', actorUserId: actor.userId, reason: body.notes ?? null, set: clearLease });
        await this.transitions.apply(trx, { machine: inspectionJobMachine, table: ['inspection', 'inspection_jobs'], id: i.job_id, event: 'reopen', actorUserId: actor.userId });
        await this.outbox.add(trx, {
          aggregateType: 'inspection',
          aggregateId: inspectionId,
          eventType: 'inspection.reshoot_requested',
          payload: { inspection_id: inspectionId, job_id: i.job_id, inspector_id: i.inspector_id, count: body.findings.filter((f) => f.finding === 'reshoot').length },
        });
      } else {
        await this.transitions.apply(trx, { machine: inspectionMachine, table: ['inspection', 'inspections'], id: inspectionId, event: 'reject', actorUserId: actor.userId, reason: body.notes ?? null, set: clearLease });
        await this.transitions.apply(trx, {
          machine: inspectionJobMachine,
          table: ['inspection', 'inspection_jobs'],
          id: i.job_id,
          event: 'cancel',
          actorUserId: actor.userId,
          reason: 'qc_rejected',
          set: { cancel_reason: 'qc_rejected', lock_device_id: null, lock_expires_at: null, updated_at: new Date() },
        });
        // A verified listing goes back to the admin, who books the next inspection; other routes get an
        // unassigned reinspection job as before.
        const verified = await advanceSubmissionForJob(trx, this, i.job_id, 'inspection_rejected', actor.userId);
        if (!verified) reinspectionJobId = await this.createReinspection(trx, actor, i.job_id);
      }

      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: `qc.${body.outcome}`,
        entityType: 'inspection',
        entityId: inspectionId,
        after: { review_id: review.id, findings: body.findings.length, report_id: reportId, reinspection_job_id: reinspectionJobId },
        meta,
      });
      const status = body.outcome === 'approved' ? 'approved' : body.outcome === 'reshoot' ? 'reshoot_requested' : 'rejected';
      return { status, report_id: reportId, reinspection_job_id: reinspectionJobId };
    });
  }

  async detail(actor: Actor, inspectionId: string): Promise<InspectionDetailView> {
    const i = await this.db
      .selectFrom('inspection.inspections as i')
      .innerJoin('inspection.inspection_jobs as j', 'j.id', 'i.job_id')
      .innerJoin('identity.users as u', 'u.id', 'i.inspector_id')
      .selectAll('i')
      .select(['j.city_id', 'u.name as inspector_name'])
      .where('i.id', '=', inspectionId)
      .executeTakeFirst();
    if (!i || !this.authz.can(actor, 'inspection.job.read', { cityId: i.city_id })) throw Errors.notFound('Inspection');
    const template = await this.templates.load(i.template_id);
    const [answers, damages, tyres, obd, media, findings, report, job, integrityFlags] = await Promise.all([
      this.db
        .selectFrom('inspection.inspection_answers as a')
        .innerJoin('inspection.checklist_items as ci', 'ci.id', 'a.item_id')
        .select(['ci.code', 'a.severity', 'a.value', 'a.note'])
        .where('a.inspection_id', '=', inspectionId)
        .execute(),
      this.db.selectFrom('inspection.damage_marks').selectAll().where('inspection_id', '=', inspectionId).where('deleted', '=', false).execute(),
      this.db.selectFrom('inspection.tyre_readings').selectAll().where('inspection_id', '=', inspectionId).execute(),
      this.db.selectFrom('inspection.obd_codes').selectAll().where('inspection_id', '=', inspectionId).execute(),
      this.db
        .selectFrom('inspection.inspection_media as im')
        .innerJoin('media.media_objects as mo', 'mo.id', 'im.media_id')
        .select(['im.media_id', 'im.shot_code', 'im.item_code', 'im.damage_mark_id', 'mo.status'])
        .where('im.inspection_id', '=', inspectionId)
        .orderBy('im.created_at')
        .execute(),
      this.db
        .selectFrom('inspection.qc_findings')
        .select(['target_type', 'target_ref', 'finding', 'reason_code'])
        .where('inspection_id', '=', inspectionId)
        .where('resolved_at', 'is', null)
        .execute(),
      this.db.selectFrom('inspection.inspection_reports').select('id').where('inspection_id', '=', inspectionId).executeTakeFirst(),
      this.jobs.getView(i.job_id),
      this.integrity.flags(inspectionId),
    ]);
    const leaseActive = i.qc_lease_user_id && i.qc_lease_expires_at && i.qc_lease_expires_at.getTime() > Date.now();
    return {
      id: i.id,
      status: i.status,
      version: i.version,
      job,
      inspector: { id: i.inspector_id, name: i.inspector_name },
      started_at: i.started_at.toISOString(),
      submitted_at: i.submitted_at?.toISOString() ?? null,
      checkin: i.checkin_at ? { at: i.checkin_at.toISOString(), lat: i.checkin_lat!, lng: i.checkin_lng!, accuracy_m: i.checkin_accuracy_m } : null,
      registration_seen: i.registration_seen,
      vin_entered: i.vin_entered,
      odometer_km: i.odometer_km,
      notes: i.notes,
      test_drive_skipped_reason: i.test_drive_skipped_reason,
      flags: i.flags,
      template: template.view,
      answers: answers.map((a) => ({ item_code: a.code, severity: a.severity, value: a.value, note: a.note })),
      damages: damages.map((d) => ({ id: d.id, panel_code: d.panel_code, damage_type: d.damage_type, severity: d.severity, note: d.note })),
      tyres: tyres.map((t) => ({ position: t.position, tread_mm: t.tread_mm, brand: t.brand })),
      obd_codes: obd.map((o) => ({ code: o.code, description: o.description, status: o.status })),
      media: media.map((m) => ({ media_id: m.media_id, shot_code: m.shot_code, item_code: m.item_code, damage_id: m.damage_mark_id, status: m.status })),
      open_findings: findings,
      qc_lease: leaseActive ? { user_id: i.qc_lease_user_id!, expires_at: i.qc_lease_expires_at!.toISOString() } : null,
      report_id: report?.id ?? null,
      integrity: { checked_at: i.integrity_checked_at?.toISOString() ?? null, flags: integrityFlags },
    };
  }

  async report(actor: Actor, reportId: string): Promise<ReportView> {
    const r = await this.db
      .selectFrom('inspection.inspection_reports as r')
      .innerJoin('inspection.inspection_jobs as j', 'j.id', 'r.job_id')
      .selectAll('r')
      .select('j.city_id')
      .where('r.id', '=', reportId)
      .executeTakeFirst();
    if (!r || !this.authz.can(actor, 'inspection.job.read', { cityId: r.city_id })) throw Errors.notFound('Report');
    return {
      id: r.id,
      vehicle_id: r.vehicle_id,
      inspection_id: r.inspection_id,
      version: r.version,
      overall_score: r.overall_score,
      section_scores: r.section_scores as ReportView['section_scores'],
      red_flags: r.red_flags,
      retail_eligible: r.retail_eligible,
      generated_at: r.generated_at.toISOString(),
      superseded_by: r.superseded_by,
      internal: r.internal_payload,
    };
  }

  // ------------------------------------------------------------------ internals
  private async lockScoped(trx: Trx, actor: Actor, inspectionId: string, permission: 'inspection.qc.review') {
    const i = await trx
      .selectFrom('inspection.inspections as i')
      .innerJoin('inspection.inspection_jobs as j', 'j.id', 'i.job_id')
      .select([
        'i.id',
        'i.status',
        'i.version',
        'i.template_id',
        'i.inspector_id',
        'i.job_id',
        'i.qc_lease_user_id',
        'i.qc_lease_expires_at',
        'i.odometer_km',
        'i.registration_seen',
        'i.flags',
        'i.notes',
        'j.city_id',
        'j.vehicle_id',
        'j.case_id',
        'j.purpose',
      ])
      .where('i.id', '=', inspectionId)
      .forUpdate()
      .executeTakeFirst();
    if (!i || !this.authz.can(actor, 'inspection.job.read', { cityId: i.city_id })) throw Errors.notFound('Inspection');
    this.authz.require(actor, permission, { cityId: i.city_id });
    return i;
  }

  private assertTargetExists(t: { items: { code: string }[]; shots: { code: string }[] }, c: CapturedInspection, f: QcDecisionBody['findings'][number]) {
    const ok =
      (f.target_type === 'item' && t.items.some((x) => x.code === f.target_ref)) ||
      (f.target_type === 'shot' && t.shots.some((x) => x.code === f.target_ref)) ||
      (f.target_type === 'damage' && c.damages.some((d) => d.id === f.target_ref));
    if (!ok) throw Errors.validation(`Unknown ${f.target_type} "${f.target_ref}"`);
  }

  /** Immutable, versioned report from the approved data (QC adjustments applied and recorded). */
  private async generateReport(
    trx: Trx,
    actor: Actor,
    i: { id: string; job_id: string; vehicle_id: string; case_id: string | null; template_id: string; odometer_km: number | null; registration_seen: string | null; flags: string[]; notes: string | null },
    captured: CapturedInspection,
    reviewId: string,
  ): Promise<string> {
    const template = await this.templates.load(i.template_id);
    const adjustments = await trx
      .selectFrom('inspection.qc_findings')
      .select(['target_ref', 'original_value', 'adjusted_value', 'reason_code'])
      .where('inspection_id', '=', i.id)
      .where('finding', '=', 'adjust')
      .execute();
    const answers = captured.answers.map((a) => {
      const adj = adjustments.filter((x) => x.target_ref === a.itemCode).pop();
      return adj ? { ...a, severity: adj.adjusted_value as Severity } : a;
    });
    const score = scoreInspection(template.domain, { answers, tyres: captured.tyres, damages: captured.damages });
    const redFlags = [...score.redFlags, ...(i.flags.includes('odometer_lower_than_history') ? ['odometer_lower_than_history'] : [])];
    const retailEligible = score.retailEligible && redFlags.length === 0;
    const previous = await trx
      .selectFrom('inspection.inspection_reports')
      .select(['id', 'version'])
      .where('vehicle_id', '=', i.vehicle_id)
      .orderBy('version', 'desc')
      .limit(1)
      .executeTakeFirst();
    const damages = await trx.selectFrom('inspection.damage_marks').select(['panel_code', 'damage_type', 'severity']).where('inspection_id', '=', i.id).where('deleted', '=', false).execute();
    const obd = await trx.selectFrom('inspection.obd_codes').select(['code', 'status']).where('inspection_id', '=', i.id).execute();
    const reg = i.registration_seen ?? '';

    const report = await trx
      .insertInto('inspection.inspection_reports')
      .values({
        vehicle_id: i.vehicle_id,
        inspection_id: i.id,
        job_id: i.job_id,
        case_id: i.case_id,
        version: (previous?.version ?? 0) + 1,
        overall_score: score.overall,
        section_scores: JSON.stringify(score.sections),
        red_flags: redFlags,
        retail_eligible: retailEligible,
        // Customer-facing: no seller data, registration masked, no VIN.
        public_payload: JSON.stringify({
          overall_score: score.overall,
          sections: score.sections,
          red_flags: redFlags,
          odometer_km: i.odometer_km,
          registration_masked: reg.length > 4 ? `${reg.slice(0, 4)}****${reg.slice(-2)}` : null,
          damages: damages.map((d) => ({ panel: d.panel_code, type: d.damage_type, severity: d.severity })),
          tyres: captured.tyres.map((t) => ({ position: t.position, tread_mm: t.treadMm })),
        }),
        internal_payload: JSON.stringify({
          answers,
          adjustments,
          damages,
          tyres: captured.tyres,
          obd_codes: obd,
          flags: i.flags,
          notes: i.notes,
          qc_review_id: reviewId,
          approved_by: actor.userId,
        }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (previous) {
      await trx.updateTable('inspection.inspection_reports').set({ superseded_by: report.id }).where('id', '=', previous.id).execute();
    }
    return report.id;
  }

  /** A rejected inspection gets a fresh, unassigned reinspection job (ops decides who goes). */
  private async createReinspection(trx: Trx, actor: Actor, jobId: string): Promise<string> {
    const old = await trx.selectFrom('inspection.inspection_jobs').selectAll().where('id', '=', jobId).executeTakeFirstOrThrow();
    const n = (await sql<{ n: string }>`select platform.next_number('INSP') as n`.execute(trx)).rows[0]!.n;
    const start = new Date(Math.max(Date.now(), old.scheduled_start.getTime()) + 24 * 3600_000);
    const job = await trx
      .insertInto('inspection.inspection_jobs')
      .values({
        job_number: n,
        purpose: 'reinspection',
        vehicle_id: old.vehicle_id,
        case_id: old.case_id,
        inventory_unit_id: old.inventory_unit_id,
        city_id: old.city_id,
        template_code: old.template_code,
        address: old.address,
        scheduled_start: start,
        scheduled_end: new Date(start.getTime() + 90 * 60_000),
        status: 'unassigned',
        created_by: actor.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.transitions.recordInitial(trx, inspectionJobMachine.name, job.id, 'unassigned', actor.userId);
    await this.tasks.create(trx, {
      type: 'assign_inspector',
      entityType: 'inspection_job',
      entityId: job.id,
      title: `${n}: reinspection needed (QC rejected ${old.job_number})`,
      cityId: old.city_id,
      dueInMinutes: 120,
      priority: 1,
    });
    return job.id;
  }
}
