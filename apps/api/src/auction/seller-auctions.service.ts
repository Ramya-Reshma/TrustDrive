import { Inject, Injectable } from '@nestjs/common';
import type { OtpRequestResult, SellerAuctionView } from '@trust-drive/contracts';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { OtpService } from '../identity/otp.service';
import { Observable } from 'rxjs';
import { AuctionCore } from './auction-core.service';
import { AuctionEventsService } from './auction-events.service';
import { NegotiationService } from './negotiation.service';

/** Route 2 seller: sees the top bid (never the dealer) and accepts with a step-up OTP. */
@Injectable()
export class SellerAuctionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly otp: OtpService,
    private readonly core: AuctionCore,
    private readonly events: AuctionEventsService,
    private readonly negotiations: NegotiationService,
  ) {}

  private async sellerAuction(actor: Actor, id: string) {
    const a = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('acquisition.acquisition_cases as c', 'c.id', 'a.case_id')
      .innerJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .select(['a.id', 'a.auction_number', 'a.format', 'a.status', 'a.end_at', 'a.decision_deadline', 'a.reserve_price_paise', 'p.user_id', 'v.registration_normalized'])
      .where('a.id', '=', id)
      .executeTakeFirst();
    if (!a || a.user_id !== actor.userId || a.status === 'draft') throw Errors.notFound('Auction');
    return a;
  }

  async sellerView(actor: Actor, id: string): Promise<SellerAuctionView> {
    const a = await this.sellerAuction(actor, id);
    const [count, top, result] = await Promise.all([
      this.db.selectFrom('auction.bids').select(sql<number>`count(distinct dealer_org_id)::int`.as('n')).where('auction_id', '=', id).executeTakeFirstOrThrow(),
      this.core.topBid(this.db, id),
      this.db.selectFrom('auction.auction_results').select(['amount_paise', 'status']).where('auction_id', '=', id).where('status', '<>', 'defaulted').executeTakeFirst(),
    ]);
    // Sealed: nothing until bidding closes. Live: the price and the number of bids, in real time, never a dealer.
    const live = a.format === 'live';
    const showTop = ['awaiting_seller', 'negotiation', 'awarded', 'completed'].includes(a.status) || (live && ['scheduled', 'live'].includes(a.status));
    const topAmount = showTop && top ? Number(top.amount_paise) : null;
    const closedForBids = !['scheduled', 'live'].includes(a.status);
    const bidCount = await this.db.selectFrom('auction.bids').select(sql<number>`count(*)::int`.as('n')).where('auction_id', '=', id).where('status', '<>', 'void').executeTakeFirstOrThrow();
    const now = await sql<{ t: Date }>`select clock_timestamp() as t`.execute(this.db);
    return {
      id: a.id,
      auction_number: a.auction_number,
      format: a.format,
      registration: a.registration_normalized,
      status: a.status,
      end_at: a.end_at.toISOString(),
      decision_deadline: a.decision_deadline.toISOString(),
      bids_received: live || closedForBids ? Number(count.n) : 0,
      bid_count: live ? Number(bidCount.n) : null,
      negotiating: a.status === 'negotiation',
      message: a.status === 'negotiation' ? 'We are negotiating a better price for you.' : null,
      top_bid_paise: result ? Number(result.amount_paise) : topAmount,
      server_time: new Date(now.rows[0]!.t).toISOString(),
      below_reserve: topAmount !== null && a.reserve_price_paise !== null && topAmount < Number(a.reserve_price_paise),
      result: result ? { amount_paise: Number(result.amount_paise), status: result.status } : null,
    };
  }

  /** The seller watches their own auction: price and number of bids as they happen, never a dealer. */
  async stream(actor: Actor, id: string): Promise<Observable<{ data: unknown }>> {
    await this.sellerAuction(actor, id);
    return this.events.stream('seller', [id]);
  }

  async sellerList(actor: Actor): Promise<SellerAuctionView[]> {
    const rows = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('acquisition.acquisition_cases as c', 'c.id', 'a.case_id')
      .innerJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .select('a.id')
      .where('p.user_id', '=', actor.userId)
      .where('a.status', '<>', 'draft')
      .orderBy('a.created_at', 'desc')
      .limit(20)
      .execute();
    return Promise.all(rows.map((r) => this.sellerView(actor, r.id)));
  }

  async requestDecisionCode(actor: Actor, id: string, meta: RequestMeta): Promise<OtpRequestResult> {
    const a = await this.sellerAuction(actor, id);
    if (a.status !== 'awaiting_seller') throw Errors.invalidTransition(a.status, 'award');
    return this.otp.requestAction(actor.userId, `auction.accept:${id}`, meta);
  }

  /** Seller accepts the top bid with a step-up OTP bound to this auction, before the decision deadline (DB time). */
  async sellerAccept(actor: Actor, id: string, confirmation: { challenge_id: string; code: string }, meta: RequestMeta): Promise<SellerAuctionView> {
    await this.sellerAuction(actor, id);
    await this.otp.verifyAction(actor.userId, `auction.accept:${id}`, confirmation.challenge_id, confirmation.code);
    const error = await this.db.transaction().execute(async (trx) => {
      const a = await this.core.lock(trx, id);
      const [{ late }] = (await sql<{ late: boolean }>`select ${a.decision_deadline}::timestamptz <= now() as late`.execute(trx)).rows as [{ late: boolean }];
      const asked = a.status === 'awaiting_seller' ? await this.negotiations.askedOf(trx, id) : null;
      if (a.status === 'awaiting_seller' && late) {
        if (asked) await this.negotiations.sellerDeclined(trx, a, asked, null, 'seller_no_answer');
        else await this.core.endWithoutSale(trx, a, 'decision_expired', null, 'Seller decision window passed');
        return new AppError('OFFER_EXPIRED', 410, 'The decision window has passed. Our team will contact you.');
      }
      // A price negotiated below the target still needs a second staff member before it becomes a sale.
      if (asked) await this.negotiations.sellerAccepted(trx, a, asked, actor.userId);
      else await this.core.decide(trx, a, true, actor.userId, meta);
      return null;
    });
    if (error) throw error;
    return this.sellerView(actor, id);
  }

  async sellerReject(actor: Actor, id: string, meta: RequestMeta): Promise<SellerAuctionView> {
    await this.sellerAuction(actor, id);
    await this.db.transaction().execute(async (trx) => {
      const a = await this.core.lock(trx, id);
      const asked = a.status === 'awaiting_seller' ? await this.negotiations.askedOf(trx, id) : null;
      if (asked) await this.negotiations.sellerDeclined(trx, a, asked, actor.userId, 'seller_declined');
      else await this.core.decide(trx, a, false, actor.userId, meta);
    });
    return this.sellerView(actor, id);
  }}
