import { Inject, Injectable } from '@nestjs/common';
import { applyAntiSniping, AUCTION_POLICY, bidRejection, dealerIneligibility, liveBidRejection, type IncrementBand } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type Trx } from '../db/database';
import { dealerFacts } from '../dealer/eligibility';
import type { Actor } from '../identity/actor';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';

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
      await this.checkDealer(trx, orgId, a.city_id, a.scope);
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
      const top = await trx
        .selectFrom('auction.bids')
        .select(['dealer_org_id', 'amount_paise'])
        .where('auction_id', '=', auctionId)
        .where('status', '=', 'active')
        .orderBy('amount_paise', 'desc')
        .orderBy('placed_at')
        .limit(1)
        .executeTakeFirst();
      const ladder = (a.increment_ladder as IncrementBand[] | null) ?? AUCTION_POLICY.incrementLadder;
      const rejection = liveBidRejection({ now, startAt: a.start_at, endAt: a.end_at, status: a.status, startPricePaise: Number(a.start_price_paise), currentHighPaise: top ? Number(top.amount_paise) : null, ladder, amountPaise });
      if (rejection) throw new AppError(rejection.code, rejection.code === 'AUCTION_NOT_LIVE' ? 409 : 422, rejection.message);
      if (top && top.dealer_org_id === orgId) throw new AppError('ALREADY_HIGHEST', 409, 'You already have the highest bid');
      if (own) await trx.updateTable('auction.bids').set({ status: 'outbid' }).where('id', '=', own.id).execute();
      const bid = await trx
        .insertInto('auction.bids')
        .values({ auction_id: auctionId, dealer_org_id: orgId, placed_by_user_id: actor.userId, amount_paise: amountPaise, idempotency_key: idempotencyKey ?? null })
        .returning('id')
        .executeTakeFirstOrThrow();

      // Anti-sniping, decided with the database clock inside this transaction.
      const snipe = applyAntiSniping({ now, endAt: a.end_at, hardEndAt: a.hard_end_at ?? a.end_at, extensionCount: a.extension_count, maxExtensions: a.max_extensions, extensionSeconds: a.extension_seconds });
      if (snipe.extended) {
        await trx.updateTable('auction.auctions').set({ end_at: snipe.endAt, extension_count: snipe.extensionCount }).where('id', '=', auctionId).execute();
      }
      await this.outbox.add(trx, {
        aggregateType: 'auction',
        aggregateId: auctionId,
        eventType: 'auction.bid_placed',
        payload: { auction_id: auctionId, bid_id: bid.id, outbid_dealer_org_id: top ? top.dealer_org_id : null, extended: snipe.extended },
      });
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'auction.bid_placed',
        entityType: 'auction',
        entityId: auctionId,
        after: { bid_id: bid.id, amount_paise: amountPaise, extended: snipe.extended, end_at: snipe.endAt.toISOString() },
        meta,
      });
    });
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
