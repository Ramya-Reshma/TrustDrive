import { policyFor } from '../common/category-policy';
import { captureDepositTopUp } from '../finance/deposit-topups';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CheckoutView, ReservationView } from '@trust-drive/contracts';
import { COMMERCE_POLICY, inventoryUnitMachine, listingMachine, reservationMachine } from '@trust-drive/domain';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type Trx } from '../db/database';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { ListingsService } from '../listing/listings.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { PAYMENT_PROVIDER, SimulatedProvider, type PaymentProvider } from './payment-provider';
import { TestDrivesService } from './test-drives.service';

/**
 * Reservations with a refundable deposit (docs/architecture/03-lifecycle-and-routing.md §8,
 * 07-finance.md §3, 09-edge-cases.md). Invariants:
 *  - at most one live reservation per listing (partial unique index);
 *  - money is recorded only from a verified checkout signature, a signed webhook, or reconciliation;
 *  - a capture is idempotent, and a capture that arrives after the hold lapsed is refunded automatically.
 */
@Injectable()
export class ReservationsService {
  private readonly log = new Logger(ReservationsService.name);
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly ledger: LedgerService,
    private readonly listings: ListingsService,
    private readonly testDrives: TestDrivesService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async reserve(actor: Actor, listingId: string, meta: RequestMeta): Promise<ReservationView> {
    const id = await this.db.transaction().execute(async (trx) => {
      const live = await trx
        .selectFrom('commerce.reservations')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('customer_user_id', '=', actor.userId)
        .where('status', 'in', ['pending_payment', 'confirmed'])
        .executeTakeFirstOrThrow();
      if (Number(live.n) >= COMMERCE_POLICY.maxLiveReservationsPerCustomer) {
        throw new AppError('ALREADY_RESERVED', 409, `You can hold at most ${COMMERCE_POLICY.maxLiveReservationsPerCustomer} cars at a time`);
      }
      const l = await this.listings.lockForCommerce(trx, listingId);
      if (l.status === 'reserved') throw new AppError('ALREADY_RESERVED', 409, 'This car has just been reserved by someone else');
      if (l.status !== 'published' || l.audience !== 'public') throw Errors.notFound('Car');
      // Owner listings: no buyer money passes through Trust Drive (decision D3); buyers enquire and test drive.
      if (l.channel !== 'retail') throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'This car is sold by its owner. Book a test drive or send us a question to arrange the purchase.');
      const n = (await sql<{ n: string }>`select platform.next_number('RSV') as n`.execute(trx)).rows[0]!.n;
      try {
        const r = await trx
          .insertInto('commerce.reservations')
          .values({
            reservation_number: n,
            listing_id: l.id,
            vehicle_id: l.vehicle_id,
            customer_user_id: actor.userId,
            price_snapshot_paise: l.price_paise,
            listing_price_id: l.price_id,
            deposit_paise: (await policyFor(trx, l.vehicle_id)).reservationDepositPaise,
            hold_expires_at: new Date(Date.now() + COMMERCE_POLICY.paymentHoldMinutes * 60_000),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.transitions.recordInitial(trx, reservationMachine.name, r.id, 'pending_payment', actor.userId);
        await this.audit.record(trx, { actorUserId: actor.userId, action: 'reservation.created', entityType: 'reservation', entityId: r.id, after: { listing_id: l.id, price_paise: l.price_paise }, meta });
        return r.id;
      } catch (err) {
        if (isUniqueViolation(err, 'reservations_live_listing_uq')) {
          throw new AppError('ALREADY_RESERVED', 409, 'Someone else is completing a reservation for this car. It frees up if they do not pay within 30 minutes.');
        }
        throw err;
      }
    });
    await this.ensureCheckout(id);
    return this.view(actor, id);
  }

  /** One open gateway order per reservation (unique index); safe to call repeatedly. */
  private async ensureCheckout(reservationId: string): Promise<void> {
    const r = await this.db.selectFrom('commerce.reservations').select(['id', 'reservation_number', 'customer_user_id', 'deposit_paise', 'status']).where('id', '=', reservationId).executeTakeFirstOrThrow();
    if (r.status !== 'pending_payment') return;
    const open = await this.db.selectFrom('commerce.payments').select('id').where('reservation_id', '=', reservationId).where('status', '=', 'created').executeTakeFirst();
    if (open) return;
    const order = await this.provider.createOrder(Number(r.deposit_paise), r.reservation_number, { reservation_id: r.id });
    const n = (await sql<{ n: string }>`select platform.next_number('PMT') as n`.execute(this.db)).rows[0]!.n;
    try {
      await this.db
        .insertInto('commerce.payments')
        .values({
          payment_number: n,
          purpose: 'reservation_deposit',
          reservation_id: r.id,
          payer_user_id: r.customer_user_id,
          amount_paise: Number(r.deposit_paise),
          provider: this.provider.name,
          provider_order_id: order.orderId,
        })
        .execute();
    } catch (err) {
      if (!isUniqueViolation(err, 'payments_open_reservation_uq')) throw err; // a concurrent call won
    }
  }

  async mine(actor: Actor): Promise<ReservationView[]> {
    const rows = await this.db.selectFrom('commerce.reservations').select('id').where('customer_user_id', '=', actor.userId).orderBy('created_at', 'desc').limit(50).execute();
    return Promise.all(rows.map((r) => this.view(actor, r.id)));
  }

  async opsList(actor: Actor, status?: string): Promise<ReservationView[]> {
    this.authz.require(actor, 'commerce.sale.manage');
    let q = this.db.selectFrom('commerce.reservations').select('id');
    q = status ? q.where('status', '=', status) : q.where('status', 'in', ['pending_payment', 'confirmed']);
    const rows = await q.orderBy('created_at', 'desc').limit(100).execute();
    return Promise.all(rows.map((r) => this.view(actor, r.id)));
  }

  async view(actor: Actor, id: string): Promise<ReservationView> {
    const r = await this.db
      .selectFrom('commerce.reservations as r')
      .innerJoin('listing.listings as l', 'l.id', 'r.listing_id')
      .select(['r.id', 'r.reservation_number', 'r.listing_id', 'l.title', 'l.slug', 'r.price_snapshot_paise', 'r.deposit_paise', 'r.status', 'r.hold_expires_at', 'r.created_at', 'r.version', 'r.customer_user_id'])
      .where('r.id', '=', id)
      .executeTakeFirst();
    if (!r || (r.customer_user_id !== actor.userId && !this.authz.hasAnywhere(actor, 'commerce.sale.manage'))) throw Errors.notFound('Reservation');
    let checkout: CheckoutView | null = null;
    if (r.status === 'pending_payment') {
      const p = await this.db.selectFrom('commerce.payments').select(['id', 'provider', 'provider_order_id', 'amount_paise']).where('reservation_id', '=', id).where('status', '=', 'created').executeTakeFirst();
      if (p && p.provider !== 'bank_transfer') {
        checkout = {
          payment_id: p.id,
          provider: p.provider,
          provider_order_id: p.provider_order_id!,
          amount_paise: Number(p.amount_paise),
          currency: 'INR',
          ...(this.provider.publicKeyId ? { key_id: this.provider.publicKeyId } : {}),
        };
      }
    }
    return {
      id: r.id,
      reservation_number: r.reservation_number,
      listing_id: r.listing_id,
      listing_title: r.title,
      listing_slug: r.slug,
      price_snapshot_paise: Number(r.price_snapshot_paise),
      deposit_paise: Number(r.deposit_paise),
      status: r.status,
      hold_expires_at: r.hold_expires_at.toISOString(),
      checkout,
      created_at: r.created_at.toISOString(),
      version: r.version,
      sale_order_id: (await this.db.selectFrom('commerce.sale_orders').select('id').where('reservation_id', '=', r.id).where('status', '<>', 'cancelled').executeTakeFirst())?.id ?? null,
    };
  }

  private async ownPending(actor: Actor, id: string) {
    const r = await this.db.selectFrom('commerce.reservations').select(['id', 'customer_user_id', 'status']).where('id', '=', id).executeTakeFirst();
    if (!r || r.customer_user_id !== actor.userId) throw Errors.notFound('Reservation');
    return r;
  }

  /** Browser checkout finished: verify the gateway's signature server-side, then record the money. */
  async completeCheckout(actor: Actor, id: string, body: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) {
    await this.ownPending(actor, id);
    const p = await this.db.selectFrom('commerce.payments').select(['id']).where('reservation_id', '=', id).where('provider_order_id', '=', body.razorpay_order_id).executeTakeFirst();
    if (!p) throw Errors.notFound('Payment');
    if (!this.provider.verifyCheckoutSignature(body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature)) {
      throw new AppError('PAYMENT_FAILED', 422, 'Payment could not be verified. If money was taken, it will be matched automatically or refunded.');
    }
    await this.capture(p.id, body.razorpay_payment_id, 'checkout');
    return this.view(actor, id);
  }

  /** Development only: behaves like a successful Razorpay Checkout for the simulated gateway. */
  async simulatePayment(actor: Actor, id: string) {
    if (!(this.provider instanceof SimulatedProvider) || this.cfg.isProduction) throw Errors.notFound('Route');
    const r = await this.ownPending(actor, id);
    if (r.status !== 'pending_payment') throw Errors.invalidTransition(r.status, 'pay');
    await this.ensureCheckout(id);
    const p = await this.db.selectFrom('commerce.payments').select(['provider_order_id', 'amount_paise']).where('reservation_id', '=', id).where('status', '=', 'created').executeTakeFirstOrThrow();
    return this.completeCheckout(actor, id, this.provider.pay(p.provider_order_id!, Number(p.amount_paise)));
  }

  /**
   * Records a captured gateway payment exactly once. Confirms the reservation if it is still waiting;
   * otherwise (hold lapsed or cancelled meanwhile) the money is refunded automatically.
   */
  async capture(paymentId: string, providerPaymentId: string, source: 'checkout' | 'webhook' | 'reconciliation'): Promise<void> {
    const refundId = await this.db.transaction().execute(async (trx) => {
      const p = await trx.selectFrom('commerce.payments').selectAll().where('id', '=', paymentId).forUpdate().executeTakeFirst();
      if (!p) throw Errors.notFound('Payment');
      if (p.status === 'captured' || p.status === 'refunded') return null; // replay
      const now = new Date();
      await trx
        .updateTable('commerce.payments')
        .set({ status: 'captured', provider_payment_id: providerPaymentId, captured_at: now, version: sql`version + 1` })
        .where('id', '=', paymentId)
        .execute();
      const r = await trx.selectFrom('commerce.reservations').select(['id', 'status', 'listing_id', 'vehicle_id', 'customer_user_id', 'reservation_number']).where('id', '=', p.reservation_id!).forUpdate().executeTakeFirstOrThrow();
      const party = await trx.selectFrom('identity.parties').select('id').where('user_id', '=', p.payer_user_id).executeTakeFirst();
      const entryId = await this.ledger.post(trx, {
        entryType: 'customer_deposit',
        sourceType: 'payment',
        sourceId: p.id,
        idempotencyKey: `payment.captured:${p.id}`,
        description: `Reservation deposit ${r.reservation_number} (${p.payment_number}) via ${p.provider}`,
        postedBy: null,
        lines: [
          { account: '1100', debit: Number(p.amount_paise), vehicleId: r.vehicle_id, partyId: party?.id ?? null },
          { account: '2100', credit: Number(p.amount_paise), vehicleId: r.vehicle_id, partyId: party?.id ?? null },
        ],
      });
      await trx.updateTable('commerce.payments').set({ journal_entry_id: entryId }).where('id', '=', paymentId).execute();
      await this.audit.record(trx, { actorUserId: null, actorType: source === 'webhook' ? 'webhook' : 'system', action: 'payment.captured', entityType: 'payment', entityId: p.id, after: { provider_payment_id: providerPaymentId, source } });

      if (r.status === 'pending_payment') {
        await this.transitions.apply(trx, { machine: reservationMachine, table: ['commerce', 'reservations'], id: r.id, event: 'pay', actorUserId: null, metadata: { payment_id: p.id } });
        await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id: r.listing_id, event: 'reserve', actorUserId: null });
        const l = await trx.selectFrom('listing.listings').select('inventory_unit_id').where('id', '=', r.listing_id).executeTakeFirstOrThrow();
        if (l.inventory_unit_id) await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: l.inventory_unit_id, event: 'reserve', actorUserId: null });
        await this.testDrives.cancelForListing(trx, r.listing_id, 'Car reserved by another customer', r.customer_user_id);
        await this.outbox.add(trx, { aggregateType: 'reservation', aggregateId: r.id, eventType: 'reservation.confirmed', payload: { reservation_id: r.id, listing_id: r.listing_id } });
        return null;
      }
      // Late money for a reservation that is no longer live: give it back.
      return this.requestRefund(trx, p.id, Number(p.amount_paise), `Payment arrived after reservation ${r.reservation_number} was ${r.status}`, null);
    });
    if (refundId) await this.processRefund(refundId);
  }

  private async requestRefund(trx: Trx, paymentId: string, amountPaise: number, reason: string, requestedBy: string | null): Promise<string> {
    const n = (await sql<{ n: string }>`select platform.next_number('RFD') as n`.execute(trx)).rows[0]!.n;
    const r = await trx
      .insertInto('commerce.refunds')
      .values({ refund_number: n, payment_id: paymentId, amount_paise: amountPaise, reason, requested_by: requestedBy })
      .returning('id')
      .executeTakeFirstOrThrow();
    return r.id;
  }

  /** Calls the gateway (outside any transaction), then records the result. Retried by the reconciliation job. */
  async processRefund(refundId: string): Promise<void> {
    const rf = await this.db
      .selectFrom('commerce.refunds as f')
      .innerJoin('commerce.payments as p', 'p.id', 'f.payment_id')
      .select(['f.id', 'f.status', 'f.amount_paise', 'f.refund_number', 'p.id as payment_id', 'p.provider_payment_id', 'p.reservation_id', 'p.payer_user_id'])
      .where('f.id', '=', refundId)
      .executeTakeFirst();
    if (!rf || rf.status !== 'requested') return;
    let providerRefundId: string;
    try {
      providerRefundId = (await this.provider.refund(rf.provider_payment_id!, Number(rf.amount_paise), { refund: rf.refund_number })).refundId;
    } catch (err) {
      this.log.warn(`Refund ${rf.refund_number} failed: ${(err as Error).message}`);
      await this.db.updateTable('commerce.refunds').set({ attempts: sql`attempts + 1`, last_error: String((err as Error).message).slice(0, 500) }).where('id', '=', refundId).execute();
      return;
    }
    await this.db.transaction().execute(async (trx) => {
      const locked = await trx.selectFrom('commerce.refunds').select('status').where('id', '=', refundId).forUpdate().executeTakeFirstOrThrow();
      if (locked.status !== 'requested') return;
      const r = rf.reservation_id ? await trx.selectFrom('commerce.reservations').select(['id', 'status', 'vehicle_id']).where('id', '=', rf.reservation_id).forUpdate().executeTakeFirst() : undefined;
      const party = await trx.selectFrom('identity.parties').select('id').where('user_id', '=', rf.payer_user_id).executeTakeFirst();
      const entryId = await this.ledger.post(trx, {
        entryType: 'customer_refund',
        sourceType: 'refund',
        sourceId: refundId,
        idempotencyKey: `refund.processed:${refundId}`,
        description: `Deposit refund ${rf.refund_number}`,
        postedBy: null,
        lines: [
          { account: '2100', debit: Number(rf.amount_paise), vehicleId: r?.vehicle_id ?? null, partyId: party?.id ?? null },
          { account: '1100', credit: Number(rf.amount_paise), vehicleId: r?.vehicle_id ?? null, partyId: party?.id ?? null },
        ],
      });
      await trx
        .updateTable('commerce.refunds')
        .set({ status: 'processed', provider_refund_id: providerRefundId, processed_at: new Date(), journal_entry_id: entryId, attempts: sql`attempts + 1`, version: sql`version + 1` })
        .where('id', '=', refundId)
        .execute();
      await trx.updateTable('commerce.payments').set({ status: 'refunded', version: sql`version + 1` }).where('id', '=', rf.payment_id).execute();
      if (r?.status === 'cancelled') {
        await this.transitions.apply(trx, { machine: reservationMachine, table: ['commerce', 'reservations'], id: r.id, event: 'refund', actorUserId: null, metadata: { refund_id: refundId } });
      }
      await this.audit.record(trx, { actorUserId: null, actorType: 'system', action: 'refund.processed', entityType: 'refund', entityId: refundId, after: { provider_refund_id: providerRefundId } });
      await this.outbox.add(trx, { aggregateType: 'refund', aggregateId: refundId, eventType: 'refund.processed', payload: { refund_id: refundId } });
    });
  }

  /** Customer cancels their own reservation, or sales staff cancel it. A paid deposit is refunded in full. */
  async cancel(actor: Actor, id: string, reason: string | undefined, meta: RequestMeta): Promise<ReservationView> {
    const r0 = await this.db.selectFrom('commerce.reservations').select(['customer_user_id']).where('id', '=', id).executeTakeFirst();
    const isOwner = r0?.customer_user_id === actor.userId;
    if (!r0 || (!isOwner && !this.authz.hasAnywhere(actor, 'commerce.sale.manage'))) throw Errors.notFound('Reservation');
    const why = reason || (isOwner ? 'Cancelled by customer' : 'Cancelled by Trust Drive');
    const refundId = await this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('commerce.reservations').select(['id', 'status', 'listing_id']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      const wasConfirmed = r.status === 'confirmed';
      await this.transitions.apply(trx, { machine: reservationMachine, table: ['commerce', 'reservations'], id, event: 'cancel', actorUserId: actor.userId, reason: why, set: { cancel_reason: why } });
      await trx.updateTable('commerce.payments').set({ status: 'failed', version: sql`version + 1` }).where('reservation_id', '=', id).where('status', '=', 'created').execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'reservation.cancelled', entityType: 'reservation', entityId: id, after: { reason: why }, meta });
      if (!wasConfirmed) return null;
      await this.releaseListing(trx, r.listing_id);
      const paid = await trx.selectFrom('commerce.payments').select(['id', 'amount_paise']).where('reservation_id', '=', id).where('status', '=', 'captured').where('purpose', '=', 'reservation_deposit').executeTakeFirst();
      return paid ? this.requestRefund(trx, paid.id, Number(paid.amount_paise), why, actor.userId) : null;
    });
    if (refundId) await this.processRefund(refundId);
    return this.view(actor, id);
  }

  private async releaseListing(trx: Trx, listingId: string) {
    await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id: listingId, event: 'release', actorUserId: null });
    const l = await trx.selectFrom('listing.listings').select('inventory_unit_id').where('id', '=', listingId).executeTakeFirstOrThrow();
    if (l.inventory_unit_id) await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: l.inventory_unit_id, event: 'release', actorUserId: null });
  }

  // ---------------------------------------------------------------- webhooks & jobs
  /** Signed gateway webhook. Stored once per provider event id (replays are acknowledged and ignored). */
  async handleWebhook(rawBody: Buffer, signature: string | undefined, eventIdHeader: string | undefined): Promise<{ duplicate: boolean }> {
    if (!signature || !this.provider.verifyWebhookSignature(rawBody, signature)) {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 401, 'Invalid webhook signature');
    }
    const event = JSON.parse(rawBody.toString('utf8')) as {
      event: string;
      created_at?: number;
      payload?: { payment?: { entity?: { id: string; order_id: string; amount: number; status: string } } };
    };
    const eventId = eventIdHeader || `${event.event}:${event.payload?.payment?.entity?.id ?? ''}:${event.created_at ?? ''}`;
    const inserted = await this.db
      .insertInto('platform.webhook_events')
      .values({ provider: this.provider.name, provider_event_id: eventId, event_type: event.event, payload: JSON.stringify(event), signature_valid: true })
      .onConflict((oc) => oc.columns(['provider', 'provider_event_id']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!inserted) return { duplicate: true };
    let error: string | null = null;
    try {
      const pay = event.payload?.payment?.entity;
      if ((event.event === 'payment.captured' || event.event === 'order.paid') && pay?.status === 'captured') {
        const p = await this.db.selectFrom('commerce.payments').select(['id', 'amount_paise']).where('provider_order_id', '=', pay.order_id).executeTakeFirst();
        const topup = p ? null : await this.db.selectFrom('finance.deposit_topups').select(['id', 'amount_paise']).where('provider_order_id', '=', pay.order_id).executeTakeFirst();
        if (topup) {
          // A dealer's deposit top-up (auction v2 wallet), not a reservation.
          if (Number(topup.amount_paise) !== pay.amount) error = `Amount mismatch: expected ${topup.amount_paise}, got ${pay.amount}`;
          else await captureDepositTopUp({ db: this.db, ledger: this.ledger, audit: this.audit, outbox: this.outbox }, topup.id, pay.id, 'webhook');
        } else if (!p) error = 'Unknown order';
        else if (Number(p.amount_paise) !== pay.amount) error = `Amount mismatch: expected ${p.amount_paise}, got ${pay.amount}`;
        else await this.capture(p.id, pay.id, 'webhook');
      }
    } catch (err) {
      error = (err as Error).message;
    }
    await this.db.updateTable('platform.webhook_events').set({ processed_at: new Date(), error }).where('id', '=', inserted.id).execute();
    if (error) this.log.warn(`Webhook ${eventId}: ${error}`);
    return { duplicate: false };
  }

  /**
   * Job: ask the gateway about every still-open order (lost webhooks, closed browser tabs),
   * then lapse holds whose time is up, then retry refunds that failed.
   */
  async reconcileAndExpire(now = new Date()): Promise<{ captured: number; expired: number; refunds: number }> {
    let captured = 0;
    const open = await this.db
      .selectFrom('commerce.payments')
      .select(['id', 'provider_order_id', 'amount_paise'])
      .where('status', '=', 'created')
      .where('provider', '<>', 'bank_transfer')
      .where('created_at', '<', new Date(now.getTime() - 60_000))
      .limit(200)
      .execute();
    for (const p of open) {
      try {
        const got = (await this.provider.capturedPayments(p.provider_order_id!)).find((x) => x.amountPaise === Number(p.amount_paise));
        if (got) {
          await this.capture(p.id, got.paymentId, 'reconciliation');
          captured++;
        }
      } catch (err) {
        this.log.warn(`Reconcile ${p.provider_order_id}: ${(err as Error).message}`);
      }
    }

    // Dealer deposit top-ups still open at the gateway (closed tab, lost webhook).
    const openTopups = await this.db.selectFrom('finance.deposit_topups').select(['id', 'provider_order_id', 'amount_paise']).where('status', '=', 'created').where('created_at', '<', new Date(now.getTime() - 60_000)).limit(200).execute();
    for (const t of openTopups) {
      try {
        const got = (await this.provider.capturedPayments(t.provider_order_id)).find((x) => x.amountPaise === Number(t.amount_paise));
        if (got && (await captureDepositTopUp({ db: this.db, ledger: this.ledger, audit: this.audit, outbox: this.outbox }, t.id, got.paymentId, 'reconciliation'))) captured++;
      } catch (err) {
        this.log.warn(`Reconcile top-up ${t.provider_order_id}: ${(err as Error).message}`);
      }
    }

    let expired = 0;
    const due = await this.db.selectFrom('commerce.reservations').select('id').where('status', '=', 'pending_payment').where('hold_expires_at', '<', now).limit(200).execute();
    for (const r of due) {
      await this.db.transaction().execute(async (trx) => {
        const locked = await trx.selectFrom('commerce.reservations').select('status').where('id', '=', r.id).forUpdate().executeTakeFirstOrThrow();
        if (locked.status !== 'pending_payment') return;
        await this.transitions.apply(trx, { machine: reservationMachine, table: ['commerce', 'reservations'], id: r.id, event: 'expire', actorUserId: null, reason: 'Payment not completed in time' });
        await trx.updateTable('commerce.payments').set({ status: 'failed', version: sql`version + 1` }).where('reservation_id', '=', r.id).where('status', '=', 'created').execute();
        expired++;
      });
    }

    const retry = await this.db.selectFrom('commerce.refunds').select('id').where('status', '=', 'requested').where('attempts', '<', 8).limit(50).execute();
    for (const f of retry) await this.processRefund(f.id);
    return { captured, expired, refunds: retry.length };
  }
}
