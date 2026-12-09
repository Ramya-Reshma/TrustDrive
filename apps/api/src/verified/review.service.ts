import { Inject, Injectable } from '@nestjs/common';
import type {
  AdminStatusEntry,
  AdminSubmissionCounts,
  AdminSubmissionSummary,
  AdminSubmissionView,
  InspectorOption,
  PriceHistoryEntry,
} from '@trust-drive/contracts';
import {
  acquisitionCaseMachine,
  allowedEvents,
  findTransition,
  inspectionJobMachine,
  LISTING_SUBMISSION_LABEL,
  LISTING_SUBMISSION_STATES,
  listingSubmissionMachine,
  VERIFIED_TEMPLATE_CODE,
  maskPhone,
  normalizeRegistration,
  type ListingSubmissionEvent,
  type ListingSubmissionStatus,
  type Permission,
} from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { JobsService } from '../inspection/jobs.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { submissionListing, submissionReport } from './report-view';
import { ReportPdfService } from '../listing/report-pdf.service';
import { SubmissionsService } from './submissions.service';

const TABLE: [string, string] = ['acquisition', 'listing_submissions'];
const label = (s: string) => LISTING_SUBMISSION_LABEL[s as ListingSubmissionStatus] ?? s;
/** Admin-triggered events the review page offers as buttons. System events (inspection progress, publishing) are not. */
const ADMIN_EVENTS: ListingSubmissionEvent[] = ['start_review', 'request_correction', 'assign_inspector', 'request_reinspection', 'approve', 'reject', 'unpublish', 'publish'];
const PRICE_LOCKED: ListingSubmissionStatus[] = ['rejected', 'sold'];

/**
 * Back-office side of TrustDrive verified listings (ADR 0016): the admin dashboard, the review page, the agreed
 * price and inspector assignment. Every endpoint is behind `verified_listing.manage`; the final price also needs
 * `verified_listing.price`. Admins see both the registration number and the TrustDrive id.
 */
