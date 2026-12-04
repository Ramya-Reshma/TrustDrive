import { Inject, Injectable } from '@nestjs/common';
import type { AddonItemView, AddonOfferView, AddonProductView } from '@trust-drive/contracts';
import { addonChangeBlocker, addonIneligibility, coverEnds } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';

/**
 * Buyer add-ons (ADR 0014). A catalog managed by pricing; buyers or staff add them to a sale order while it
 * waits for payment (the balance includes them); on delivery each gets a certificate and cover dates, revenue
 * goes to 4300 and the partner's charge is booked as a vendor payable (Dr 5600 / Cr 2300).
 */
@Injectable()
export class AddonsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- catalog
  async products(actor: Actor): Promise<AddonProductView[]> {
    this.authz.require(actor, 'addon.manage');
    const rows = await this.db.selectFrom('commerce.addon_products').selectAll().orderBy('kind').orderBy('price_paise').execute();
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      kind: r.kind,
      name: r.name,
      description: r.description,
      price_paise: Number(r.price_paise),
      cost_paise: Number(r.cost_paise),
      provider_name: r.provider_name,
      term_months: r.term_months,
      max_vehicle_age_years: r.max_vehicle_age_years,
      max_km: r.max_km,
      active: r.active,
      version: r.version,
    }));
  }

  async updateProduct(actor: Actor, id: string, input: { version: number; price_paise?: number; cost_paise?: number; active?: boolean; description?: string }, meta: RequestMeta): Promise<AddonProductView[]> {
    this.authz.require(actor, 'addon.manage');
    await this.db.transaction().execute(async (trx) => {
      const p = await trx.selectFrom('commerce.addon_products').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p) throw Errors.notFound('Add-on');
      if (p.version !== input.version) throw Errors.versionConflict(p.version);
      const price = input.price_paise ?? Number(p.price_paise);
      const cost = input.cost_paise ?? Number(p.cost_paise);
      if (cost >= price) throw Errors.validation('The partner cost must be below the price');
      await trx
        .updateTable('commerce.addon_products')
        .set({ price_paise: price, cost_paise: cost, active: input.active ?? p.active, description: input.description ?? p.description, updated_by: actor.userId, updated_at: new Date(), version: sql`version + 1` })
        .where('id', '=', id)
        .execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'addon.updated', entityType: 'addon', entityId: id, before: { price_paise: p.price_paise, cost_paise: p.cost_paise, active: p.active }, after: input, meta });
    });
    return this.products(actor);
  }

  /** What can be bought with this car (shown on the car page and the reservation). */
  async offersForVehicle(vehicleId: string, db: DbOrTrx = this.db): Promise<AddonOfferView[]> {
    const v = await db
      .selectFrom('vehicle.vehicles as v')
      .select(['v.mfg_year', sql<number | null>`(select km from vehicle.vehicle_odometer_readings o where o.vehicle_id = v.id order by recorded_at desc limit 1)`.as('km')])
      .where('v.id', '=', vehicleId)
      .executeTakeFirst();
    const rows = await db.selectFrom('commerce.addon_products').selectAll().where('active', '=', true).orderBy('kind').orderBy('price_paise').execute();
    const now = new Date();
    return rows.map((r) => {
      const reasons = addonIneligibility({ active: r.active, maxVehicleAgeYears: r.max_vehicle_age_years, maxKm: r.max_km }, { mfgYear: v?.mfg_year ?? null, km: v?.km === null || v?.km === undefined ? null : Number(v.km), now });
      return { id: r.id, kind: r.kind, name: r.name, description: r.description, price_paise: Number(r.price_paise), term_months: r.term_months, provider_name: r.provider_name, eligible: reasons.length === 0, reasons };
    });
  }

  async offersForListing(listingId: string): Promise<AddonOfferView[]> {
    const l = await this.db.selectFrom('listing.listings').select(['vehicle_id', 'channel', 'status']).where('id', '=', listingId).executeTakeFirst();
    if (!l || l.channel !== 'retail' || l.status === 'draft') throw Errors.notFound('Car');
    return this.offersForVehicle(l.vehicle_id);
  }

  // ---------------------------------------------------------------- on a sale order
  private async lockOrder(trx: Trx, actor: Actor, soId: string) {
    const so = await trx.selectFrom('commerce.sale_orders').selectAll().where('id', '=', soId).forUpdate().executeTakeFirst();
    const staff = this.authz.hasAnywhere(actor, 'commerce.sale.manage');
    if (!so || (!staff && so.buyer_user_id !== actor.userId)) throw Errors.notFound('Sale order');
    return so;
  }

  private async paid(trx: Trx, soId: string): Promise<number> {
    const r = await trx
      .selectFrom('commerce.payments')
      .select(sql<number>`coalesce(sum(amount_paise), 0)::bigint`.as('paid'))
      .where('sale_order_id', '=', soId)
      .where('status', '=', 'captured')
      .executeTakeFirstOrThrow();
    return Number(r.paid);
  }

  async add(actor: Actor, soId: string, addonId: string, meta: RequestMeta): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const so = await this.lockOrder(trx, actor, soId);
      const offer = (await this.offersForVehicle(so.vehicle_id, trx)).find((o) => o.id === addonId);
      if (!offer) throw Errors.notFound('Add-on');
      if (!offer.eligible) throw Errors.validation(`${offer.name}: ${offer.reasons.join('; ')}`);
      const p = await trx.selectFrom('commerce.addon_products').select(['kind', 'name', 'price_paise', 'cost_paise', 'provider_name', 'term_months']).where('id', '=', addonId).executeTakeFirstOrThrow();
      const newTotal = Number(so.agreed_price_paise) + Number(so.addons_paise) + Number(p.price_paise);
      const blocker = addonChangeBlocker({ status: so.status, paidPaise: await this.paid(trx, soId), newTotalPaise: newTotal });
      if (blocker) throw new AppError('INVALID_TRANSITION', 409, blocker);
      try {
        await trx
          .insertInto('commerce.sale_order_items')
          .values({ sale_order_id: soId, addon_id: addonId, kind: p.kind, name: p.name, price_paise: p.price_paise, cost_paise: p.cost_paise, provider_name: p.provider_name, term_months: p.term_months, added_by: actor.userId })
          .execute();
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.validation(`${p.name} is already on this order`);
        throw err;
      }
      await trx.updateTable('commerce.sale_orders').set({ addons_paise: sql`addons_paise + ${p.price_paise}`, version: sql`version + 1` }).where('id', '=', soId).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'sale_order.addon_added', entityType: 'sale_order', entityId: soId, after: { addon_id: addonId, price_paise: p.price_paise }, meta });
    });
  }

  async remove(actor: Actor, soId: string, itemId: string, meta: RequestMeta): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const so = await this.lockOrder(trx, actor, soId);
      const item = await trx.selectFrom('commerce.sale_order_items').select(['id', 'price_paise', 'status']).where('id', '=', itemId).where('sale_order_id', '=', soId).executeTakeFirst();
      if (!item || item.status !== 'active') throw Errors.notFound('Add-on');
      const newTotal = Number(so.agreed_price_paise) + Number(so.addons_paise) - Number(item.price_paise);
      const blocker = addonChangeBlocker({ status: so.status, paidPaise: await this.paid(trx, soId), newTotalPaise: newTotal });
      if (blocker) throw new AppError('INVALID_TRANSITION', 409, blocker);
      await trx.updateTable('commerce.sale_order_items').set({ status: 'removed', removed_by: actor.userId, removed_at: new Date() }).where('id', '=', itemId).execute();
      await trx.updateTable('commerce.sale_orders').set({ addons_paise: sql`addons_paise - ${item.price_paise}`, version: sql`version + 1` }).where('id', '=', soId).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'sale_order.addon_removed', entityType: 'sale_order', entityId: soId, after: { item_id: itemId }, meta });
    });
  }

  async items(db: DbOrTrx, soId: string): Promise<AddonItemView[]> {
    const rows = await db.selectFrom('commerce.sale_order_items').selectAll().where('sale_order_id', '=', soId).where('status', '=', 'active').orderBy('created_at').execute();
    return rows.map((r) => ({
      id: r.id,
      addon_id: r.addon_id,
      kind: r.kind,
      name: r.name,
      price_paise: Number(r.price_paise),
      term_months: r.term_months,
      provider_name: r.provider_name,
      certificate_number: r.certificate_number,
      starts_on: r.starts_on ? ymd(r.starts_on) : null,
      ends_on: r.ends_on ? ymd(r.ends_on) : null,
    }));
  }

  /** Inside the delivery transaction: certificates, cover dates, revenue and the partner's charge. */
  async onDelivered(trx: Trx, so: { id: string; so_number: string; vehicle_id: string; buyer_party_id: string }, at: Date, actorUserId: string): Promise<void> {
    const items = await trx.selectFrom('commerce.sale_order_items').selectAll().where('sale_order_id', '=', so.id).where('status', '=', 'active').execute();
    if (!items.length) return;
    for (const it of items) {
      const n = (await sql<{ n: string }>`select platform.next_number('ADN') as n`.execute(trx)).rows[0]!.n;
      await trx
        .updateTable('commerce.sale_order_items')
        .set({ certificate_number: n, starts_on: utcYmd(istDate(at)), ends_on: utcYmd(coverEnds(istDate(at), it.term_months)) })
        .where('id', '=', it.id)
        .execute();
    }
    const revenue = items.reduce((s, i) => s + Number(i.price_paise), 0);
    const tag = { vehicleId: so.vehicle_id, partyId: so.buyer_party_id };
    await this.ledger.post(trx, {
      entryType: 'addon_sale',
      sourceType: 'sale_order',
      sourceId: so.id,
      idempotencyKey: `sale.addons:${so.id}`,
      description: `Sale ${so.so_number}: add-ons (${items.map((i) => i.name).join(', ')})`,
      postedBy: actorUserId,
      lines: [
        { account: '2100', debit: revenue, ...tag },
        { account: '4300', credit: revenue, ...tag },
      ],
    });
    const costs = items.filter((i) => Number(i.cost_paise) > 0);
    if (costs.length) {
      const cost = costs.reduce((s, i) => s + Number(i.cost_paise), 0);
      await this.ledger.post(trx, {
        entryType: 'addon_cost',
        sourceType: 'sale_order',
        sourceId: so.id,
        idempotencyKey: `sale.addon_cost:${so.id}`,
        description: `Sale ${so.so_number}: partner charges for add-ons`,
        postedBy: actorUserId,
        lines: [
          { account: '5600', debit: cost, vehicleId: so.vehicle_id, memo: costs.map((i) => i.provider_name).join(', ') },
          ...costs.map((i) => ({ account: '2300', credit: Number(i.cost_paise), vehicleId: so.vehicle_id, memo: `${i.provider_name}: ${i.name}` })),
        ],
      });
    }
  }
}

/**
 * Calendar date as YYYY-MM-DD. Strings pass through; Dates read from a Postgres `date` column arrive as local
 * midnight, so their local parts are the date (toISOString would shift them a day back in India).
 */
function ymd(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The date in India of an instant (cover starts on the Indian calendar day of delivery). */
function istDate(at: Date): Date {
  const ist = new Date(at.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
}
const utcYmd = (d: Date) => d.toISOString().slice(0, 10);
