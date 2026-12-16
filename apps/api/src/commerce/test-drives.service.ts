import { Inject, Injectable } from '@nestjs/common';
import type { TestDriveView } from '@trust-drive/contracts';
import { COMMERCE_POLICY, isBookableSlot, maskPhone, testDriveMachine, testDriveSlots } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isExclusionViolation, type Db, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';

const LIVE = ['requested', 'confirmed'];

/** Hub test drives. Double booking of a car is impossible: an exclusion constraint rejects overlapping slots. */
@Injectable()
export class TestDrivesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly tasks: OpsTaskService,
  ) {}

  /** Slots for one IST date with availability (other customers' bookings are not revealed, only "taken"). */
  async slots(listingId: string, dateIst: string) {
    const l = await this.db.selectFrom('listing.listings').select(['vehicle_id', 'status', 'audience']).where('id', '=', listingId).executeTakeFirst();
    if (!l || !['published', 'reserved'].includes(l.status) || l.audience !== 'public') throw Errors.notFound('Car');
    let all: { start: Date; end: Date }[];
    try {
      all = testDriveSlots(dateIst);
    } catch {
      throw Errors.validation('date must be YYYY-MM-DD');
    }
    const taken = await this.db
      .selectFrom('commerce.test_drives')
      .select(sql<Date>`lower(slot)`.as('start'))
      .where('vehicle_id', '=', l.vehicle_id)
      .where('status', 'in', LIVE)
      .where(sql<boolean>`slot && tstzrange(${all[0]!.start}, ${all[all.length - 1]!.end}, '[)')`)
      .execute();
    const takenAt = new Set(taken.map((t) => new Date(t.start).getTime()));
    const now = new Date();
    return all.map((s) => ({
      start: s.start.toISOString(),
      end: s.end.toISOString(),
      available: l.status === 'published' && isBookableSlot(s.start, now) && !takenAt.has(s.start.getTime()),
    }));
  }

  async book(actor: Actor, listingId: string, slotStart: string, meta: RequestMeta): Promise<TestDriveView> {
    const start = new Date(slotStart);
    if (!isBookableSlot(start)) {
      throw Errors.validation(`Pick an hourly slot between ${COMMERCE_POLICY.testDrive.firstHour}:00 and ${COMMERCE_POLICY.testDrive.lastHour + 1}:00 IST, from tomorrow up to ${COMMERCE_POLICY.testDrive.maxDaysAhead} days ahead`);
    }
    const end = new Date(start.getTime() + COMMERCE_POLICY.testDrive.durationMinutes * 60_000);
    const id = await this.db.transaction().execute(async (trx) => {
      const l = await trx.selectFrom('listing.listings').select(['id', 'vehicle_id', 'status', 'hub_id', 'listing_number', 'title', 'city_id', 'audience']).where('id', '=', listingId).executeTakeFirst();
      if (!l || l.status !== 'published' || l.audience !== 'public') throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'This car is not available for test drives');
      const mine = await trx.selectFrom('commerce.test_drives').select('id').where('listing_id', '=', listingId).where('customer_user_id', '=', actor.userId).where('status', 'in', LIVE).executeTakeFirst();
      if (mine) throw Errors.validation('You already have a test drive booked for this car');
      let row: { id: string };
      try {
        row = await trx
          .insertInto('commerce.test_drives')
          .values({ listing_id: l.id, vehicle_id: l.vehicle_id, customer_user_id: actor.userId, type: 'hub', hub_id: l.hub_id, slot: sql<string>`tstzrange(${start}, ${end}, '[)')` as never })
          .returning('id')
          .executeTakeFirstOrThrow();
      } catch (err) {
        if (isExclusionViolation(err)) throw new AppError('SLOT_TAKEN', 409, 'That slot was just taken. Please pick another time.');
        throw err;
      }
      await this.transitions.recordInitial(trx, testDriveMachine.name, row.id, 'requested', actor.userId);
      await this.tasks.create(trx, { type: 'test_drive_confirm', entityType: 'test_drive', entityId: row.id, title: `${l.listing_number}: confirm test drive of ${l.title}`, cityId: l.city_id, dueInMinutes: 120, priority: 2 });
      await this.outbox.add(trx, { aggregateType: 'test_drive', aggregateId: row.id, eventType: 'test_drive.requested', payload: { test_drive_id: row.id, listing_id: l.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'test_drive.booked', entityType: 'test_drive', entityId: row.id, after: { slot_start: start.toISOString() }, meta });
      return row.id;
    });
    return this.view(id);
  }

  async mine(actor: Actor): Promise<TestDriveView[]> {
    const rows = await this.base().where('t.customer_user_id', '=', actor.userId).orderBy('t.created_at', 'desc').limit(50).execute();
    return rows.map((r) => this.toView(r));
  }

  async opsList(actor: Actor, status?: string): Promise<TestDriveView[]> {
    this.authz.require(actor, 'commerce.test_drive.manage');
    let q = this.base();
    q = status ? q.where('t.status', '=', status) : q.where('t.status', 'in', LIVE);
    const rows = await q.orderBy(sql`lower(t.slot)`).limit(200).execute();
    return rows.map((r) => this.toView(r));
  }

  async command(actor: Actor, id: string, event: 'confirm' | 'complete' | 'no_show' | 'cancel', input: { version: number; reason?: string }, meta: RequestMeta) {
    const td = await this.db.selectFrom('commerce.test_drives').select(['customer_user_id']).where('id', '=', id).executeTakeFirst();
    if (!td) throw Errors.notFound('Test drive');
    const isOwner = td.customer_user_id === actor.userId;
    const isStaff = this.authz.hasAnywhere(actor, 'commerce.test_drive.manage');
    if (!(isStaff || (isOwner && event === 'cancel'))) throw Errors.notFound('Test drive');
    await this.db.transaction().execute(async (trx) => {
      await this.transitions.apply(trx, {
        machine: testDriveMachine,
        table: ['commerce', 'test_drives'],
        id,
        event,
        actorUserId: actor.userId,
        expectedVersion: input.version,
        reason: input.reason ?? null,
        ...(event === 'cancel' ? { set: { cancel_reason: input.reason ?? (isOwner ? 'Cancelled by customer' : 'Cancelled by Trust Drive') } } : {}),
      });
      await this.tasks.closeOpen(trx, id, ['test_drive_confirm'], actor.userId);
      if (event === 'confirm') await this.outbox.add(trx, { aggregateType: 'test_drive', aggregateId: id, eventType: 'test_drive.confirmed', payload: { test_drive_id: id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: `test_drive.${event}`, entityType: 'test_drive', entityId: id, after: input, meta });
    });
    return this.view(id);
  }

  /** Live test drives are cancelled when the car is reserved by someone else, sold or withdrawn. */
  async cancelForListing(trx: Trx, listingId: string, reason: string, exceptUserId?: string) {
    let q = trx.selectFrom('commerce.test_drives').select('id').where('listing_id', '=', listingId).where('status', 'in', LIVE);
    if (exceptUserId) q = q.where('customer_user_id', '<>', exceptUserId);
    for (const t of await q.execute()) {
      await this.transitions.apply(trx, { machine: testDriveMachine, table: ['commerce', 'test_drives'], id: t.id, event: 'cancel', actorUserId: null, reason, set: { cancel_reason: reason } });
    }
  }

  private base() {
    return this.db
      .selectFrom('commerce.test_drives as t')
      .innerJoin('listing.listings as l', 'l.id', 't.listing_id')
      .innerJoin('identity.users as u', 'u.id', 't.customer_user_id')
      .leftJoin('vehicle.hubs as h', 'h.id', 't.hub_id')
      .select(['t.id', 't.listing_id', 'l.title', 'l.slug', 't.customer_user_id', 'u.phone_e164', 'h.name as hub', 't.status', 't.version', sql<Date>`lower(t.slot)`.as('slot_start'), sql<Date>`upper(t.slot)`.as('slot_end')]);
  }

  private toView(r: { id: string; listing_id: string; title: string; slug: string; customer_user_id: string; phone_e164: string; hub: string | null; status: string; version: number; slot_start: Date; slot_end: Date }): TestDriveView {
    return {
      id: r.id,
      listing_id: r.listing_id,
      listing_title: r.title,
      listing_slug: r.slug,
      customer_user_id: r.customer_user_id,
      customer_phone_masked: maskPhone(r.phone_e164),
      hub: r.hub,
      slot_start: new Date(r.slot_start).toISOString(),
      slot_end: new Date(r.slot_end).toISOString(),
      status: r.status,
      version: r.version,
    };
  }

  async view(id: string): Promise<TestDriveView> {
    const r = await this.base().where('t.id', '=', id).executeTakeFirst();
    if (!r) throw Errors.notFound('Test drive');
    return this.toView(r);
  }
}
