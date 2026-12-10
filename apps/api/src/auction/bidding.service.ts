import { Inject, Injectable } from '@nestjs/common';
import { applyAntiSniping, AUCTION_POLICY, bidRejection, buyingPowerCheck, dealerIneligibility, liveBidRejection, minimumNextBid, resolveProxyBids, type IncrementBand, type ProxyIn } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type Trx } from '../db/database';
import { dealerExposures, dealerFacts } from '../dealer/eligibility';
import type { Actor } from '../identity/actor';
import { AuditService } from '../platform/audit.service';
import { notifyAuction } from '../platform/auction-notify';
import { OutboxService } from '../platform/outbox.service';

/** Every bid endpoint needs an Idempotency-Key; checked once the dealer is known to be allowed to bid at all. */
function requireKey(key: string | undefined): void {
  if (!key) throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 400, 'A valid Idempotency-Key header is required');
}

/**
 * Bid placement for both formats. One transaction per bid: the auction row is locked (bids on one auction are
 * serialised), time comes from the database clock (clock_timestamp()), and everything a bid causes happens
 * inside it: the bid row, the outbid status, the anti-sniping extension, the outbox event.
 *
 * Sealed: a dealer's re-bid must beat their own bid by the minimum increment; nobody sees anyone else's amount.
 * Live: open ascending; a bid must reach current highest + the ladder increment; every invited dealer sees the
 * price (never who).
 */
