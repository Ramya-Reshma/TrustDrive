import { policyFor } from '../common/category-policy';
import { Inject, Injectable } from '@nestjs/common';
import type { AuctionOpsView, RelaunchSuggestionView } from '@trust-drive/contracts';
import { AUCTION_POLICY, canRelaunch, suggestRelaunchPrice } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuctionsService } from './auctions.service';

/**
 * Re-auction (ADR 0017). Dealers buy only at auction, so a car that did not sell goes back into another auction:
 * a suggested start price (the last top bid, or the previous start less 5%), at most 3 attempts in a chain. A seller's
 * car is also offered the other routes through the existing route decision (Trust Drive buys, or an owner listing),
 * never a trade listing. Trust Drive stock can only be re-auctioned.
 */
@Injectable()
export class RelaunchService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly auctions: AuctionsService,
  ) {}

  async suggestion(actor: Actor, auctionId: string): Promise<RelaunchSuggestionView> {
    this.authz.require(actor, 'auction.manage');
    const a = await this.db.selectFrom('auction.auctions').select(['id', 'status', 'case_id', 'vehicle_id', 'attempt_number', 'start_price_paise']).where('id', '=', auctionId).executeTakeFirst();
    if (!a) throw Errors.notFound('Auction');
    const top = await this.db.selectFrom('auction.bids').select(sql<string | null>`max(amount_paise)::text`.as('top')).where('auction_id', '=', auctionId).where('status', '<>', 'void').executeTakeFirstOrThrow();
    const lastTop = top.top === null ? null : Number(top.top);
    const taken = await this.db.selectFrom('auction.auctions').select('id').where('previous_auction_id', '=', auctionId).executeTakeFirst();
    const rules = (await policyFor(this.db, a.vehicle_id)).auction;
    let reason: string | null = null;
    if (a.status !== 'no_sale') reason = 'Only an auction that ended without a sale can be relaunched';
    else if (taken) reason = 'This auction has already been relaunched';
    else if (!canRelaunch(a.attempt_number, rules.maxAuctionAttempts)) reason = `This car has had ${rules.maxAuctionAttempts} attempts`;
    return {
      can_relaunch: reason === null,
      attempt_number: a.attempt_number,
      max_attempts: rules.maxAuctionAttempts,
      suggested_start_price_paise: suggestRelaunchPrice(Number(a.start_price_paise), lastTop, rules.relaunchDropBps),
      last_top_bid_paise: lastTop,
      // A seller's car may take another route; our own stock only goes round again. A trade (fixed-price) listing is never offered.
      other_routes: a.case_id ? ['direct_purchase', 'owner_listing'] : [],
      reason,
    };
  }

  async relaunch(
    actor: Actor,
    auctionId: string,
    input: { version: number; start_price_paise?: number; reserve_price_paise?: number; start_at?: string; format?: 'live' | 'sealed'; duration_minutes?: number; duration_hours?: number },
    meta: RequestMeta,
  ): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    const id = await this.db.transaction().execute(async (trx) => {
      const prev = await trx.selectFrom('auction.auctions').selectAll().where('id', '=', auctionId).forUpdate().executeTakeFirst();
      if (!prev) throw Errors.notFound('Auction');
      if (prev.version !== input.version) throw Errors.versionConflict(prev.version);
      if (prev.status !== 'no_sale') throw new AppError('INVALID_TRANSITION', 409, 'Only an auction that ended without a sale can be relaunched');
      const prevRules = (await policyFor(trx, prev.vehicle_id)).auction;
      if (!canRelaunch(prev.attempt_number, prevRules.maxAuctionAttempts)) throw new AppError('INVALID_TRANSITION', 422, `This car has had ${prevRules.maxAuctionAttempts} attempts: offer the seller another route${prev.case_id ? '' : ' or sell it another way'}`);
      const again = await trx.selectFrom('auction.auctions').select('id').where('previous_auction_id', '=', auctionId).executeTakeFirst();
      if (again) throw new AppError('INVALID_TRANSITION', 409, 'This auction has already been relaunched');
      const top = await trx.selectFrom('auction.bids').select(sql<string | null>`max(amount_paise)::text`.as('top')).where('auction_id', '=', auctionId).where('status', '<>', 'void').executeTakeFirstOrThrow();
      const start = input.start_price_paise ?? suggestRelaunchPrice(Number(prev.start_price_paise), top.top === null ? null : Number(top.top), prevRules.relaunchDropBps);
      // The reserve never stays above the new start by accident: it keeps the previous target unless ops give a new one.
      const reserve = input.reserve_price_paise ?? (prev.reserve_price_paise === null ? undefined : Math.max(Number(prev.reserve_price_paise), start));
      const format = input.format ?? prev.format;
      return this.auctions.createIn(
        trx,
        actor,
        {
          case_id: prev.case_id ?? undefined,
          inventory_unit_id: prev.inventory_unit_id ?? undefined,
          format,
          start_price_paise: start,
          reserve_price_paise: reserve,
          min_increment_paise: Number(prev.min_increment_paise),
          start_at: input.start_at ?? new Date().toISOString(),
          ...(format === 'live' ? { duration_minutes: input.duration_minutes ?? prevRules.live.defaultDurationMinutes } : { duration_hours: input.duration_hours ?? 24 }),
          scope: prev.scope,
        },
        meta,
        { previousAuctionId: prev.id, attemptNumber: prev.attempt_number + 1 },
      );
    });
    return this.auctions.opsView(actor, id);
  }
}