@Injectable()
export class ReviewService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly submissions: SubmissionsService,
    private readonly jobs: JobsService,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly pdfs: ReportPdfService,
  ) {}

  async counts(): Promise<AdminSubmissionCounts> {
    const rows = await this.db.selectFrom('acquisition.listing_submissions').select(['status', sql<number>`count(*)::int`.as('n')]).groupBy('status').execute();
    const by_status = Object.fromEntries(LISTING_SUBMISSION_STATES.map((s) => [s, 0])) as Record<string, number>;
    for (const r of rows) by_status[r.status] = r.n;
    return { total: rows.reduce((a, r) => a + r.n, 0), by_status };
  }

  async list(q: { status?: string; q?: string }): Promise<AdminSubmissionSummary[]> {
    if (q.status && !(LISTING_SUBMISSION_STATES as readonly string[]).includes(q.status)) throw Errors.validation('Unknown status');
    let query = this.db
      .selectFrom('acquisition.listing_submissions as s')
      .innerJoin('vehicle.vehicles as v', 'v.id', 's.vehicle_id')
      .innerJoin('vehicle.makes as mk', 'mk.id', 's.make_id')
      .innerJoin('vehicle.models as md', 'md.id', 's.model_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 's.city_id')
      .leftJoin('inspection.inspection_jobs as j', 'j.id', 's.inspection_job_id')
      .leftJoin('identity.users as iu', 'iu.id', 'j.assignee_id')
      .select([
        's.id',
        'v.td_number',
        'v.registration_normalized',
        'mk.name as make',
        'md.name as model',
        's.mfg_year',
        's.seller_name',
        's.seller_phone_e164',
        'ct.name as city',
        's.expected_price_paise',
        's.final_price_paise',
        's.status',
        'iu.name as inspector_name',
        's.submitted_at',
      ])
      .select((eb) =>
        eb
          .selectFrom('acquisition.submission_photos as p')
          .select('p.media_id')
          .whereRef('p.submission_id', '=', 's.id')
          .where('p.slot', '=', 'front')
          .where('p.replaced_at', 'is', null)
          .limit(1)
          .as('cover_media_id'),
      );
    if (q.status) query = query.where('s.status', '=', q.status as ListingSubmissionStatus);
    if (q.q) {
      const term = q.q.trim();
      const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const reg = normalizeRegistration(term);
      const digits = term.replace(/\D/g, '');
      query = query.where((eb) =>
        eb.or([
          eb('v.td_number', 'ilike', like),
          ...(reg.length >= 2 ? [eb('v.registration_normalized', 'like', `%${reg}%`)] : []),
          eb('s.seller_name', 'ilike', like),
          ...(digits.length >= 4 ? [eb('s.seller_phone_e164', 'like', `%${digits}%`)] : []),
          eb(sql<string>`mk.name || ' ' || md.name`, 'ilike', like),
        ]),
      );
    }
    const rows = await query.orderBy('s.submitted_at', 'desc').limit(200).execute();
    return rows.map((r) => ({
      id: r.id,
      td_number: r.td_number,
      registration: r.registration_normalized ?? '',
      title: `${r.mfg_year} ${r.make} ${r.model}`,
      seller_name: r.seller_name,
      seller_phone: r.seller_phone_e164,
      city: r.city,
      expected_price_paise: Number(r.expected_price_paise),
      final_price_paise: r.final_price_paise === null ? null : Number(r.final_price_paise),
      status: r.status,
      status_label: label(r.status),
      inspector_name: r.inspector_name ?? null,
      submitted_at: r.submitted_at.toISOString(),
      cover_media_id: r.cover_media_id ?? null,
    }));
  }

  async view(actor: Actor, id: string): Promise<AdminSubmissionView> {
    const r = await this.db
      .selectFrom('acquisition.listing_submissions as s')
      .innerJoin('vehicle.vehicles as v', 'v.id', 's.vehicle_id')
      .innerJoin('acquisition.acquisition_cases as c', 'c.id', 's.case_id')
      .innerJoin('vehicle.makes as mk', 'mk.id', 's.make_id')
      .innerJoin('vehicle.models as md', 'md.id', 's.model_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 's.city_id')
      .selectAll('s')
      .select(['v.td_number', 'v.registration_normalized', 'c.case_number', 'mk.name as make', 'md.name as model', 'ct.name as city'])
      .where('s.id', '=', id)
      .executeTakeFirst();
    if (!r) throw Errors.notFound('Submission');

    const [photos, prices, history, job, report, listing, approver, pdf] = await Promise.all([
      this.submissions.currentPhotos(this.db, id),
      this.db
        .selectFrom('acquisition.submission_price_history as h')
        .innerJoin('identity.users as u', 'u.id', 'h.changed_by')
        .select(['h.field', 'h.previous_paise', 'h.new_paise', 'u.name', 'u.phone_e164', 'h.changed_at', 'h.remark'])
        .where('h.submission_id', '=', id)
        .orderBy('h.changed_at')
        .execute(),
      this.db
        .selectFrom('platform.status_transitions as t')
        .leftJoin('identity.users as u', 'u.id', 't.actor_user_id')
        .select(['t.from_status', 't.to_status', 't.event', 't.reason', 't.occurred_at', 'u.name', 'u.phone_e164'])
        .where('t.entity_type', '=', listingSubmissionMachine.name)
        .where('t.entity_id', '=', id)
        .orderBy('t.occurred_at')
        .execute(),
      r.inspection_job_id
        ? this.db
            .selectFrom('inspection.inspection_jobs as j')
            .leftJoin('identity.users as u', 'u.id', 'j.assignee_id')
            .select(['j.id', 'j.job_number', 'j.status', 'j.scheduled_start', 'j.address', 'j.instructions', 'j.assignee_id', 'u.name'])
            .where('j.id', '=', r.inspection_job_id)
            .executeTakeFirst()
        : Promise.resolve(undefined),
      submissionReport(this.db, r.inspection_job_id, r.registration_normalized ?? ''),
      submissionListing(this.db, r.listing_id),
      r.approved_by ? this.db.selectFrom('identity.users').select(['name', 'phone_e164']).where('id', '=', r.approved_by).executeTakeFirst() : Promise.resolve(undefined),
      r.listing_id ? this.pdfs.latest(r.listing_id) : Promise.resolve(undefined),
    ]);
    const who = (name: string | null, phone: string | null) => name ?? (phone ? maskPhone(phone) : null);

    return {
      id: r.id,
      td_number: r.td_number,
      registration: r.registration_normalized ?? '',
      vehicle_id: r.vehicle_id,
      case_id: r.case_id,
      case_number: r.case_number,
      seller_name: r.seller_name,
      seller_phone: r.seller_phone_e164,
      make: r.make,
      model: r.model,
      mfg_year: r.mfg_year,
      km_driven: r.km_driven,
      owner_number: r.owner_number,
      fuel: r.fuel,
      city: r.city,
      expected_price_paise: Number(r.expected_price_paise),
      final_price_paise: r.final_price_paise === null ? null : Number(r.final_price_paise),
      status: r.status,
      status_label: label(r.status),
      correction_note: r.correction_note,
      rejection_reason: r.rejection_reason,
      submitted_at: r.submitted_at.toISOString(),
      version: r.version,
      photos,
      price_history: prices.map(
        (p): PriceHistoryEntry => ({
          field: p.field,
          previous_paise: p.previous_paise === null ? null : Number(p.previous_paise),
          new_paise: Number(p.new_paise),
          by: who(p.name, p.phone_e164) ?? 'Unknown',
          at: p.changed_at.toISOString(),
          remark: p.remark,
        }),
      ),
      history: history.map(
        (h): AdminStatusEntry => ({
          from_status: h.from_status,
          to_status: h.to_status,
          to_label: label(h.to_status),
          event: h.event,
          by: who(h.name ?? null, h.phone_e164 ?? null),
          at: h.occurred_at.toISOString(),
          remark: h.reason,
        }),
      ),
      inspection: job
        ? {
            job_id: job.id,
            job_number: job.job_number,
            status: job.status,
            scheduled_start: job.scheduled_start.toISOString(),
            address: job.address,
            instructions: job.instructions,
            inspector_id: job.assignee_id,
            inspector_name: job.name ?? null,
          }
        : null,
      report,
      approval: r.approved_at
        ? {
            approved_at: r.approved_at.toISOString(),
            approved_by: approver ? who(approver.name, approver.phone_e164) : null,
            public_remarks: r.public_remarks,
            highlights: r.highlights,
            photo_media_ids: r.public_photo_media_ids,
          }
        : null,
      listing,
      report_pdf:
        pdf && listing
          ? { reference: pdf.reference, version: pdf.version, reason: pdf.reason, generated_at: pdf.generated_at.toISOString(), bytes: pdf.bytes, url: `/v1/cars/${listing.slug}/report.pdf` }
          : null,
      actions: this.actions(actor, r.status as ListingSubmissionStatus),
    };
  }

  private actions(actor: Actor, status: ListingSubmissionStatus): string[] {
    const out: string[] = allowedEvents(listingSubmissionMachine, status).filter((e) => ADMIN_EVENTS.includes(e) && this.authz.can(actor, 'verified_listing.manage'));
    if (!PRICE_LOCKED.includes(status) && this.authz.can(actor, 'verified_listing.price')) out.push('set_final_price');
    return out;
  }

  /** Makes the buyers' PDF again now (normally automatic; for when a generation failed). */
  async regeneratePdf(actor: Actor, id: string, meta: RequestMeta) {
    const s = await this.db.selectFrom('acquisition.listing_submissions').select(['status', 'listing_id']).where('id', '=', id).executeTakeFirst();
    if (!s) throw Errors.notFound('Submission');
    if (s.status !== 'published' || !s.listing_id) throw Errors.invalidTransition(s.status, 'regenerate_pdf');
    const row = await this.pdfs.generate(s.listing_id, 'manual', actor.userId);
    await this.audit.record(this.db, { actorUserId: actor.userId, action: 'listing_submission.pdf_regenerated', entityType: 'listing_submission', entityId: id, after: { version: row?.version ?? null }, meta });
    return this.view(actor, id);
  }

  // ---------------------------------------------------------------- commands
  async startReview(actor: Actor, id: string, body: { version: number; note?: string }, meta: RequestMeta) {
    await this.db.transaction().execute(async (trx) => {
      await this.move(trx, actor, id, 'start_review', body.version, body.note ?? null, { updated_at: new Date() });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing_submission.review_started', entityType: 'listing_submission', entityId: id, meta });
    });
    return this.view(actor, id);
  }

  async requestCorrection(actor: Actor, id: string, body: { version: number; note: string }, meta: RequestMeta) {
    await this.db.transaction().execute(async (trx) => {
      await this.move(trx, actor, id, 'request_correction', body.version, body.note, { correction_note: body.note, updated_at: new Date() });
      await this.outbox.add(trx, { aggregateType: 'listing_submission', aggregateId: id, eventType: 'listing_submission.correction_requested', payload: { submission_id: id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing_submission.correction_requested', entityType: 'listing_submission', entityId: id, after: { note: body.note }, meta });
    });
    return this.view(actor, id);
  }

  /** Final for this submission. The seller lead is closed and any booked inspection cancelled, where they still can be. */
  async reject(actor: Actor, id: string, body: { version: number; reason: string }, meta: RequestMeta) {
    await this.db.transaction().execute(async (trx) => {
      const s = await this.move(trx, actor, id, 'reject', body.version, body.reason, { rejection_reason: body.reason, updated_at: new Date() });
      if (s.inspection_job_id) {
        const job = await trx.selectFrom('inspection.inspection_jobs').select(['status']).where('id', '=', s.inspection_job_id).executeTakeFirst();
        if (job && findTransition(inspectionJobMachine, job.status as never, 'cancel')) {
          await this.transitions.apply(trx, {
            machine: inspectionJobMachine,
            table: ['inspection', 'inspection_jobs'],
            id: s.inspection_job_id,
            event: 'cancel',
            actorUserId: actor.userId,
            reason: 'Verified listing rejected',
            set: { cancel_reason: 'Verified listing rejected', lock_device_id: null, lock_expires_at: null, updated_at: new Date() },
          });
        }
      }
      const kase = await trx.selectFrom('acquisition.acquisition_cases').select(['status']).where('id', '=', s.case_id).executeTakeFirst();
      if (kase && findTransition(acquisitionCaseMachine, kase.status as never, 'close_lost')) {
        await this.transitions.apply(trx, {
          machine: acquisitionCaseMachine,
          table: ['acquisition', 'acquisition_cases'],
          id: s.case_id,
          event: 'close_lost',
          actorUserId: actor.userId,
          reason: `Verified listing rejected: ${body.reason}`,
          set: { closed_at: new Date(), closed_reason: `Verified listing rejected: ${body.reason}`, updated_at: new Date() },
        });
      }
      await this.outbox.add(trx, { aggregateType: 'listing_submission', aggregateId: id, eventType: 'listing_submission.rejected', payload: { submission_id: id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing_submission.rejected', entityType: 'listing_submission', entityId: id, after: { reason: body.reason }, meta });
    });
    return this.view(actor, id);
  }

  /** The amount agreed with the seller. Every change is kept: previous, new, who, when, why. */
  async setFinalPrice(actor: Actor, id: string, body: { version: number; final_price_paise: number; remark: string }, meta: RequestMeta) {
    this.authz.require(actor, 'verified_listing.price');
    await this.db.transaction().execute(async (trx) => {
      const s = await trx.selectFrom('acquisition.listing_submissions').select(['status', 'version', 'final_price_paise', 'listing_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!s) throw Errors.notFound('Submission');
      if (s.version !== body.version) throw Errors.versionConflict(s.version);
      if (PRICE_LOCKED.includes(s.status)) throw Errors.invalidTransition(s.status, 'set_final_price');
      const previous = s.final_price_paise === null ? null : Number(s.final_price_paise);
      if (previous === body.final_price_paise) throw Errors.validation('That is already the agreed amount');
      await trx
        .updateTable('acquisition.listing_submissions')
        .set({ final_price_paise: body.final_price_paise, updated_at: sql`now()`, version: sql`version + 1` })
        .where('id', '=', id)
        .execute();
      await trx
        .insertInto('acquisition.submission_price_history')
        .values({ submission_id: id, field: 'final', previous_paise: previous, new_paise: body.final_price_paise, changed_by: actor.userId, remark: body.remark })
        .execute();
      // A live listing follows the agreed amount at once (buyers with price alerts hear about it as usual).
      if (s.status === 'published' && s.listing_id) {
        await trx.insertInto('listing.listing_prices').values({ listing_id: s.listing_id, price_paise: body.final_price_paise, set_by: actor.userId, reason: body.remark }).execute();
        await trx.updateTable('listing.listings').set({ version: sql`version + 1` }).where('id', '=', s.listing_id).execute();
        await this.outbox.add(trx, {
          aggregateType: 'listing',
          aggregateId: s.listing_id,
          eventType: 'listing.price_changed',
          payload: { listing_id: s.listing_id, old_price_paise: previous, new_price_paise: body.final_price_paise },
        });
      }
      await this.outbox.add(trx, {
        aggregateType: 'listing_submission',
        aggregateId: id,
        eventType: 'listing_submission.price_agreed',
        payload: { submission_id: id, previous_paise: previous, final_price_paise: body.final_price_paise },
      });
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'listing_submission.final_price_set',
        entityType: 'listing_submission',
        entityId: id,
        before: { final_price_paise: previous },
        after: { final_price_paise: body.final_price_paise, remark: body.remark },
        meta,
      });
    });
    return this.view(actor, id);
  }

  /** Active inspectors with how many unfinished jobs they already have. */
  async inspectors(): Promise<InspectorOption[]> {
    const rows = await this.db
      .selectFrom('identity.role_assignments as ra')
      .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
      .innerJoin('identity.users as u', 'u.id', 'ra.user_id')
      .leftJoin('identity.staff_profiles as sp', 'sp.user_id', 'u.id')
      .select(['u.id', 'u.name', 'u.phone_e164'])
      .select((eb) =>
        eb
          .selectFrom('inspection.inspection_jobs as j')
          .select(sql<number>`count(*)::int`.as('n'))
          .whereRef('j.assignee_id', '=', 'u.id')
          .where('j.status', 'in', ['assigned', 'in_progress'])
          .as('open_jobs'),
      )
      .distinct()
      .where('r.code', 'in', ['inspector', 'senior_inspector'])
      .where('ra.revoked_at', 'is', null)
      .where('u.status', '=', 'active')
      .where((eb) => eb.or([eb('sp.active', 'is', null), eb('sp.active', '=', true)]))
      .orderBy('u.name')
      .execute();
    return rows.map((r) => ({ id: r.id, name: r.name, phone_masked: maskPhone(r.phone_e164), open_jobs: r.open_jobs ?? 0 }));
  }

  /**
   * Books the inspection with the chosen inspector, the date, the place and the admin's instructions, in one
   * transaction with the status change. The seller lead is qualified on the way if nobody had done so.
   */
  async assignInspector(
    actor: Actor,
    id: string,
    body: { version: number; inspector_id: string; scheduled_start: string; address: string; instructions?: string },
    meta: RequestMeta,
  ) {
    if (new Date(body.scheduled_start).getTime() < Date.now() - 60 * 60_000) throw Errors.validation('Choose an inspection time in the future');
    try {
      await this.db.transaction().execute(async (trx) => {
        const s = await this.move(trx, actor, id, 'assign_inspector', body.version, body.instructions ?? null, { updated_at: new Date() });
        // An earlier booking for this car that nobody started (e.g. made from the seller-lead page) gives way.
        await this.jobs.replaceUnstarted(trx, actor, s.case_id, 'Replaced by the verified-listing inspection booking', meta);
        const jobId = await this.jobs.scheduleEvaluation(
          trx,
          actor,
          s.case_id,
          { case_version: null, scheduled_start: body.scheduled_start, address: body.address, assignee_id: body.inspector_id },
          meta,
          { qualifyIfNew: true, instructions: body.instructions || null, templateCode: VERIFIED_TEMPLATE_CODE },
        );
        await trx.updateTable('acquisition.listing_submissions').set({ inspection_job_id: jobId }).where('id', '=', id).execute();
        await this.outbox.add(trx, {
          aggregateType: 'listing_submission',
          aggregateId: id,
          eventType: 'listing_submission.inspector_assigned',
          payload: { submission_id: id, job_id: jobId, inspector_id: body.inspector_id },
        });
        await this.audit.record(trx, {
          actorUserId: actor.userId,
          action: 'listing_submission.inspector_assigned',
          entityType: 'listing_submission',
          entityId: id,
          after: { job_id: jobId, inspector_id: body.inspector_id, scheduled_start: body.scheduled_start },
          meta,
        });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'inspection_jobs_active_case_uq')) {
        throw new AppError('INVALID_TRANSITION', 409, 'This car has an inspection that is already under way. Finish or cancel it under Inspections first.');
      }
      throw err;
    }
    return this.view(actor, id);
  }

  /** Applies a status change with the optimistic version check; returns the row as it was before. */
  async move(trx: Trx, actor: Actor, id: string, event: ListingSubmissionEvent, version: number, reason: string | null, set: Record<string, unknown>) {
    const before = await trx.selectFrom('acquisition.listing_submissions').select(['case_id', 'inspection_job_id', 'status']).where('id', '=', id).executeTakeFirst();
    if (!before) throw Errors.notFound('Submission');
    const t = findTransition(listingSubmissionMachine, before.status as ListingSubmissionStatus, event);
    if (t?.permission) this.authz.require(actor, t.permission as Permission);
    await this.transitions.apply(trx, { machine: listingSubmissionMachine, table: TABLE, id, event, actorUserId: actor.userId, expectedVersion: version, reason, set });
    return before;
  }
}
