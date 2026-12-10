import { Inject, Injectable } from '@nestjs/common';
import type { AuctionResultView } from '@trust-drive/contracts';
import { auctionMachine, commissionFor, inventoryUnitMachine, type AuctionEvent, type CommissionRule } from '@trust-drive/domain';
import { RoutingService } from '../acquisition/routing.service';
import { Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type DbOrTrx, type Trx } from '../db/database';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';

export type AuctionRow = {
  id: string;
  auction_number: string;
  status: string;
  vehicle_id: string;
  case_id: string | null;
  inventory_unit_id: string | null;
  route_decision_id: string | null;
  city_id: string;
  start_price_paise: number;
  reserve_price_paise: number | null;
  min_increment_paise: number;
  start_at: Date;
  end_at: Date;
  decision_deadline: Date;
  confirm_hours: number;
  commission_rule_id: string;
  version: number;
};

/**
 * Shared auction internals used by the ops, dealer and seller services: row locking, the top bid,
 * the award decision and the no-sale path. No HTTP-facing permission checks live here.
 */
@Injectable()
export class AuctionCore {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly transitions: TransitionService,
    private readonly routing: RoutingService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /** Award the top bid (or end without a sale). Premium is calculated now from the auction's rule and snapshotted. */
  async decide(trx: Trx, a: AuctionRow, accept: boolean, decidedBy: string, meta: RequestMeta) {
    if (a.status !== 'awaiting_seller') throw Errors.invalidTransition(a.status, accept ? 'award' : 'seller_reject');
    if (!accept) {
      await this.endWithoutSale(trx, a, 'seller_reject', decidedBy, 'Seller rejected the top bid');
      await this.audit.record(trx, { actorUserId: decidedBy, action: 'auction.seller_rejected', entityType: 'auction', entityId: a.id, meta });
      return;
    }
    const top = await this.topBid(trx, a.id);
    if (!top) throw Errors.invalidTransition(a.status, 'award');
    const rule = await trx.selectFrom('finance.commission_rules').selectAll().where('id', '=', a.commission_rule_id).executeTakeFirstOrThrow();
    const commissionRule: CommissionRule = {
      id: rule.id,
      code: rule.code,
      version: rule.version,
      basis: rule.basis,
      slabs: rule.slabs as CommissionRule['slabs'],
      rate_bps: rule.rate_bps,
      flat_paise: rule.flat_paise === null ? null : Number(rule.flat_paise),
      min_paise: rule.min_paise === null ? null : Number(rule.min_paise),
      max_paise: rule.max_paise === null ? null : Number(rule.max_paise),
      gst_rate_bps: rule.gst_rate_bps,
    };
    const amount = Number(top.amount_paise);
    const premium = commissionFor(commissionRule, amount);
    const result = await trx
      .insertInto('auction.auction_results')
      .values({
        auction_id: a.id,
        winning_bid_id: top.id,
        dealer_org_id: top.dealer_org_id,
        amount_paise: amount,
        below_reserve: a.reserve_price_paise !== null && amount < Number(a.reserve_price_paise),
        seller_decided_by: decidedBy,
        confirm_deadline: new Date(Date.now() + a.confirm_hours * 3_600_000),
        buyer_premium_paise: premium,
        rule_snapshot: JSON.stringify(commissionRule),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.updateTable('auction.bids').set({ status: 'won' }).where('id', '=', top.id).execute();
    await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'award', actorUserId: decidedBy, metadata: { result_id: result.id } });
    await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.awarded', payload: { auction_id: a.id, result_id: result.id, dealer_org_id: top.dealer_org_id } });
    await this.audit.record(trx, { actorUserId: decidedBy, action: 'auction.awarded', entityType: 'auction', entityId: a.id, after: { amount_paise: amount, buyer_premium_paise: premium }, meta });
  }

