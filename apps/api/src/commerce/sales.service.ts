import { Inject, Injectable } from '@nestjs/common';
import type { SaleOrderView } from '@trust-drive/contracts';
import { inventoryUnitMachine, listingMachine, maskPhone, reservationMachine, saleOrderMachine } from '@trust-drive/domain';
import { sql } from 'kysely';
import { TRUST_DRIVE_PARTY_ID } from '../acquisition/purchase-orders.service';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type Trx } from '../db/database';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { ListingsService } from '../listing/listings.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { VehicleService } from '../vehicle/vehicle.module';
import { AddonsService } from './addons.service';

/**
 * Retail sale: a confirmed reservation becomes a sale order; the balance arrives by bank transfer
 * (recorded by finance); delivery recognises revenue, moves the car's cost to COGS, transfers
 * ownership to the buyer and closes the listing (docs/architecture/07-finance.md §3.3).
 */
@Injectable()
export class SalesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly ledger: LedgerService,
    private readonly listings: ListingsService,
    private readonly vehicles: VehicleService,
    private readonly tasks: OpsTaskService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly addons: AddonsService,
  ) {}

  async create(actor: Actor, reservationId: string, meta: RequestMeta): Promise<SaleOrderView> {
    this.authz.require(actor, 'commerce.sale.manage');
    const id = await this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('commerce.reservations').selectAll().where('id', '=', reservationId).forUpdate().executeTakeFirst();
      if (!r) throw Errors.notFound('Reservation');
      if (r.status !== 'confirmed') throw Errors.invalidTransition(r.status, 'convert');
      const l = await trx.selectFrom('listing.listings').select(['id', 'inventory_unit_id', 'listing_number', 'title', 'city_id']).where('id', '=', r.listing_id).executeTakeFirstOrThrow();
      if (!l.inventory_unit_id) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'Only Trust Drive stock can be sold through a sale order');
      const party = await trx.selectFrom('identity.parties').select('id').where('user_id', '=', r.customer_user_id).executeTakeFirst();
      if (!party) throw Errors.validation('The customer has no party record');
      await this.transitions.apply(trx, { machine: reservationMachine, table: ['commerce', 'reservations'], id: r.id, event: 'convert', actorUserId: actor.userId });
      const n = (await sql<{ n: string }>`select platform.next_number('SO') as n`.execute(trx)).rows[0]!.n;
      let so: { id: string };
      try {
        so = await trx
          .insertInto('commerce.sale_orders')
          .values({
            so_number: n,
            listing_id: l.id,
            reservation_id: r.id,
            vehicle_id: r.vehicle_id,
            inventory_unit_id: l.inventory_unit_id,
            buyer_user_id: r.customer_user_id,
            buyer_party_id: party.id,
            agreed_price_paise: Number(r.price_snapshot_paise),
            created_by: actor.userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      } catch (err) {
        if (isUniqueViolation(err, 'sale_orders_live_vehicle_uq')) throw new AppError('INVALID_TRANSITION', 409, 'This car already has an open sale order');
        throw err;
      }
      // The deposit counts towards the price.
      await trx.updateTable('commerce.payments').set({ sale_order_id: so.id }).where('reservation_id', '=', r.id).where('status', '=', 'captured').execute();
      await this.transitions.recordInitial(trx, saleOrderMachine.name, so.id, 'payment_pending', actor.userId);
      await this.tasks.create(trx, { type: 'sale_balance_payment', entityType: 'sale_order', entityId: so.id, title: `${n}: collect balance for ${l.title}`, cityId: l.city_id, dueInMinutes: 3 * 24 * 60, priority: 2 });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'sale_order.created', entityType: 'sale_order', entityId: so.id, after: { reservation_id: r.id, agreed_price_paise: Number(r.price_snapshot_paise) }, meta });
      await this.settleIfPaid(trx, so.id, actor.userId);
      return so.id;
    });
    return this.view(actor, id);
  }

  private async paid(db: Trx | Db, soId: string): Promise<number> {
    const row = await db
      .selectFrom('commerce.payments')
      .select(sql<number>`coalesce(sum(amount_paise), 0)::bigint`.as('paid'))
      .where('sale_order_id', '=', soId)
      .where('status', '=', 'captured')
      .executeTakeFirstOrThrow();
    return Number(row.paid);
  }

  private async settleIfPaid(trx: Trx, soId: string, actorUserId: string) {
    const so = await trx.selectFrom('commerce.sale_orders').select(['status', 'agreed_price_paise', 'addons_paise']).where('id', '=', soId).executeTakeFirstOrThrow();
    if (so.status === 'payment_pending' && (await this.paid(trx, soId)) >= Number(so.agreed_price_paise) + Number(so.addons_paise)) {
      await this.transitions.apply(trx, { machine: saleOrderMachine, table: ['commerce', 'sale_orders'], id: soId, event: 'paid_in_full', actorUserId });
      await this.tasks.closeOpen(trx, soId, ['sale_balance_payment'], actorUserId);
      await this.tasks.create(trx, { type: 'sale_delivery', entityType: 'sale_order', entityId: soId, title: 'Paid in full: schedule delivery', dueInMinutes: 2 * 24 * 60, priority: 1 });
    }
  }

  /** Finance records the balance received by bank transfer (NEFT/RTGS reference). */
  async recordPayment(actor: Actor, soId: string, input: { amount_paise: number; bank_reference: string }, meta: RequestMeta): Promise<SaleOrderView> {
    this.authz.require(actor, 'commerce.payment.record');
    await this.db.transaction().execute(async (trx) => {
      const so = await trx.selectFrom('commerce.sale_orders').selectAll().where('id', '=', soId).forUpdate().executeTakeFirst();
      if (!so) throw Errors.notFound('Sale order');
      if (so.status !== 'payment_pending') throw Errors.invalidTransition(so.status, 'record_payment');
      const balance = Number(so.agreed_price_paise) + Number(so.addons_paise) - (await this.paid(trx, soId));
      if (input.amount_paise > balance) throw Errors.validation(`Only ${balance / 100} rupees are outstanding`);
      const n = (await sql<{ n: string }>`select platform.next_number('PMT') as n`.execute(trx)).rows[0]!.n;
      let p: { id: string };
      try {
        p = await trx
          .insertInto('commerce.payments')
          .values({
            payment_number: n,
            purpose: 'sale_payment',
            sale_order_id: soId,
            payer_user_id: so.buyer_user_id,
            amount_paise: input.amount_paise,
            provider: 'bank_transfer',
            provider_payment_id: `bank:${input.bank_reference.toUpperCase()}`,
            status: 'captured',
            captured_at: new Date(),
            recorded_by: actor.userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.validation('This bank reference has already been recorded');
        throw err;
      }
      const entryId = await this.ledger.post(trx, {
        entryType: 'customer_payment',
        sourceType: 'payment',
        sourceId: p.id,
        idempotencyKey: `payment.captured:${p.id}`,
        description: `Sale balance ${so.so_number} (${n}), ref ${input.bank_reference}`,
        postedBy: actor.userId,
        lines: [
          { account: '1110', debit: input.amount_paise, vehicleId: so.vehicle_id, partyId: so.buyer_party_id },
          { account: '2100', credit: input.amount_paise, vehicleId: so.vehicle_id, partyId: so.buyer_party_id },
        ],
      });
      await trx.updateTable('commerce.payments').set({ journal_entry_id: entryId }).where('id', '=', p.id).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'sale_order.payment_recorded', entityType: 'sale_order', entityId: soId, after: input, meta });
      await this.settleIfPaid(trx, soId, actor.userId);
    });
    return this.view(actor, soId);
  }

  /**
   * Handover to the buyer. In one transaction: revenue (customer money leaves 2100), cost of sale
   * (the car's capitalised cost leaves 1200/1210), ownership to the buyer, listing sold, stock sold,
   * sales-channel lock released.
   */
  async deliver(actor: Actor, soId: string, input: { version: number; delivery_km: number }, meta: RequestMeta): Promise<SaleOrderView> {
    this.authz.require(actor, 'commerce.sale.manage');
    await this.db.transaction().execute(async (trx) => {
      const so = await trx.selectFrom('commerce.sale_orders').selectAll().where('id', '=', soId).executeTakeFirst();
      if (!so) throw Errors.notFound('Sale order');
      const now = new Date();
      await this.transitions.apply(trx, {
        machine: saleOrderMachine,
        table: ['commerce', 'sale_orders'],
        id: soId,
        event: 'deliver',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        set: { delivered_at: now, delivery_km: input.delivery_km },
      });
      const price = Number(so.agreed_price_paise);
      const tag = { vehicleId: so.vehicle_id, inventoryUnitId: so.inventory_unit_id };
      await this.ledger.post(trx, {
        entryType: 'vehicle_sale',
        sourceType: 'sale_order',
        sourceId: soId,
        idempotencyKey: `sale.delivered:${soId}`,
        description: `Sale ${so.so_number}: revenue on delivery`,
        postedBy: actor.userId,
        lines: [
          { account: '2100', debit: price, ...tag, partyId: so.buyer_party_id },
          { account: '4100', credit: price, ...tag, partyId: so.buyer_party_id },
        ],
      });
      const cost = await trx
        .selectFrom('finance.journal_lines')
        .select(['account_code', sql<number>`sum(debit_paise - credit_paise)::bigint`.as('bal')])
        .where('vehicle_id', '=', so.vehicle_id)
        .where('account_code', 'in', ['1200', '1210'])
        .groupBy('account_code')
        .execute();
      const costLines = cost.filter((c) => Number(c.bal) > 0).map((c) => ({ account: c.account_code, credit: Number(c.bal), ...tag }));
      const totalCost = costLines.reduce((s, c) => s + c.credit, 0);
      if (totalCost > 0) {
        await this.ledger.post(trx, {
          entryType: 'cost_of_sale',
          sourceType: 'sale_order',
          sourceId: soId,
          idempotencyKey: `sale.cogs:${soId}`,
          description: `Sale ${so.so_number}: cost of vehicle sold`,
          postedBy: actor.userId,
          lines: [{ account: '5100', debit: totalCost, ...tag }, ...costLines],
        });
      }
      await this.addons.onDelivered(trx, so, now, actor.userId);
      await this.vehicles.transferOwnership(trx, so.vehicle_id, TRUST_DRIVE_PARTY_ID, so.buyer_party_id, 'sale_order', soId, now);
      await this.vehicles.recordOdometer(trx, so.vehicle_id, input.delivery_km, 'document', soId);
      await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id: so.listing_id, event: 'sell', actorUserId: actor.userId, set: { ended_at: now, end_reason: 'sold' } });
      await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: so.inventory_unit_id, event: 'sell', actorUserId: actor.userId });
      await this.listings.releaseChannelLock(trx, so.listing_id);
      await this.tasks.closeOpen(trx, soId, ['sale_delivery', 'sale_balance_payment'], actor.userId);
      await this.outbox.add(trx, { aggregateType: 'sale_order', aggregateId: soId, eventType: 'sale.delivered', payload: { sale_order_id: soId, vehicle_id: so.vehicle_id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'sale_order.delivered', entityType: 'sale_order', entityId: soId, after: { ...input, cost_paise: totalCost }, meta });
    });
    return this.view(actor, soId);
  }

  async list(actor: Actor, status?: string): Promise<SaleOrderView[]> {
    if (!this.authz.hasAnywhere(actor, 'commerce.sale.manage') && !this.authz.hasAnywhere(actor, 'commerce.payment.record')) throw Errors.forbidden();
    let q = this.db.selectFrom('commerce.sale_orders').select('id');
    if (status) q = q.where('status', '=', status);
    const rows = await q.orderBy('created_at', 'desc').limit(100).execute();
    return Promise.all(rows.map((r) => this.view(actor, r.id)));
  }

  async view(actor: Actor, id: string): Promise<SaleOrderView> {
    const so = await this.db
      .selectFrom('commerce.sale_orders as s')
      .innerJoin('listing.listings as l', 'l.id', 's.listing_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 's.vehicle_id')
      .innerJoin('identity.users as u', 'u.id', 's.buyer_user_id')
      .select(['s.id', 's.so_number', 's.listing_id', 'l.title', 's.vehicle_id', 'v.registration_normalized', 'u.phone_e164', 's.agreed_price_paise', 's.addons_paise', 's.status', 's.delivered_at', 's.version', 's.buyer_user_id'])
      .where('s.id', '=', id)
      .executeTakeFirst();
    const staff = this.authz.hasAnywhere(actor, 'commerce.sale.manage') || this.authz.hasAnywhere(actor, 'commerce.payment.record');
    if (!so || (!staff && so.buyer_user_id !== actor.userId)) throw Errors.notFound('Sale order');
    const payments = await this.db
      .selectFrom('commerce.payments')
      .select(['id', 'purpose', 'provider', 'amount_paise', 'status', 'provider_payment_id'])
      .where('sale_order_id', '=', id)
      .orderBy('created_at')
      .execute();
    const paid = payments.filter((p) => p.status === 'captured').reduce((s, p) => s + Number(p.amount_paise), 0);
    const total = Number(so.agreed_price_paise) + Number(so.addons_paise);
    return {
      id: so.id,
      so_number: so.so_number,
      listing_id: so.listing_id,
      listing_title: so.title,
      vehicle_id: so.vehicle_id,
      registration: staff ? so.registration_normalized : null,
      buyer_user_id: so.buyer_user_id,
      buyer_phone_masked: maskPhone(so.phone_e164),
      agreed_price_paise: Number(so.agreed_price_paise),
      addons: await this.addons.items(this.db, so.id),
      addons_total_paise: Number(so.addons_paise),
      total_paise: total,
      paid_paise: paid,
      balance_paise: Math.max(0, total - paid),
      status: so.status,
      payments: payments.map((p) => ({ id: p.id, purpose: p.purpose, provider: p.provider, amount_paise: Number(p.amount_paise), status: p.status, reference: p.provider_payment_id })),
      delivered_at: so.delivered_at?.toISOString() ?? null,
      version: so.version,
    };
  }
}
