import { Inject, Injectable } from '@nestjs/common';
import type { AuctionResultView } from '@trust-drive/contracts';
import { auctionMachine, commissionFor, inventoryUnitMachine, type AuctionEvent, type AuctionFacts, type CommissionRule, type IncrementBand } from '@trust-drive/domain';
import { sql } from 'kysely';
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
  format: 'live' | 'sealed';
  scope: 'city' | 'pan_india';
  hard_end_at: Date | null;
  extension_count: number;
  max_extensions: number;
  extension_seconds: number;
  increment_ladder: unknown;
  attempt_number: number;
  run_id: string | null;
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
    await this.awardBid(trx, a, { bidId: top.id, dealerOrgId: top.dealer_org_id, amountPaise: Number(top.amount_paise) }, decidedBy, meta, false);
  }

  /**
   * Awards a bid to its dealer at `amountPaise` (the bid itself, or a negotiated price). The premium is calculated now
   * from the auction's snapshotted rule. Allowed from awaiting_seller or negotiation.
   */
  async awardBid(trx: Trx, a: AuctionRow, win: { bidId: string; dealerOrgId: string; amountPaise: number }, decidedBy: string, meta: RequestMeta, viaNegotiation: boolean) {
    if (a.status !== 'awaiting_seller' && a.status !== 'negotiation') throw Errors.invalidTransition(a.status, 'award');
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
    const amount = win.amountPaise;
    const premium = commissionFor(commissionRule, amount);
    const result = await trx
      .insertInto('auction.auction_results')
      .values({
        auction_id: a.id,
        winning_bid_id: win.bidId,
        dealer_org_id: win.dealerOrgId,
        via_negotiation: viaNegotiation,
        amount_paise: amount,
        below_reserve: a.reserve_price_paise !== null && amount < Number(a.reserve_price_paise),
        seller_decided_by: decidedBy,
        confirm_deadline: new Date(Date.now() + a.confirm_hours * 3_600_000),
        buyer_premium_paise: premium,
        rule_snapshot: JSON.stringify(commissionRule),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.updateTable('auction.bids').set({ status: 'won' }).where('id', '=', win.bidId).execute();
    if (a.format === 'live') {
      // Live auctions continue as a post-win journey: confirm → PDI → payment → delivery → RTO (ADR 0017).
      await trx
        .insertInto('auction.post_win')
        .values({ result_id: result.id, auction_id: a.id, dealer_org_id: win.dealerOrgId, confirm_deadline: new Date(Date.now() + a.confirm_hours * 3_600_000), final_price_paise: amount, original_price_paise: amount, buyer_premium_paise: premium })
        .execute();
    }
    await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'award', actorUserId: decidedBy, metadata: { result_id: result.id } });
    await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.awarded', payload: { auction_id: a.id, result_id: result.id, dealer_org_id: win.dealerOrgId } });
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
        'format',
        'scope',
        'hard_end_at',
        'extension_count',
        'max_extensions',
        'extension_seconds',
        'increment_ladder',
        'attempt_number',
        'run_id',
      ])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!a) throw Errors.notFound('Auction');
    return a;
  }

  /**
   * Everything known about an auction's bidding right now (top bid with its dealer, counts, database time).
   * Never returned as is: callers pass it through dealerViewOfAuction (dealers) or pick fields (seller, staff).
   */
  async facts(db: DbOrTrx, auctionId: string): Promise<AuctionFacts & { reservePaise: number | null; hardEndAt: Date | null }> {
    const a = await db
      .selectFrom('auction.auctions')
      .select(['format', 'status', 'start_price_paise', 'min_increment_paise', 'increment_ladder', 'end_at', 'hard_end_at', 'extension_count', 'reserve_price_paise', sql<Date>`clock_timestamp()`.as('now')])
      .where('id', '=', auctionId)
      .executeTakeFirstOrThrow();
    const [top, counts] = await Promise.all([
      this.topBid(db, auctionId),
      db
        .selectFrom('auction.bids')
        .select([sql<number>`count(*)::int`.as('bids'), sql<number>`count(distinct dealer_org_id)::int`.as('bidders')])
        .where('auction_id', '=', auctionId)
        .where('status', '<>', 'void')
        .executeTakeFirstOrThrow(),
    ]);
    return {
      format: a.format,
      status: a.status,
      startPricePaise: Number(a.start_price_paise),
      minIncrementPaise: Number(a.min_increment_paise),
      ladder: (a.increment_ladder as IncrementBand[] | null) ?? null,
      endAt: a.end_at,
      hardEndAt: a.hard_end_at,
      extensionCount: a.extension_count,
      top: top ? { dealerId: top.dealer_org_id, amountPaise: Number(top.amount_paise) } : null,
      bidCount: Number(counts.bids),
      bidderCount: Number(counts.bidders),
      serverTime: new Date(a.now),
      reservePaise: a.reserve_price_paise === null ? null : Number(a.reserve_price_paise),
    };
  }

  /** This dealer's current bid and private auto-bid maximum (active, or the last one if it was used up) on an auction. */
  async mine(db: DbOrTrx, auctionId: string, orgId: string): Promise<{ myBidPaise: number | null; myMaxPaise: number | null }> {
    const [bid, proxy] = await Promise.all([
      db.selectFrom('auction.bids').select('amount_paise').where('auction_id', '=', auctionId).where('dealer_org_id', '=', orgId).where('status', 'in', ['active', 'won']).executeTakeFirst(),
      db.selectFrom('auction.proxy_bids').select('max_paise').where('auction_id', '=', auctionId).where('dealer_org_id', '=', orgId).where('status', 'in', ['active', 'exhausted']).orderBy('seq', 'desc').limit(1).executeTakeFirst(),
    ]);
    return { myBidPaise: bid ? Number(bid.amount_paise) : null, myMaxPaise: proxy ? Number(proxy.max_paise) : null };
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