  async resultView(db: DbOrTrx, auctionId: string): Promise<AuctionResultView | null> {
    const r = await db
      .selectFrom('auction.auction_results as r')
      .innerJoin('identity.organisations as o', 'o.id', 'r.dealer_org_id')
      .select(['r.id', 'o.trade_name', 'o.legal_name', 'r.amount_paise', 'r.below_reserve', 'r.status', 'r.buyer_premium_paise', 'r.confirm_deadline', 'r.dealer_confirmed_at', 'r.completed_at'])
      .where('r.auction_id', '=', auctionId)
      .orderBy('r.created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!r) return null;
    return {
      id: r.id,
      dealer: r.trade_name ?? r.legal_name,
      amount_paise: Number(r.amount_paise),
      below_reserve: r.below_reserve,
      status: r.status,
      buyer_premium_paise: Number(r.buyer_premium_paise),
      confirm_deadline: r.confirm_deadline.toISOString(),
      dealer_confirmed_at: r.dealer_confirmed_at?.toISOString() ?? null,
      completed_at: r.completed_at?.toISOString() ?? null,
    };
  }

  async lock(trx: Trx, id: string): Promise<AuctionRow> {
    const a = await trx
      .selectFrom('auction.auctions')
      .select([
        'id',
        'auction_number',
        'status',
        'vehicle_id',
        'case_id',
        'inventory_unit_id',
        'route_decision_id',
        'city_id',
        'start_price_paise',
        'reserve_price_paise',
        'min_increment_paise',
        'start_at',
        'end_at',
        'decision_deadline',
        'confirm_hours',
        'commission_rule_id',
        'version',
      ])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!a) throw Errors.notFound('Auction');
    return a;
  }

  /** Highest current bid (earliest wins a tie). */
  async topBid(db: DbOrTrx, auctionId: string) {
    return db
      .selectFrom('auction.bids')
      .select(['id', 'dealer_org_id', 'amount_paise'])
      .where('auction_id', '=', auctionId)
      .where('status', '=', 'active')
      .orderBy('amount_paise', 'desc')
      .orderBy('placed_at')
      .limit(1)
      .executeTakeFirst();
  }

  async endWithoutSale(trx: Trx, a: AuctionRow, event: AuctionEvent, actorUserId: string | null, reason: string) {
    await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event, actorUserId, reason });
    await this.finishNoSale(trx, a, actorUserId, reason);
  }

  /** No sale: bids lost, channel freed, stock back to ready, the seller's case returns to route decision. */
  async finishNoSale(trx: Trx, a: AuctionRow, actorUserId: string | null, reason: string) {
    await trx.updateTable('auction.bids').set({ status: 'lost' }).where('auction_id', '=', a.id).where('status', '=', 'active').execute();
    await this.releaseVehicle(trx, a, actorUserId);
    if (a.case_id) {
      const c = await trx.selectFrom('acquisition.acquisition_cases').select('status').where('id', '=', a.case_id).forUpdate().executeTakeFirstOrThrow();
      if (c.status === 'route_active') await this.routing.endActiveRoute(trx, actorUserId, a.case_id, c.status, 'failed', `Auction ${a.auction_number}: ${reason}`);
    }
    await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.no_sale', payload: { auction_id: a.id, reason } });
  }

  async releaseVehicle(trx: Trx, a: AuctionRow, actorUserId: string | null) {
    await this.releaseLock(trx, a.id);
    if (a.inventory_unit_id) {
      const u = await trx.selectFrom('inventory.inventory_units').select('status').where('id', '=', a.inventory_unit_id).executeTakeFirstOrThrow();
      if (u.status === 'in_auction') {
        await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: a.inventory_unit_id, event: 'auction_ended', actorUserId });
      }
    }
  }

  async releaseLock(trx: Trx, auctionId: string) {
    await trx.updateTable('vehicle.vehicle_channel_locks').set({ released_at: new Date() }).where('holder_type', '=', 'auction').where('holder_id', '=', auctionId).where('released_at', 'is', null).execute();
  }}