@Injectable()
export class BiddingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async placeBid(actor: Actor, orgId: string, auctionId: string, amountPaise: number, idempotencyKey: string | undefined, meta: RequestMeta): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lockForBid(trx, auctionId, orgId);
      if (idempotencyKey) {
        const replay = await trx.selectFrom('auction.bids').select('id').where('auction_id', '=', auctionId).where('dealer_org_id', '=', orgId).where('idempotency_key', '=', idempotencyKey).executeTakeFirst();
        if (replay) return;
      }
      // Lateness is decided first, by the database clock, whatever else is wrong with the bid.
      const clock = new Date(a.now);
      if (!['scheduled', 'live'].includes(a.status) || clock < a.start_at) throw new AppError('AUCTION_NOT_LIVE', 409, 'Bidding has not started');
      if (clock >= a.end_at) throw new AppError('AUCTION_NOT_LIVE', 409, 'Bidding has closed');
      await this.checkDealer(trx, orgId, a.city_id, a.scope);
      // Live bids and auto-bids always carry a key. Sealed bids keep the older optional key (existing clients).
      if (a.format === 'live') requireKey(idempotencyKey);
      await this.checkBuyingPower(trx, orgId, auctionId, amountPaise);
      await this.checkRate(trx, orgId);

      const own = await trx.selectFrom('auction.bids').select(['id', 'amount_paise']).where('auction_id', '=', auctionId).where('dealer_org_id', '=', orgId).where('status', '=', 'active').executeTakeFirst();
      const now = new Date(a.now);
      if (a.format === 'sealed') {
        const rejection = bidRejection({
          now,
          startAt: a.start_at,
          endAt: a.end_at,
          status: a.status,
          startPricePaise: Number(a.start_price_paise),
          minIncrementPaise: Number(a.min_increment_paise),
          ownPreviousPaise: own ? Number(own.amount_paise) : null,
          amountPaise,
        });
        if (rejection) throw new AppError(rejection.code, rejection.code === 'AUCTION_NOT_LIVE' ? 409 : 422, rejection.message);
        if (own) await trx.updateTable('auction.bids').set({ status: 'outbid' }).where('id', '=', own.id).execute();
        const bid = await trx
          .insertInto('auction.bids')
          .values({ auction_id: auctionId, dealer_org_id: orgId, placed_by_user_id: actor.userId, amount_paise: amountPaise, idempotency_key: idempotencyKey ?? null })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.bid_placed', entityType: 'auction', entityId: auctionId, after: { bid_id: bid.id, amount_paise: amountPaise }, meta });
        return;
      }

      // ---- live
      const top = await this.topOf(trx, auctionId);
      const ladder = (a.increment_ladder as IncrementBand[] | null) ?? AUCTION_POLICY.incrementLadder;
      const rejection = liveBidRejection({ now, startAt: a.start_at, endAt: a.end_at, status: a.status, startPricePaise: Number(a.start_price_paise), currentHighPaise: top ? Number(top.amount_paise) : null, ladder, amountPaise });
      if (rejection) throw new AppError(rejection.code, rejection.code === 'AUCTION_NOT_LIVE' ? 409 : 422, rejection.message);
      if (top && top.dealer_org_id === orgId) throw new AppError('ALREADY_HIGHEST', 409, 'You already have the highest bid');
      // The manual bid is resolved against every auto-bid in this same transaction.
      await this.resolveAndApply(trx, a, now, { actor, manual: { orgId, amountPaise, idempotencyKey } }, meta);
    });
  }

  /** Sets, raises or lowers this dealer's private auto-bid maximum on a live auction. */
  async setProxy(actor: Actor, orgId: string, auctionId: string, maxPaise: number, idempotencyKey: string | undefined, meta: RequestMeta): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lockForBid(trx, auctionId, orgId);
      if (a.format !== 'live') throw Errors.validation('Auto-bid is for live auctions');
      await this.checkDealer(trx, orgId, a.city_id, a.scope);
      requireKey(idempotencyKey);
      const now = new Date(a.now);
      if (!['scheduled', 'live'].includes(a.status) || now < a.start_at || now >= a.end_at) throw new AppError('AUCTION_NOT_LIVE', 409, 'Bidding is not open');
      if (!Number.isSafeInteger(maxPaise) || maxPaise % AUCTION_POLICY.bidStepPaise !== 0) throw new AppError('BID_INVALID', 422, 'Your maximum must be in whole thousands of rupees');
      const ladder = (a.increment_ladder as IncrementBand[] | null) ?? AUCTION_POLICY.incrementLadder;
      const top = await this.topOf(trx, auctionId);
      const leading = !!top && top.dealer_org_id === orgId;
      const price = top ? Number(top.amount_paise) : null;
      // Raise freely; lower only above the current price. A challenger's maximum must at least reach the next bid.
      const floor = leading ? price! + 1 : minimumNextBid(Number(a.start_price_paise), price, ladder);
      if (maxPaise < floor) {
        throw new AppError('BID_TOO_LOW', 422, leading ? `Your maximum must be above the current price of ₹${(price! / 100).toLocaleString('en-IN')}` : `Your maximum must be at least ₹${(floor / 100).toLocaleString('en-IN')}`);
      }
      // The first step the auto-bid would take must fit the buying limit (later steps are capped by it).
      await this.checkBuyingPower(trx, orgId, auctionId, floor);
      const existing = await trx.selectFrom('auction.proxy_bids').select(['id', 'max_paise']).where('auction_id', '=', auctionId).where('dealer_org_id', '=', orgId).where('status', '=', 'active').forUpdate().executeTakeFirst();
      if (existing && Number(existing.max_paise) === maxPaise) return; // same maximum again: nothing changes, and the place in the queue is kept
      if (existing) await trx.updateTable('auction.proxy_bids').set({ status: 'cancelled', updated_at: sql<Date>`clock_timestamp()` }).where('id', '=', existing.id).execute();
      const row = await trx
        .insertInto('auction.proxy_bids')
        .values({ auction_id: auctionId, dealer_org_id: orgId, set_by_user_id: actor.userId, max_paise: maxPaise })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.record(trx, { actorUserId: actor.userId, action: existing ? 'auction.proxy_changed' : 'auction.proxy_set', entityType: 'auction', entityId: auctionId, after: { proxy_id: row.id, max_paise: maxPaise, previous_max_paise: existing ? Number(existing.max_paise) : null }, meta });
      await this.resolveAndApply(trx, a, now, { actor }, meta);
    });
  }

  /** Cancels the dealer's maximum while the auction is open. Their standing bid stays. */
  async cancelProxy(actor: Actor, orgId: string, auctionId: string, meta: RequestMeta): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lockForBid(trx, auctionId, orgId);
      const now = new Date(a.now);
      if (!['scheduled', 'live'].includes(a.status) || now >= a.end_at) throw new AppError('AUCTION_NOT_LIVE', 409, 'Bidding has closed');
      const r = await trx
        .updateTable('auction.proxy_bids')
        .set({ status: 'cancelled', updated_at: sql<Date>`clock_timestamp()` })
        .where('auction_id', '=', auctionId)
        .where('dealer_org_id', '=', orgId)
        .where('status', '=', 'active')
        .returning(['id', 'max_paise'])
        .executeTakeFirst();
      if (!r) return;
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.proxy_cancelled', entityType: 'auction', entityId: auctionId, after: { proxy_id: r.id, max_paise: Number(r.max_paise) }, meta });
    });
  }

  /**
   * The heart of live bidding: resolves an optional manual bid against every active auto-bid and writes the result
   * as real bids (source 'auto' for the steps the system takes), all in the caller's transaction with the auction
   * row locked. Then anti-sniping, exhausted maximums, outbox events.
   */
  private async resolveAndApply(
    trx: Trx,
    a: { id: string; start_price_paise: number; end_at: Date; hard_end_at: Date | null; extension_count: number; max_extensions: number; extension_seconds: number; increment_ladder: unknown },
    now: Date,
    t: { actor: Actor; manual?: { orgId: string; amountPaise: number; idempotencyKey?: string } },
    meta: RequestMeta,
  ): Promise<void> {
    const ladder = (a.increment_ladder as IncrementBand[] | null) ?? AUCTION_POLICY.incrementLadder;
    const top = await this.topOf(trx, a.id);
    const proxyRows = await trx.selectFrom('auction.proxy_bids').select(['id', 'seq', 'dealer_org_id', 'set_by_user_id', 'max_paise']).where('auction_id', '=', a.id).where('status', '=', 'active').execute();
    // Buying limit: an auto-bid never steps above what the dealer can still commit (deposit × multiplier − other exposure).
    const caps = await this.capsFor(trx, [...new Set(proxyRows.map((p) => p.dealer_org_id))], a.id);
    const proxies: ProxyIn[] = proxyRows.map((p) => ({ proxyId: p.id, dealerId: p.dealer_org_id, maxPaise: Number(p.max_paise), seq: Number(p.seq), capPaise: caps.get(p.dealer_org_id) }));
    const result = resolveProxyBids({
      startPricePaise: Number(a.start_price_paise),
      current: top ? { dealerId: top.dealer_org_id, amountPaise: Number(top.amount_paise) } : null,
      proxies,
      manual: t.manual ? { dealerId: t.manual.orgId, amountPaise: t.manual.amountPaise } : undefined,
      ladder,
    });
    const userOf = new Map(proxyRows.map((p) => [p.id, p.set_by_user_id]));
    const inserted: { id: string; orgId: string; amountPaise: number; source: 'manual' | 'auto' }[] = [];
    for (const b of result.bids) {
      await trx.updateTable('auction.bids').set({ status: 'outbid' }).where('auction_id', '=', a.id).where('dealer_org_id', '=', b.dealerId).where('status', '=', 'active').execute();
      const row = await trx
        .insertInto('auction.bids')
        .values({
          auction_id: a.id,
          dealer_org_id: b.dealerId,
          placed_by_user_id: b.source === 'manual' ? t.actor.userId : userOf.get(b.proxyId!)!,
          amount_paise: b.amountPaise,
          idempotency_key: b.source === 'manual' ? (t.manual?.idempotencyKey ?? null) : null,
          source: b.source,
          proxy_id: b.proxyId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      inserted.push({ id: row.id, orgId: b.dealerId, amountPaise: b.amountPaise, source: b.source });
    }
    const exhausted = proxyRows.filter((p) => result.exhaustedProxyIds.includes(p.id));
    if (exhausted.length) {
      await trx.updateTable('auction.proxy_bids').set({ status: 'exhausted', updated_at: sql<Date>`clock_timestamp()` }).where('id', 'in', exhausted.map((p) => p.id)).execute();
      for (const p of exhausted) {
        await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.proxy_exhausted', payload: { auction_id: a.id, dealer_org_id: p.dealer_org_id, max_paise: Number(p.max_paise) } });
      }
    }
    if (!inserted.length) return;

    // Anti-sniping: any valid bid (manual or automatic) in the last window extends the end, decided with the database clock.
    const snipe = applyAntiSniping({ now, endAt: a.end_at, hardEndAt: a.hard_end_at ?? a.end_at, extensionCount: a.extension_count, maxExtensions: a.max_extensions, extensionSeconds: a.extension_seconds });
    if (snipe.extended) await trx.updateTable('auction.auctions').set({ end_at: snipe.endAt, extension_count: snipe.extensionCount }).where('id', '=', a.id).execute();
    const leaderChanged = !!top && result.leader !== null && top.dealer_org_id !== result.leader.dealerId;
    await notifyAuction(trx, a.id, snipe.extended ? ['bid', 'extended'] : ['bid'], inserted.map((x) => x.id));
    await this.outbox.add(trx, {
      aggregateType: 'auction',
      aggregateId: a.id,
      eventType: 'auction.bid_placed',
      payload: { auction_id: a.id, bid_ids: inserted.map((b) => b.id), outbid_dealer_org_id: leaderChanged ? top!.dealer_org_id : null, extended: snipe.extended },
    });
    await this.audit.record(trx, {
      actorUserId: t.actor.userId,
      action: 'auction.bid_placed',
      entityType: 'auction',
      entityId: a.id,
      after: { bids: inserted.map((b) => ({ id: b.id, amount_paise: b.amountPaise, source: b.source })), extended: snipe.extended, end_at: snipe.endAt.toISOString() },
      meta,
    });
  }

  private async topOf(db: Db | Trx, auctionId: string) {
    return db.selectFrom('auction.bids').select(['dealer_org_id', 'amount_paise']).where('auction_id', '=', auctionId).where('status', '=', 'active').orderBy('amount_paise', 'desc').orderBy('placed_at').limit(1).executeTakeFirst();
  }

  // ---------------------------------------------------------------- shared checks
  /** Locks the auction row and confirms the dealer is invited. */
  private async lockForBid(trx: Trx, auctionId: string, orgId: string) {
    const a = await trx
      .selectFrom('auction.auctions')
      .select([
        'id',
        'format',
        'status',
        'start_at',
        'end_at',
        'hard_end_at',
        'extension_count',
        'max_extensions',
        'extension_seconds',
        'increment_ladder',
        'start_price_paise',
        'min_increment_paise',
        'city_id',
        'scope',
        sql<Date>`clock_timestamp()`.as('now'),
      ])
      .where('id', '=', auctionId)
      .forUpdate()
      .executeTakeFirst();
    const invited = a && (await trx.selectFrom('auction.auction_invitations').select('dealer_org_id').where('auction_id', '=', auctionId).where('dealer_org_id', '=', orgId).executeTakeFirst());
    if (!a || !invited) throw Errors.notFound('Auction');
    return a;
  }

  /** At bid time the dealer must still be active with a full deposit and no overdue invoices. */
  private async checkDealer(trx: Trx, orgId: string, cityId: string, scope: 'city' | 'pan_india') {
    const [f] = await dealerFacts(trx, [orgId]);
    const reasons = dealerIneligibility({ ...f!.facts, openAwards: 0 }, scope === 'pan_india' ? null : cityId);
    if (reasons.length) throw new AppError('DEALER_NOT_ELIGIBLE', 403, reasons.join('; '));
  }

  /** The sum of leading bids and unpaid awards (other auctions) plus this amount must stay within deposit × multiplier. */
  private async checkBuyingPower(trx: Trx, orgId: string, auctionId: string, amountPaise: number) {
    const [f] = await dealerFacts(trx, [orgId]);
    const exposure = (await dealerExposures(trx, [orgId], auctionId)).get(orgId) ?? 0;
    const power = buyingPowerCheck({ depositHeldPaise: f!.facts.depositHeldPaise, multiplier: f!.multiplier, otherExposurePaise: exposure, amountPaise });
    if (!power.ok) {
      throw new AppError('BUYING_LIMIT_EXCEEDED', 422, `${power.message}. Your buying limit is ₹${(power.limitPaise / 100).toLocaleString('en-IN')}; ₹${(power.availablePaise / 100).toLocaleString('en-IN')} is available for this car.`, {
        limit_paise: power.limitPaise,
        available_paise: power.availablePaise,
      });
    }
  }

  /** Per dealer: what they can still commit on this auction. */
  private async capsFor(trx: Trx, orgIds: string[], auctionId: string): Promise<Map<string, number>> {
    const [facts, exposures] = await Promise.all([dealerFacts(trx, orgIds), dealerExposures(trx, orgIds, auctionId)]);
    return new Map(facts.map((f) => [f.orgId, buyingPowerCheck({ depositHeldPaise: f.facts.depositHeldPaise, multiplier: f.multiplier, otherExposurePaise: exposures.get(f.orgId) ?? 0, amountPaise: 0 }).availablePaise]));
  }

  /** Per-dealer bid rate limit, from the database clock: a runaway client cannot flood an auction. */
  private async checkRate(trx: Trx, orgId: string) {
    const r = await trx
      .selectFrom('auction.bids')
      .select(sql<number>`count(*)::int`.as('n'))
      .where('dealer_org_id', '=', orgId)
      .where('source', '=', 'manual')
      .where('placed_at', '>', sql<Date>`clock_timestamp() - interval '1 minute'`)
      .executeTakeFirstOrThrow();
    if (Number(r.n) >= AUCTION_POLICY.bidRateLimitPerMinute) throw Errors.rateLimited(30);
  }
}
