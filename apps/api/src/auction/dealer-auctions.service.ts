import { Inject, Injectable } from '@nestjs/common';
import type { DealerAuctionView } from '@trust-drive/contracts';
import { dealerViewOfAuction, needsPlateMask } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { approvedMasks, outsiderFile } from '../plate-masking/approved';
import { STORAGE, type Storage } from '../media/storage';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { VehicleService } from '../vehicle/vehicle.module';
import { AuctionCore } from './auction-core.service';
import { Observable } from 'rxjs';
import { AuctionEventsService } from './auction-events.service';
import { BiddingService } from './bidding.service';
import { PostWinService } from './post-win.service';
import { DealerFeedService, type FeedQuery } from './dealer-feed.service';

/** Dealer portal: auction list and detail, bids, confirming a win. Never another dealer's identity or amount. */
@Injectable()
export class DealerAuctionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    private readonly authz: AuthzService,
    private readonly vehicles: VehicleService,
    private readonly tasks: OpsTaskService,
    private readonly audit: AuditService,
    private readonly core: AuctionCore,
    private readonly bidding: BiddingService,
    private readonly events: AuctionEventsService,
    private readonly postWin: PostWinService,
    private readonly feed: DealerFeedService,
  ) {}

  private async dealerOrg(actor: Actor): Promise<string> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'auction.bid.place', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    return m.organisation_id;
  }

  /** The dealer's feed: tabs, filters and sorts. Cards carry one photo; the full gallery is on the car's own page. */
  async dealerList(actor: Actor, query?: FeedQuery): Promise<DealerAuctionView[]> {
    const { orgId, ids } = await this.feed.feedIds(actor, query ?? { tab: 'live', sort: 'ending_soonest' });
    const watching = new Set(await this.feed.watching(actor));
    return Promise.all(ids.map((id) => this.dealerView(actor, id, orgId, { photoLimit: 1, watching })));
  }

  /** Only this dealer's own bid and whether it is currently the highest: never other dealers' amounts or names. */
  async dealerView(actor: Actor, id: string, orgId?: string, opts: { photoLimit?: number; watching?: Set<string> } = {}): Promise<DealerAuctionView> {
    const org = orgId ?? (await this.dealerOrg(actor));
    const a = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('auction.auction_invitations as i', (j) => j.onRef('i.auction_id', '=', 'a.id').on('i.dealer_org_id', '=', org))
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .innerJoin('vehicle.cities as c', 'c.id', 'a.city_id')
      .innerJoin('inspection.inspection_reports as rep', 'rep.id', 'a.inspection_report_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select([
        'a.id',
        'a.auction_number',
        'a.format',
        'a.status',
        'a.vehicle_id',
        'a.case_id',
        'a.inventory_unit_id',
        'a.start_price_paise',
        'a.min_increment_paise',
        'a.start_at',
        'a.end_at',
        'a.decision_deadline',
        'a.city_id',
        'c.name as city',
        'v.mfg_year',
        'v.fuel',
        'v.transmission',
        'mk.name as make',
        'md.name as model',
        'rep.inspection_id',
        'rep.public_payload',
        'rep.overall_score',
        sql<Date>`now()`.as('server_time'),
      ])
      .where('a.id', '=', id)
      .executeTakeFirst();
    if (!a) throw Errors.notFound('Auction');
    const [facts, mine, result, km, photos, watching] = await Promise.all([
      this.core.facts(this.db, id),
      this.core.mine(this.db, id, org),
      this.db.selectFrom('auction.auction_results').selectAll().where('auction_id', '=', id).where('dealer_org_id', '=', org).where('status', '<>', 'defaulted').executeTakeFirst(),
      this.vehicles.latestKm(this.db, a.vehicle_id),
      this.dealerPhotos(a.inspection_id, opts.photoLimit),
      // Every reply about one car says whether it is saved: the page replaces what it shows with the reply to a bid.
      opts.watching
        ? opts.watching.has(id)
        : this.db.selectFrom('auction.watchlist').select('auction_id').where('dealer_org_id', '=', org).where('auction_id', '=', id).executeTakeFirst().then(Boolean),
    ]);
    // Only live auctions open a purchase record with its own steps; other wins are confirmed on the car itself.
    const tracked = result
      ? !!(await this.db.selectFrom('auction.post_win').select('id').where('result_id', '=', result.id).executeTakeFirst())
      : false;
    // The one place that decides what this dealer may see (packages/domain dealerViewOfAuction).
    const state = dealerViewOfAuction(facts, { dealerId: org, myBidPaise: mine.myBidPaise, myMaxPaise: mine.myMaxPaise });
    const myBid = mine.myBidPaise;
    const counter = await this.db.selectFrom('auction.negotiations').select(['offer_amount_paise', 'offer_deadline']).where('auction_id', '=', id).where('status', '=', 'countered').where('offer_dealer_org_id', '=', org).executeTakeFirst();
    const pickup = a.inventory_unit_id
      ? await this.db
          .selectFrom('inventory.inventory_units as u')
          .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
          .select(['h.name', 'h.address'])
          .where('u.id', '=', a.inventory_unit_id)
          .executeTakeFirst()
      : null;
    const p = a.public_payload as { sections?: { code: string; label: string; score: number }[]; red_flags?: string[] };
    return {
      id: a.id,
      auction_number: a.auction_number,
      format: a.format,
      title: [a.mfg_year, a.make, a.model].filter(Boolean).join(' ') || 'Car',
      year: a.mfg_year,
      km,
      fuel: a.fuel,
      transmission: a.transmission,
      city: a.city,
      status: a.status,
      start_price_paise: Number(a.start_price_paise),
      min_increment_paise: Number(a.min_increment_paise),
      start_at: a.start_at.toISOString(),
      end_at: state.end_at,
      extension_count: state.extension_count,
      decision_deadline: a.decision_deadline.toISOString(),
      current_bid_paise: state.current_bid_paise,
      bid_count: state.bid_count,
      bidder_count: state.bidder_count,
      my_bid_paise: myBid,
      my_rank: myBid === null || !facts.top ? null : facts.top.dealerId === org ? 'highest' : 'not_highest',
      my_status: state.my_status,
      my_max_paise: state.my_max_paise,
      min_next_bid_paise: state.min_next_bid_paise,
      counter_offer: counter && counter.offer_deadline ? { counter_paise: Number(counter.offer_amount_paise), deadline: counter.offer_deadline.toISOString() } : null,
      photos,
      watching,
      report: { overall_score: Number(a.overall_score), sections: p.sections ?? [], red_flags: p.red_flags ?? [] },
      award: result
        ? {
            result_id: result.id,
            amount_paise: Number(result.amount_paise),
            buyer_premium_paise: Number(result.buyer_premium_paise),
            confirm_deadline: result.confirm_deadline.toISOString(),
            confirmed: !!result.dealer_confirmed_at,
            tracked,
            pickup: pickup ? `${pickup.name}${pickup.address ? `, ${pickup.address}` : ''}` : 'Seller location (our team will share details after confirmation)',
          }
        : null,
      server_time: new Date(a.server_time).toISOString(),
    };
  }

  /** Inspection photos via short-lived signed URLs: documents, plates and keys never; front, rear and corners only as their approved masked copy. */
  private async dealerPhotos(inspectionId: string, limit = 30) {
    const rows = await this.db
      .selectFrom('inspection.inspection_media as im')
      .innerJoin('media.media_objects as m', 'm.id', 'im.media_id')
      .select(['im.media_id', 'm.bucket', 'm.object_key', 'm.mime', 'im.shot_code', 'im.item_code'])
      .where('im.inspection_id', '=', inspectionId)
      .where('m.status', 'in', ['uploaded', 'processed'])
      .where('m.mime', 'like', 'image/%')
      .orderBy('im.captured_at')
      .limit(Math.max(limit, 1) * 3)
      .execute();
    const approved = await approvedMasks(this.db, rows.filter((r) => needsPlateMask(r.shot_code)).map((r) => r.media_id));
    const visible = rows.flatMap((r) => {
      const f = outsiderFile(r, r.shot_code, approved);
      return f ? [{ ...f, label: (r.shot_code ?? r.item_code ?? 'photo').replace(/_/g, ' ') }] : [];
    });
    return Promise.all(visible.slice(0, limit).map(async (r) => ({ url: await this.storage.presignDownload(r.bucket, r.object_key, 15 * 60), label: r.label })));
  }

  async placeBid(actor: Actor, id: string, amountPaise: number, idempotencyKey: string | undefined, meta: RequestMeta): Promise<DealerAuctionView> {
    const org = await this.dealerOrg(actor);
    await this.bidding.placeBid(actor, org, id, amountPaise, idempotencyKey, meta);
    return this.dealerView(actor, id, org);
  }

  /** Live stream for the auctions this dealer is invited to (at most 50 ids). Never carries another dealer's identity or maximum. */
  async stream(actor: Actor, idsCsv: string): Promise<Observable<{ data: unknown }>> {
    const org = await this.dealerOrg(actor);
    const wanted = [...new Set(idsCsv.split(',').map((x) => x.trim()).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))].slice(0, 50);
    if (!wanted.length) throw Errors.validation('Give the auction ids to follow');
    const invited = await this.db.selectFrom('auction.auction_invitations').select('auction_id').where('dealer_org_id', '=', org).where('auction_id', 'in', wanted).execute();
    return this.events.stream('dealer', invited.map((r) => r.auction_id), { orgId: org });
  }

  async setProxy(actor: Actor, id: string, maxPaise: number, idempotencyKey: string | undefined, meta: RequestMeta): Promise<DealerAuctionView> {
    const org = await this.dealerOrg(actor);
    await this.bidding.setProxy(actor, org, id, maxPaise, idempotencyKey, meta);
    return this.dealerView(actor, id, org);
  }

  async cancelProxy(actor: Actor, id: string, meta: RequestMeta): Promise<DealerAuctionView> {
    const org = await this.dealerOrg(actor);
    await this.bidding.cancelProxy(actor, org, id, meta);
    return this.dealerView(actor, id, org);
  }

  /** Same as confirming by auction id, addressed by the result. */
  async confirmByResult(actor: Actor, resultId: string, meta: RequestMeta): Promise<void> {
    const org = await this.dealerOrg(actor);
    const r = await this.db.selectFrom('auction.auction_results').select('auction_id').where('id', '=', resultId).where('dealer_org_id', '=', org).executeTakeFirst();
    if (!r) throw Errors.notFound('Award');
    await this.confirmWin(actor, r.auction_id, meta);
  }

  async confirmWin(actor: Actor, id: string, meta: RequestMeta): Promise<DealerAuctionView> {
    const org = await this.dealerOrg(actor);
    await this.db.transaction().execute(async (trx) => {
      const r = await trx
        .selectFrom('auction.auction_results')
        .select(['id', 'dealer_confirmed_at', sql<boolean>`confirm_deadline <= now()`.as('late')])
        .where('auction_id', '=', id)
        .where('dealer_org_id', '=', org)
        .where('status', '=', 'awarded')
        .forUpdate()
        .executeTakeFirst();
      if (!r) throw Errors.notFound('Award');
      if (r.dealer_confirmed_at) return;
      if (r.late) throw new AppError('OFFER_EXPIRED', 410, 'The confirmation window has passed');
      await trx.updateTable('auction.auction_results').set({ dealer_confirmed_at: new Date(), dealer_confirmed_by: actor.userId, version: sql`version + 1` }).where('id', '=', r.id).execute();
      await this.postWin.onConfirmed(trx, r.id, actor.userId);
      await this.tasks.create(trx, { type: 'auction_handover', entityType: 'auction', entityId: id, title: 'Dealer confirmed: arrange handover and payment proof', dueInMinutes: 48 * 60, priority: 1 });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.win_confirmed', entityType: 'auction', entityId: id, meta });
    });
    return this.dealerView(actor, id, org);
  }}
