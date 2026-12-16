import { Inject, Injectable } from '@nestjs/common';
import type {
  ApiPage,
  OpsCaseDetail,
  OpsCaseSummary,
  SellerCaseView,
  SellRequestBody,
  SellRequestResult,
} from '@trust-drive/contracts';
import {
  ACQUISITION_CASE_OPEN_STATES,
  acquisitionCaseMachine,
  inspectionJobMachine,
  allowedEvents,
  maskPhone,
  STAFF_ROLES,
  type AcquisitionCaseEvent,
  type AcquisitionCaseStatus,
} from '@trust-drive/domain';
import { sql } from 'kysely';
import { z } from 'zod';
import type { caseListQuery } from '@trust-drive/contracts';
import { CatalogService } from '../catalog/catalog.module';
import { DB, isUniqueViolation, type Db, type Trx } from '../db/database';
import { decodeCursor, toPage } from '../common/pagination';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { MediaService } from '../media/media.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { VehicleService } from '../vehicle/vehicle.module';

const OPEN_CASE_INDEX = 'acquisition_cases_open_vehicle_uq';

/** Seller intake + ops case handling (Phase 1). docs/architecture/03-lifecycle-and-routing.md §3.1–3.2 */
@Injectable()
export class CasesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly vehicles: VehicleService,
    private readonly catalog: CatalogService,
    private readonly media: MediaService,
    private readonly tasks: OpsTaskService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly transitions: TransitionService,
    private readonly authz: AuthzService,
  ) {}

  // ------------------------------------------------------------------ seller side
  async submit(actor: Actor, body: SellRequestBody, meta: RequestMeta): Promise<{ status: 201 | 202; result: SellRequestResult }> {
    if (!actor.partyId) throw Errors.forbidden('Account setup incomplete');
    await this.media.assertUsable(this.db, actor, body.media_ids, 'case_submission');

    // A concurrent submission for the same vehicle can win the race to create the open case;
    // in that case the unique index fires and the retry links this submission to it.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.db.transaction().execute((trx) => this.intake(trx, actor, body, meta));
      } catch (err) {
        if (isUniqueViolation(err, OPEN_CASE_INDEX) && attempt < 2) continue;
        throw err;
      }
    }
    throw new AppError('INTERNAL', 500, 'Could not record the submission, please retry');
  }

  /**
   * Records a seller submission inside the caller's transaction: links it to the open case for the car, or opens a
   * new case. Shared by the quick sell request and TrustDrive verified listings. Media must already be validated.
   */
  async intake(trx: Trx, actor: Actor, body: SellRequestBody, meta: RequestMeta): Promise<{ status: 201 | 202; result: SellRequestResult }> {
    const city = await this.catalog.cityBySlug(trx, body.city_slug);
    const vehicle = await this.vehicles.resolveByRegistration(trx, body.registration);
    const car = body.car ? await this.catalog.resolveCar(trx, body.car, body.km_driven) : null;
    const payload = JSON.stringify({
      registration: vehicle.registration,
      km_driven: body.km_driven,
      city_slug: city.slug,
      expected_price_paise: body.expected_price_paise ?? null,
      notes: body.notes ?? null,
      ...(car ? { car: car.submitted } : {}),
    });

    const open = await trx
      .selectFrom('acquisition.acquisition_cases')
      .select(['id', 'case_number', 'seller_party_id', 'flags', 'city_id'])
      .where('vehicle_id', '=', vehicle.id)
      .where('status', 'in', ACQUISITION_CASE_OPEN_STATES as AcquisitionCaseStatus[])
      .forUpdate()
      .executeTakeFirst();

    if (open) {
      const submission = await trx
        .insertInto('acquisition.case_submissions')
        .values({ case_id: open.id, submitted_by_user_id: actor.userId, submitter_party_id: actor.partyId!, payload, media_ids: body.media_ids })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.media.attach(trx, body.media_ids, open.id);
      const conflict = open.seller_party_id !== actor.partyId;
      if (conflict && !open.flags.includes('ownership_conflict')) {
        await trx
          .updateTable('acquisition.acquisition_cases')
          .set({ flags: sql`array_append(flags, 'ownership_conflict')`, updated_at: sql`now()`, version: sql`version + 1` })
          .where('id', '=', open.id)
          .execute();
        await this.tasks.create(trx, {
          type: 'resolve_ownership_conflict',
          entityType: 'acquisition_case',
          entityId: open.id,
          title: `${open.case_number}: same car submitted by a different person`,
          cityId: open.city_id,
          dueInMinutes: 240,
          priority: 2,
        });
      }
      await this.outbox.add(trx, {
        aggregateType: 'acquisition_case',
        aggregateId: open.id,
        eventType: 'case.submission_linked',
        payload: { case_id: open.id, submission_id: submission.id, ownership_conflict: conflict },
      });
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'case.submission_linked',
        entityType: 'acquisition_case',
        entityId: open.id,
        after: { submission_id: submission.id, ownership_conflict: conflict },
        meta,
      });
      return {
        status: 202 as const,
        result: { case_id: open.id, case_number: open.case_number, outcome: 'linked_to_existing' as const, submission_id: submission.id },
      };
    }

    const numberRow = await sql<{ n: string }>`select platform.next_number('CASE') as n`.execute(trx);
    const caseNumber = numberRow.rows[0]!.n;
    const created = await trx
      .insertInto('acquisition.acquisition_cases')
      .values({
        case_number: caseNumber,
        vehicle_id: vehicle.id,
        seller_party_id: actor.partyId!,
        city_id: city.id,
        expected_price_paise: body.expected_price_paise ?? null,
        km_at_submission: body.km_driven,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.transitions.recordInitial(trx, acquisitionCaseMachine.name, created.id, 'new', actor.userId);
    const submission = await trx
      .insertInto('acquisition.case_submissions')
      .values({ case_id: created.id, submitted_by_user_id: actor.userId, submitter_party_id: actor.partyId!, payload, media_ids: body.media_ids })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.media.attach(trx, body.media_ids, created.id);
    await this.vehicles.recordOdometer(trx, vehicle.id, body.km_driven, 'seller', submission.id);
    if (car) {
      // The seller's choices fill gaps in the vehicle record; they never overwrite the RTO record or earlier data.
      // Model and variant are only taken when they fit the brand and model already on record.
      await trx
        .updateTable('vehicle.vehicles')
        .set({
          make_id: sql`coalesce(make_id, ${car.makeId}::uuid)`,
          model_id: sql`case when make_id is null or make_id = ${car.makeId}::uuid then coalesce(model_id, ${car.modelId}::uuid) else model_id end`,
          variant_id: sql`case when (make_id is null and model_id is null) or model_id = ${car.modelId}::uuid then coalesce(variant_id, ${car.variantId}::uuid) else variant_id end`,
          mfg_year: sql`coalesce(mfg_year, ${car.submitted.mfg_year}::int)`,
          fuel: sql`coalesce(fuel, ${car.submitted.fuel})`,
          transmission: sql`coalesce(transmission, ${car.submitted.transmission})`,
          updated_at: sql`now()`,
        })
        .where('id', '=', vehicle.id)
        .execute();
    }
    await this.tasks.create(trx, {
      type: 'call_seller',
      entityType: 'acquisition_case',
      entityId: created.id,
      title: `${caseNumber}: call seller (${vehicle.registration})`,
      cityId: city.id,
      dueInMinutes: 30,
      priority: 1,
    });
    await this.outbox.add(trx, {
      aggregateType: 'acquisition_case',
      aggregateId: created.id,
      eventType: 'case.created',
      payload: { case_id: created.id, case_number: caseNumber, seller_user_id: actor.userId, city_id: city.id },
    });
    await this.audit.record(trx, {
      actorUserId: actor.userId,
      action: 'case.created',
      entityType: 'acquisition_case',
      entityId: created.id,
      after: { case_number: caseNumber, vehicle_id: vehicle.id, city: city.slug },
      meta,
    });
    return {
      status: 201 as const,
      result: { case_id: created.id, case_number: caseNumber, outcome: 'created' as const, submission_id: submission.id },
    };
  }

  async listForSeller(actor: Actor): Promise<SellerCaseView[]> {
    if (!actor.partyId) return [];
    const rows = await this.db
      .selectFrom('acquisition.acquisition_cases as c')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'c.vehicle_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 'c.city_id')
      .select(['c.id', 'c.case_number', 'c.status', 'v.registration_normalized', 'ct.name as city', 'c.created_at'])
      .where('c.seller_party_id', '=', actor.partyId)
      .orderBy('c.created_at', 'desc')
      .limit(50)
      .execute();
    return rows.map((r) => ({
      id: r.id,
      case_number: r.case_number,
      status: r.status,
      registration: r.registration_normalized ?? '',
      city: r.city,
      created_at: r.created_at.toISOString(),
    }));
  }

  async getForSeller(actor: Actor, caseId: string): Promise<SellerCaseView> {
    const all = await this.listForSeller(actor);
    const found = all.find((c) => c.id === caseId);
    if (!found) throw Errors.notFound('Sell request');
    return found;
  }

  // ------------------------------------------------------------------ ops side
  async list(actor: Actor, q: z.infer<typeof caseListQuery>): Promise<ApiPage<OpsCaseSummary>> {
    const scope = this.authz.cityScope(actor, 'acquisition.case.read');
    if (scope !== 'all' && scope.length === 0) throw Errors.forbidden();
    let query = this.baseQuery();
    if (scope !== 'all') query = query.where('c.city_id', 'in', scope);
    if (q.status) query = query.where('c.status', '=', q.status);
    if (q.city) query = query.where('ct.slug', '=', q.city);
    if (q.assignee === 'me') query = query.where('c.assigned_to', '=', actor.userId);
    else if (q.assignee === 'unassigned') query = query.where('c.assigned_to', 'is', null);
    else if (q.assignee) query = query.where('c.assigned_to', '=', q.assignee);
    const cursor = decodeCursor(q.cursor);
    if (cursor) query = query.where(sql<boolean>`(c.created_at, c.id) < (${new Date(cursor.t)}, ${cursor.id})`);
    const rows = await query.orderBy('c.created_at', 'desc').orderBy('c.id', 'desc').limit(q.limit + 1).execute();
    return toPage(rows, q.limit, (r) => this.toSummary(r));
  }

  async detail(actor: Actor, caseId: string): Promise<OpsCaseDetail> {
    const row = await this.baseQuery()
      .select(['v.vin_normalized', 'v.identity_status', 'c.expected_price_paise', 'c.km_at_submission', 'c.vehicle_id'])
      .where('c.id', '=', caseId)
      .executeTakeFirst();
    if (!row || !this.authz.can(actor, 'acquisition.case.read', { cityId: row.city_id })) throw Errors.notFound('Case');
    const canManage = this.authz.can(actor, 'acquisition.case.manage', { cityId: row.city_id });
    const submissions = await this.db
      .selectFrom('acquisition.case_submissions as s')
      .innerJoin('identity.users as u', 'u.id', 's.submitted_by_user_id')
      .select(['s.id', 'u.phone_e164', 's.payload', 's.media_ids', 's.submitted_at'])
      .where('s.case_id', '=', caseId)
      .orderBy('s.submitted_at')
      .execute();
    const history = await this.db
      .selectFrom('platform.status_transitions')
      .select(['from_status', 'to_status', 'event', 'actor_user_id', 'reason', 'occurred_at'])
      .where('entity_type', '=', acquisitionCaseMachine.name)
      .where('entity_id', '=', caseId)
      .orderBy('occurred_at')
      .execute();
    return {
      ...this.toSummary(row),
      vehicle: { id: row.vehicle_id, registration: row.registration_normalized, vin: row.vin_normalized, identity_status: row.identity_status },
      expected_price_paise: row.expected_price_paise,
      km_at_submission: row.km_at_submission,
      seller_phone: canManage ? row.seller_phone : null,
      allowed_events: canManage ? allowedEvents(acquisitionCaseMachine, row.status as AcquisitionCaseStatus) : [],
      submission_list: submissions.map((s) => ({
        id: s.id,
        submitted_by_phone_masked: maskPhone(s.phone_e164),
        payload: s.payload as Record<string, unknown>,
        media_ids: s.media_ids,
        submitted_at: s.submitted_at.toISOString(),
      })),
      history: history.map((h) => ({ ...h, occurred_at: h.occurred_at.toISOString() })),
    };
  }

  /** Ops status commands. Only events that ops may trigger by hand are accepted here. */
  async command(
    actor: Actor,
    caseId: string,
    event: Extract<AcquisitionCaseEvent, 'qualify' | 'reject' | 'close_lost' | 'mark_duplicate'>,
    input: { version: number; reason?: string },
    meta: RequestMeta,
  ): Promise<{ status: string; version: number }> {
    return this.db.transaction().execute(async (trx) => {
      const c = await trx.selectFrom('acquisition.acquisition_cases').select(['city_id']).where('id', '=', caseId).executeTakeFirst();
      if (!c || !this.authz.can(actor, 'acquisition.case.read', { cityId: c.city_id })) throw Errors.notFound('Case');
      this.authz.require(actor, 'acquisition.case.manage', { cityId: c.city_id });
      const terminal = event !== 'qualify';
      if (terminal) {
        // A car in the verified-listing flow is rejected there, so the listing, its inspection and the lead stay in step.
        const verified = await trx
          .selectFrom('acquisition.listing_submissions as s')
          .innerJoin('vehicle.vehicles as v', 'v.id', 's.vehicle_id')
          .select(['v.td_number'])
          .where('s.case_id', '=', caseId)
          .where('s.status', 'not in', ['rejected', 'sold'])
          .executeTakeFirst();
        if (verified) {
          throw new AppError('INVALID_TRANSITION', 409, `This car is a TrustDrive verified listing (${verified.td_number}). Reject it from Verified listings instead.`);
        }
      }
      const result = await this.transitions.apply(trx, {
        machine: acquisitionCaseMachine,
        table: ['acquisition', 'acquisition_cases'],
        id: caseId,
        event,
        actorUserId: actor.userId,
        expectedVersion: input.version,
        reason: input.reason ?? null,
        set: {
          updated_at: new Date(),
          ...(terminal ? { closed_at: new Date(), closed_reason: input.reason ?? null } : {}),
        },
      });
      await this.tasks.closeOpen(trx, caseId, terminal ? ['call_seller', 'resolve_ownership_conflict'] : ['call_seller'], actor.userId);
      if (terminal) await this.cancelOpenInspections(trx, actor, caseId, `Lead closed: ${input.reason ?? event.replace('_', ' ')}`, meta);
      await this.outbox.add(trx, {
        aggregateType: 'acquisition_case',
        aggregateId: caseId,
        eventType: 'case.status_changed',
        payload: { case_id: caseId, from: result.from, to: result.to, event },
      });
      await this.audit.record(trx, { actorUserId: actor.userId, action: `case.${event}`, entityType: 'acquisition_case', entityId: caseId, after: result, meta });
      return { status: result.to, version: result.version };
    });
  }

  /**
   * A closed lead needs no inspection: its open jobs (booked, under way, or waiting for QC) are cancelled with the
   * reason, so the inspector's list and the QC queue drop them. Approved and already-cancelled jobs are history.
   */
  private async cancelOpenInspections(trx: Trx, actor: Actor, caseId: string, reason: string, meta: RequestMeta) {
    const open = await trx
      .selectFrom('inspection.inspection_jobs')
      .select(['id'])
      .where('case_id', '=', caseId)
      .where('status', 'in', ['unassigned', 'assigned', 'in_progress', 'submitted'])
      .forUpdate()
      .execute();
    for (const j of open) {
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
  }

  async assign(actor: Actor, caseId: string, input: { version: number; user_id: string }, meta: RequestMeta) {
    return this.db.transaction().execute(async (trx) => {
      const c = await trx
        .selectFrom('acquisition.acquisition_cases')
        .select(['city_id', 'version', 'assigned_to'])
        .where('id', '=', caseId)
        .forUpdate()
        .executeTakeFirst();
      if (!c || !this.authz.can(actor, 'acquisition.case.read', { cityId: c.city_id })) throw Errors.notFound('Case');
      this.authz.require(actor, 'acquisition.case.manage', { cityId: c.city_id });
      if (c.version !== input.version) throw Errors.versionConflict(c.version);
      const assigneeRoles = await trx
        .selectFrom('identity.role_assignments as ra')
        .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
        .select('r.code')
        .where('ra.user_id', '=', input.user_id)
        .where('ra.revoked_at', 'is', null)
        .execute();
      if (!assigneeRoles.some((r) => (STAFF_ROLES as readonly string[]).includes(r.code))) throw Errors.validation('Cases can only be assigned to staff');
      const updated = await trx
        .updateTable('acquisition.acquisition_cases')
        .set({ assigned_to: input.user_id, updated_at: sql`now()`, version: sql`version + 1` })
        .where('id', '=', caseId)
        .returning('version')
        .executeTakeFirstOrThrow();
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'case.assigned',
        entityType: 'acquisition_case',
        entityId: caseId,
        before: { assigned_to: c.assigned_to },
        after: { assigned_to: input.user_id },
        meta,
      });
      return { assigned_to: input.user_id, version: updated.version };
    });
  }

  // ------------------------------------------------------------------ hooks used by the inspection module
  /**
   * qualifying → evaluation_scheduled (first job), or a no-op re-check when rescheduling an already
   * scheduled case. Returns the data the job needs. Runs inside the caller's transaction.
   */
  /**
   * Moves the case to `evaluation_scheduled` for a new inspection job. `expectedVersion: null` skips the version
   * check (the caller already holds a lock on the workflow driving this case, e.g. a verified-listing submission);
   * `qualifyIfNew` qualifies a case the seller has only just submitted in the same step.
   */
  async prepareEvaluation(trx: Trx, actor: Actor, caseId: string, expectedVersion: number | null, opts: { qualifyIfNew?: boolean; reinspection?: boolean } = {}) {
    const c = await trx
      .selectFrom('acquisition.acquisition_cases')
      .select(['id', 'vehicle_id', 'city_id', 'status', 'version', 'case_number'])
      .where('id', '=', caseId)
      .forUpdate()
      .executeTakeFirst();
    if (!c || !this.authz.can(actor, 'acquisition.case.read', { cityId: c.city_id })) throw Errors.notFound('Case');
    this.authz.require(actor, 'acquisition.case.manage', { cityId: c.city_id });
    if (expectedVersion !== null && c.version !== expectedVersion) throw Errors.versionConflict(c.version);
    let version = c.version;
    let status = c.status;
    if (status === 'new' && opts.qualifyIfNew) {
      const q = await this.transitions.apply(trx, {
        machine: acquisitionCaseMachine,
        table: ['acquisition', 'acquisition_cases'],
        id: caseId,
        event: 'qualify',
        actorUserId: actor.userId,
        set: { updated_at: new Date() },
      });
      await this.tasks.closeOpen(trx, caseId, ['call_seller'], actor.userId);
      version = q.version;
      status = q.to;
    }
    if (status === 'qualifying') {
      const r = await this.transitions.apply(trx, {
        machine: acquisitionCaseMachine,
        table: ['acquisition', 'acquisition_cases'],
        id: caseId,
        event: 'schedule_evaluation',
        actorUserId: actor.userId,
        set: { updated_at: new Date() },
      });
      version = r.version;
    } else if (opts.reinspection && (status === 'evaluated' || status === 'awaiting_decision')) {
      // Another look at a car already evaluated (verified listings): the lead keeps its status.
    } else if (status !== 'evaluation_scheduled') {
      throw Errors.invalidTransition(status, 'schedule_evaluation');
    }
    return { vehicleId: c.vehicle_id, cityId: c.city_id, caseNumber: c.case_number, caseVersion: version };
  }

  /** evaluation_scheduled → evaluated when QC approves the evaluation report (system event). */
  async markEvaluated(trx: Trx, caseId: string, actorUserId: string, reportId: string): Promise<boolean> {
    const c = await trx.selectFrom('acquisition.acquisition_cases').select('status').where('id', '=', caseId).forUpdate().executeTakeFirst();
    if (c?.status !== 'evaluation_scheduled') return false;
    await this.transitions.apply(trx, {
      machine: acquisitionCaseMachine,
      table: ['acquisition', 'acquisition_cases'],
      id: caseId,
      event: 'evaluation_approved',
      actorUserId,
      metadata: { report_id: reportId },
      set: { updated_at: new Date() },
    });
    await this.outbox.add(trx, {
      aggregateType: 'acquisition_case',
      aggregateId: caseId,
      eventType: 'case.evaluated',
      payload: { case_id: caseId, report_id: reportId },
    });
    return true;
  }

  private baseQuery() {
    return this.db
      .selectFrom('acquisition.acquisition_cases as c')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'c.vehicle_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 'c.city_id')
      .innerJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .innerJoin('identity.users as u', 'u.id', 'p.user_id')
      .select([
        'c.id',
        'c.case_number',
        'c.status',
        'c.city_id',
        'c.assigned_to',
        'c.flags',
        'c.created_at',
        'c.version',
        'v.registration_normalized',
        'ct.name as city',
        'u.phone_e164 as seller_phone',
        'u.name as seller_name',
        sql<number>`(select count(*)::int from acquisition.case_submissions s where s.case_id = c.id)`.as('submissions'),
      ]);
  }

  private toSummary(r: {
    id: string;
    case_number: string;
    status: string;
    registration_normalized: string | null;
    city: string;
    seller_phone: string;
    seller_name: string | null;
    assigned_to: string | null;
    flags: string[];
    submissions: number;
    created_at: Date;
    version: number;
  }): OpsCaseSummary {
    return {
      id: r.id,
      case_number: r.case_number,
      status: r.status,
      registration: r.registration_normalized ?? '',
      city: r.city,
      seller_phone_masked: maskPhone(r.seller_phone),
      seller_name: r.seller_name,
      assigned_to: r.assigned_to,
      flags: r.flags,
      submissions: r.submissions,
      created_at: r.created_at.toISOString(),
      version: r.version,
    };
  }
}
