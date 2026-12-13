import { Inject, Injectable } from '@nestjs/common';
import type { AutoAssignResult, InspectionJobView, InspectorView } from '@trust-drive/contracts';
import { inspectionJobMachine, maskPhone, pickInspector, type InspectorCandidate } from '@trust-drive/domain';
import { sql } from 'kysely';
import { z } from 'zod';
import type { createEvaluationJobBody, jobListQuery } from '@trust-drive/contracts';
import { CasesService } from '../acquisition/cases.service';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';

const DEFAULT_WINDOW_MINUTES = 90;
const INSPECTOR_ROLES = ['inspector', 'senior_inspector'];

/** Scheduling and assignment of inspection jobs (docs/architecture/04-inspection-qc-offline.md §3). */
@Injectable()
export class JobsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly cases: CasesService,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly tasks: OpsTaskService,
  ) {}

  async createEvaluationJob(actor: Actor, caseId: string, body: z.infer<typeof createEvaluationJobBody>, meta: RequestMeta) {
    // A car in the verified-listing flow is inspected through that flow (its checklist, its photos for the
    // inspector, its status); a job booked here would not be linked to it.
    const verified = await this.db
      .selectFrom('acquisition.listing_submissions as s')
      .innerJoin('vehicle.vehicles as v', 'v.id', 's.vehicle_id')
      .select(['v.td_number'])
      .where('s.case_id', '=', caseId)
      .where('s.status', 'not in', ['rejected', 'sold'])
      .executeTakeFirst();
    if (verified) {
      throw new AppError('INVALID_TRANSITION', 409, `This car is a TrustDrive verified listing (${verified.td_number}). Book its inspection from Verified listings.`);
    }
    try {
      const jobId = await this.db.transaction().execute((trx) => this.scheduleEvaluation(trx, actor, caseId, body, meta));
      return this.getView(jobId);
    } catch (err) {
      if (isUniqueViolation(err, 'inspection_jobs_active_case_uq')) {
        throw new AppError('INVALID_TRANSITION', 409, 'This case already has an active evaluation job. Cancel it before scheduling another.');
      }
      throw err;
    }
  }

  /**
   * Books an evaluation inspection for a case inside the caller's transaction and returns the job id. Shared by the
   * ops case page and verified listings (which pass `case_version: null`, may qualify a new case, and add
   * instructions for the inspector).
   */
  async scheduleEvaluation(
    trx: Trx,
    actor: Actor,
    caseId: string,
    body: Omit<z.infer<typeof createEvaluationJobBody>, 'case_version'> & { case_version: number | null },
    meta: RequestMeta,
    opts: { qualifyIfNew?: boolean; reinspection?: boolean; instructions?: string | null; templateCode?: string } = {},
  ): Promise<string> {
    const start = new Date(body.scheduled_start);
    const end = body.scheduled_end ? new Date(body.scheduled_end) : new Date(start.getTime() + DEFAULT_WINDOW_MINUTES * 60_000);
    if (end <= start) throw Errors.validation('scheduled_end must be after scheduled_start');
    const c = await this.cases.prepareEvaluation(trx, actor, caseId, body.case_version, { qualifyIfNew: opts.qualifyIfNew, reinspection: opts.reinspection });
    this.authz.require(actor, 'inspection.job.manage', { cityId: c.cityId });
    if (body.assignee_id) await this.assertInspector(trx, body.assignee_id, c.vehicleId);
    const n = (await sql<{ n: string }>`select platform.next_number('INSP') as n`.execute(trx)).rows[0]!.n;
    const status = body.assignee_id ? 'assigned' : 'unassigned';
    const job = await trx
      .insertInto('inspection.inspection_jobs')
      .values({
        job_number: n,
        purpose: opts.reinspection ? 'reinspection' : 'evaluation',
        vehicle_id: c.vehicleId,
        case_id: caseId,
        city_id: c.cityId,
        address: body.address,
        scheduled_start: start,
        scheduled_end: end,
        assignee_id: body.assignee_id ?? null,
        status,
        instructions: opts.instructions ?? null,
        ...(opts.templateCode ? { template_code: opts.templateCode } : {}),
        created_by: actor.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.transitions.recordInitial(trx, inspectionJobMachine.name, job.id, status, actor.userId);
    if (!body.assignee_id) {
      await this.tasks.create(trx, {
        type: 'assign_inspector',
        entityType: 'inspection_job',
        entityId: job.id,
        title: `${n} (${c.caseNumber}): assign an inspector`,
        cityId: c.cityId,
        dueInMinutes: 60,
        priority: 2,
      });
    }
    await this.outbox.add(trx, {
      aggregateType: 'inspection_job',
      aggregateId: job.id,
      eventType: 'inspection_job.created',
      payload: { job_id: job.id, case_id: caseId, assignee_id: body.assignee_id ?? null },
    });
    await this.audit.record(trx, {
      actorUserId: actor.userId,
      action: 'inspection_job.created',
      entityType: 'inspection_job',
      entityId: job.id,
      after: { case_id: caseId, scheduled_start: start, assignee_id: body.assignee_id ?? null },
      meta,
    });
    return job.id;
  }

  /**
   * Certification inspection of a car in Trust Drive stock (after refurbishment), at its hub.
   * Its approved report is what the retail listing shows (docs/architecture/03 §8).
   */
  async createCertificationJob(actor: Actor, unitId: string, body: { scheduled_start: string; assignee_id?: string }, meta: RequestMeta) {
    const start = new Date(body.scheduled_start);
    try {
      const jobId = await this.db.transaction().execute(async (trx) => {
        const unit = await trx
          .selectFrom('inventory.inventory_units as u')
          .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
          .select(['u.id', 'u.vehicle_id', 'u.status', 'u.unit_number', 'h.city_id', 'h.name as hub_name', 'h.address'])
          .where('u.id', '=', unitId)
          .executeTakeFirst();
        if (!unit) throw Errors.notFound('Stock unit');
        this.authz.require(actor, 'inspection.job.manage', { cityId: unit.city_id });
        if (!['received', 'refurbishing', 'ready'].includes(unit.status)) throw Errors.invalidTransition(unit.status, 'certify');
        if (body.assignee_id) await this.assertInspector(trx, body.assignee_id, unit.vehicle_id);
        const n = (await sql<{ n: string }>`select platform.next_number('INSP') as n`.execute(trx)).rows[0]!.n;
        const status = body.assignee_id ? 'assigned' : 'unassigned';
        const job = await trx
          .insertInto('inspection.inspection_jobs')
          .values({
            job_number: n,
            purpose: 'certification',
            vehicle_id: unit.vehicle_id,
            case_id: null,
            inventory_unit_id: unit.id,
            city_id: unit.city_id,
            address: unit.address ?? `${unit.hub_name} (Trust Drive hub)`,
            scheduled_start: start,
            scheduled_end: new Date(start.getTime() + DEFAULT_WINDOW_MINUTES * 60_000),
            assignee_id: body.assignee_id ?? null,
            status,
            created_by: actor.userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.transitions.recordInitial(trx, inspectionJobMachine.name, job.id, status, actor.userId);
        await this.outbox.add(trx, {
          aggregateType: 'inspection_job',
          aggregateId: job.id,
          eventType: 'inspection_job.created',
          payload: { job_id: job.id, inventory_unit_id: unitId, assignee_id: body.assignee_id ?? null },
        });
        await this.audit.record(trx, { actorUserId: actor.userId, action: 'inspection_job.created', entityType: 'inspection_job', entityId: job.id, after: { inventory_unit_id: unitId, purpose: 'certification' }, meta });
        return job.id;
      });
      return this.getView(jobId);
    } catch (err) {
      if (isUniqueViolation(err, 'inspection_jobs_active_unit_uq')) {
        throw new AppError('INVALID_TRANSITION', 409, 'This car already has an active certification inspection');
      }
      throw err;
    }
  }

  async assign(actor: Actor, jobId: string, input: { version: number; inspector_id: string }, meta: RequestMeta) {
    await this.db.transaction().execute(async (trx) => {
      const job = await this.getScoped(trx, actor, jobId, 'inspection.job.manage');
      if (job.status === 'in_progress' && job.lock_device_id) {
        throw new AppError('INVALID_TRANSITION', 409, 'The inspector has started this job. Release the device lease before reassigning.');
      }
      await this.assertInspector(trx, input.inspector_id, job.vehicle_id);
      const r = await this.transitions.apply(trx, {
        machine: inspectionJobMachine,
        table: ['inspection', 'inspection_jobs'],
        id: jobId,
        event: 'assign',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        set: { assignee_id: input.inspector_id, updated_at: new Date() },
      });
      await this.tasks.closeOpen(trx, jobId, ['assign_inspector'], actor.userId);
      await this.outbox.add(trx, {
        aggregateType: 'inspection_job',
        aggregateId: jobId,
        eventType: 'inspection_job.assigned',
        payload: { job_id: jobId, assignee_id: input.inspector_id, previous_assignee_id: job.assignee_id },
      });
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'inspection_job.assigned',
        entityType: 'inspection_job',
        entityId: jobId,
        before: { assignee_id: job.assignee_id },
        after: { assignee_id: input.inspector_id, version: r.version },
        meta,
      });
    });
    return this.getView(jobId);
  }

  /**
   * Cancels the case's open inspection jobs that nobody has started (no inspection recorded yet), inside the
   * caller's transaction, so a new booking can take their place. Started jobs are left alone. Returns their numbers.
   */
  async replaceUnstarted(trx: Trx, actor: Actor, caseId: string, reason: string, meta: RequestMeta): Promise<string[]> {
    const stale = await trx
      .selectFrom('inspection.inspection_jobs as j')
      .select(['j.id', 'j.job_number'])
      .where('j.case_id', '=', caseId)
      .where('j.status', 'in', ['unassigned', 'assigned'])
      .where('j.purpose', 'in', ['evaluation', 'reinspection'])
      .where((eb) => eb.not(eb.exists(eb.selectFrom('inspection.inspections as i').select('i.id').whereRef('i.job_id', '=', 'j.id'))))
      .forUpdate()
      .execute();
    for (const j of stale) {
      await this.transitions.apply(trx, {
        machine: inspectionJobMachine,
        table: ['inspection', 'inspection_jobs'],
        id: j.id,
        event: 'cancel',
        actorUserId: actor.userId,
        reason,
        set: { cancel_reason: reason, lock_device_id: null, lock_expires_at: null, updated_at: new Date() },
      });
      await this.tasks.closeOpen(trx, j.id, ['assign_inspector'], actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'inspection_job.cancelled', entityType: 'inspection_job', entityId: j.id, after: { reason }, meta });
    }
    return stale.map((j) => j.job_number);
  }

  async cancel(actor: Actor, jobId: string, input: { version: number; reason: string }, meta: RequestMeta) {
    await this.db.transaction().execute(async (trx) => {
      await this.getScoped(trx, actor, jobId, 'inspection.job.manage');
      await this.transitions.apply(trx, {
        machine: inspectionJobMachine,
        table: ['inspection', 'inspection_jobs'],
        id: jobId,
        event: 'cancel',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        reason: input.reason,
        set: { cancel_reason: input.reason, lock_device_id: null, lock_expires_at: null, updated_at: new Date() },
      });
      await this.tasks.closeOpen(trx, jobId, ['assign_inspector'], actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'inspection_job.cancelled', entityType: 'inspection_job', entityId: jobId, after: input, meta });
    });
    return this.getView(jobId);
  }

  /** For lost/broken devices: lets the job be continued or reassigned. Data already synced is kept. */
  async releaseLease(actor: Actor, jobId: string, meta: RequestMeta) {
    await this.db.transaction().execute(async (trx) => {
      const job = await this.getScoped(trx, actor, jobId, 'inspection.job.manage');
      await trx
        .updateTable('inspection.inspection_jobs')
        .set({ lock_device_id: null, lock_expires_at: null, updated_at: sql`now()`, version: sql`version + 1` })
        .where('id', '=', jobId)
        .execute();
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'inspection_job.lease_released',
        entityType: 'inspection_job',
        entityId: jobId,
        before: { lock_device_id: job.lock_device_id },
        meta,
      });
    });
    return this.getView(jobId);
  }

  async list(actor: Actor, q: z.infer<typeof jobListQuery>): Promise<InspectionJobView[]> {
    const scope = this.authz.cityScope(actor, 'inspection.job.read');
    if (scope !== 'all' && scope.length === 0) throw Errors.forbidden();
    let query = this.viewQuery();
    if (scope !== 'all') query = query.where('j.city_id', 'in', scope);
    if (q.status) query = query.where('j.status', '=', q.status);
    if (q.assignee === 'me') query = query.where('j.assignee_id', '=', actor.userId);
    else if (q.assignee === 'unassigned') query = query.where('j.assignee_id', 'is', null);
    else if (q.assignee) query = query.where('j.assignee_id', '=', q.assignee);
    const rows = await query.orderBy('j.scheduled_start').limit(q.limit).execute();
    return rows.map((r) => this.toView(r));
  }

  // ------------------------------------------------------------------ auto-assignment (Phase 7)
  /** Inspectors with their coverage, daily load and busy windows for the job's day (IST). */
  private async candidatesFor(db: DbOrTrx, job: { id: string; vehicle_id: string; scheduled_start: Date }): Promise<InspectorCandidate[]> {
    const ist = 330 * 60_000;
    const dayStart = new Date(Math.floor((job.scheduled_start.getTime() + ist) / 86_400_000) * 86_400_000 - ist);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const people = await db
      .selectFrom('identity.role_assignments as ra')
      .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
      .innerJoin('identity.users as u', 'u.id', 'ra.user_id')
      .leftJoin('identity.staff_profiles as sp', 'sp.user_id', 'u.id')
      .leftJoin('vehicle.hubs as h', 'h.id', 'sp.hub_id')
      .select(['u.id', 'u.name', 'sp.max_jobs_per_day', 'sp.active as profile_active', 'h.city_id as hub_city', 'ra.scope_type', 'ra.scope_id'])
      .where('r.code', 'in', INSPECTOR_ROLES)
      .where('ra.revoked_at', 'is', null)
      .where('u.status', '=', 'active')
      .execute();
    const byId = new Map<string, InspectorCandidate>();
    for (const p of people) {
      if (p.profile_active === false) continue;
      const c = byId.get(p.id) ?? { id: p.id, name: p.name, cityIds: [], maxJobsPerDay: p.max_jobs_per_day, jobsThatDay: 0, busy: [] };
      if (p.hub_city && !c.cityIds.includes(p.hub_city)) c.cityIds.push(p.hub_city);
      if (p.scope_type === 'city' && p.scope_id && !c.cityIds.includes(p.scope_id)) c.cityIds.push(p.scope_id);
      byId.set(p.id, c);
    }
    if (!byId.size) return [];
    const jobs = await db
      .selectFrom('inspection.inspection_jobs')
      .select(['assignee_id', 'scheduled_start', 'scheduled_end'])
      .where('assignee_id', 'in', [...byId.keys()])
      .where('id', '<>', job.id)
      .where('status', 'not in', ['cancelled'])
      .where('scheduled_start', '>=', dayStart)
      .where('scheduled_start', '<', dayEnd)
      .execute();
    for (const j of jobs) {
      const c = byId.get(j.assignee_id!)!;
      c.jobsThatDay++;
      c.busy.push({ start: j.scheduled_start, end: j.scheduled_end });
    }
    for (const id of await this.sellersOf(db, job.vehicle_id)) {
      const c = byId.get(id);
      if (c) c.isSeller = true;
    }
    return [...byId.values()];
  }

  /** Picks the least-loaded inspector who covers the city and is free, then assigns through the normal path. */
  async autoAssign(actor: Actor, jobId: string, meta: RequestMeta): Promise<AutoAssignResult> {
    const job = await this.db.selectFrom('inspection.inspection_jobs').select(['id', 'job_number', 'status', 'city_id', 'vehicle_id', 'scheduled_start', 'scheduled_end', 'version']).where('id', '=', jobId).executeTakeFirst();
    if (!job) throw Errors.notFound('Inspection job');
    this.authz.require(actor, 'inspection.job.manage', { cityId: job.city_id });
    if (job.status !== 'unassigned') throw Errors.invalidTransition(job.status, 'auto_assign');
    const { chosen, verdicts } = pickInspector(await this.candidatesFor(this.db, job), { cityId: job.city_id, start: job.scheduled_start, end: job.scheduled_end });
    if (chosen) await this.assign(actor, jobId, { version: job.version, inspector_id: chosen }, meta);
    const pick = verdicts.find((v) => v.id === chosen);
    return { job_id: job.id, job_number: job.job_number, assigned_to: pick ? { id: pick.id, name: pick.name } : null, candidates: verdicts };
  }

  /** Assigns every unassigned upcoming job in the actor's scope, earliest first (load updates as it goes). */
  async autoAssignAll(actor: Actor, meta: RequestMeta): Promise<AutoAssignResult[]> {
    const scope = this.authz.cityScope(actor, 'inspection.job.manage');
    let q = this.db
      .selectFrom('inspection.inspection_jobs')
      .select('id')
      .where('status', '=', 'unassigned')
      .where('scheduled_start', '>=', new Date(Date.now() - 86_400_000));
    if (scope !== 'all') {
      if (!scope.length) return [];
      q = q.where('city_id', 'in', scope);
    }
    const jobs = await q.orderBy('scheduled_start').limit(100).execute();
    const out: AutoAssignResult[] = [];
    for (const j of jobs) out.push(await this.autoAssign(actor, j.id, meta));
    return out;
  }

  async listInspectors(actor: Actor): Promise<InspectorView[]> {
    if (!this.authz.hasAnywhere(actor, 'inspection.job.manage')) throw Errors.forbidden();
    const rows = await this.db
      .selectFrom('identity.role_assignments as ra')
      .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
      .innerJoin('identity.users as u', 'u.id', 'ra.user_id')
      .select(['u.id', 'u.name', 'u.phone_e164'])
      .distinct()
      .where('r.code', 'in', INSPECTOR_ROLES)
      .where('ra.revoked_at', 'is', null)
      .where('u.status', '=', 'active')
      .orderBy('u.name')
      .execute();
    return rows.map((r) => ({ id: r.id, name: r.name, phone_masked: maskPhone(r.phone_e164) }));
  }

  async getView(jobId: string): Promise<InspectionJobView> {
    const row = await this.viewQuery().where('j.id', '=', jobId).executeTakeFirst();
    if (!row) throw Errors.notFound('Inspection job');
    return this.toView(row);
  }

  async evaluationForCase(actor: Actor, caseId: string) {
    const c = await this.db.selectFrom('acquisition.acquisition_cases').select('city_id').where('id', '=', caseId).executeTakeFirst();
    if (!c || !this.authz.can(actor, 'inspection.job.read', { cityId: c.city_id })) throw Errors.notFound('Case');
    return this.forCase(this.db, caseId);
  }

  /** Latest job + report for a case (shown on the case page). */
  async forCase(db: DbOrTrx, caseId: string) {
    const job = await this.viewQuery(db).where('j.case_id', '=', caseId).orderBy('j.created_at', 'desc').limit(1).executeTakeFirst();
    const report = await db
      .selectFrom('inspection.inspection_reports')
      .select(['id', 'overall_score', 'retail_eligible', 'red_flags', 'version', 'generated_at'])
      .where('case_id', '=', caseId)
      .where('superseded_by', 'is', null)
      .orderBy('version', 'desc')
      .limit(1)
      .executeTakeFirst();
    return {
      job: job ? this.toView(job) : null,
      report: report
        ? { id: report.id, overall_score: report.overall_score, retail_eligible: report.retail_eligible, red_flags: report.red_flags, version: report.version, generated_at: report.generated_at.toISOString() }
        : null,
    };
  }

  // ------------------------------------------------------------------ helpers
  private async getScoped(trx: Trx, actor: Actor, jobId: string, permission: 'inspection.job.manage' | 'inspection.job.read') {
    const job = await trx.selectFrom('inspection.inspection_jobs').selectAll().where('id', '=', jobId).forUpdate().executeTakeFirst();
    if (!job || !this.authz.can(actor, 'inspection.job.read', { cityId: job.city_id })) throw Errors.notFound('Inspection job');
    this.authz.require(actor, permission, { cityId: job.city_id });
    return job;
  }

  private async assertInspector(db: DbOrTrx, userId: string, vehicleId: string): Promise<void> {
    const ok = await db
      .selectFrom('identity.role_assignments as ra')
      .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
      .innerJoin('identity.users as u', 'u.id', 'ra.user_id')
      .select('ra.id')
      .where('ra.user_id', '=', userId)
      .where('r.code', 'in', INSPECTOR_ROLES)
      .where('ra.revoked_at', 'is', null)
      .where('u.status', '=', 'active')
      .executeTakeFirst();
    if (!ok) throw Errors.validation('Jobs can only be assigned to an active inspector');
    if ((await this.sellersOf(db, vehicleId)).has(userId)) throw Errors.validation('This inspector is the seller of this car. Choose someone else.');
  }

  /** People who have offered this vehicle to Trust Drive; none of them may inspect it. */
  private async sellersOf(db: DbOrTrx, vehicleId: string): Promise<Set<string>> {
    const rows = await db
      .selectFrom('acquisition.acquisition_cases as c')
      .innerJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .select('p.user_id')
      .where('c.vehicle_id', '=', vehicleId)
      .execute();
    return new Set(rows.flatMap((r) => (r.user_id ? [r.user_id] : [])));
  }

  private viewQuery(db: DbOrTrx = this.db) {
    return db
      .selectFrom('inspection.inspection_jobs as j')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'j.vehicle_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 'j.city_id')
      .leftJoin('acquisition.acquisition_cases as c', 'c.id', 'j.case_id')
      .leftJoin('identity.users as u', 'u.id', 'j.assignee_id')
      .select([
        'j.id',
        'j.job_number',
        'j.purpose',
        'j.status',
        'j.vehicle_id',
        'j.case_id',
        'j.address',
        'j.scheduled_start',
        'j.scheduled_end',
        'j.assignee_id',
        'j.lock_device_id',
        'j.lock_expires_at',
        'j.version',
        'j.template_code',
        'v.registration_normalized',
        'ct.name as city',
        'c.case_number',
        'u.name as assignee_name',
        sql<{ id: string; status: string } | null>`(select json_build_object('id', i.id, 'status', i.status)
          from inspection.inspections i where i.job_id = j.id order by i.received_at desc limit 1)`.as('latest_inspection'),
      ]);
  }

  private toView(r: {
    id: string;
    job_number: string;
    purpose: string;
    status: string;
    vehicle_id: string;
    case_id: string | null;
    address: string;
    scheduled_start: Date;
    scheduled_end: Date;
    assignee_id: string | null;
    lock_device_id: string | null;
    lock_expires_at: Date | null;
    version: number;
    registration_normalized: string | null;
    city: string;
    case_number: string | null;
    assignee_name: string | null;
    latest_inspection: { id: string; status: string } | null;
    template_code: string;
  }): InspectionJobView {
    return {
      id: r.id,
      job_number: r.job_number,
      purpose: r.purpose,
      status: r.status,
      vehicle_id: r.vehicle_id,
      registration: r.registration_normalized,
      case_id: r.case_id,
      case_number: r.case_number,
      city: r.city,
      address: r.address,
      scheduled_start: r.scheduled_start.toISOString(),
      scheduled_end: r.scheduled_end.toISOString(),
      assignee_id: r.assignee_id,
      assignee_name: r.assignee_name,
      lock_device_id: r.lock_device_id,
      lock_expires_at: r.lock_expires_at?.toISOString() ?? null,
      latest_inspection: r.latest_inspection,
      template_code: r.template_code,
      version: r.version,
    };
  }
}
