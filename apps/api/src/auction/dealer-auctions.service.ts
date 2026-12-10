import { Inject, Injectable } from '@nestjs/common';
import type { DealerAuctionView } from '@trust-drive/contracts';
import { bidRejection, dealerIneligibility, minimumBid, NON_PUBLIC_SHOTS } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db } from '../db/database';
import { dealerFacts } from '../dealer/eligibility';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { STORAGE, type Storage } from '../media/storage';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { VehicleService } from '../vehicle/vehicle.module';
import { AuctionCore } from './auction-core.service';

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
  ) {}

  private async dealerOrg(actor: Actor): Promise<string> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'auction.bid.place', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    return m.organisation_id;
  }

  async dealerList(actor: Actor): Promise<DealerAuctionView[]> {
    const org = await this.dealerOrg(actor);
    const rows = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('auction.auction_invitations as i', (j) => j.onRef('i.auction_id', '=', 'a.id').on('i.dealer_org_id', '=', org))
      .select('a.id')
      .where((eb) =>
        eb.or([
          eb('a.status', 'in', ['scheduled', 'live', 'closed', 'awaiting_seller']),
          eb.exists(eb.selectFrom('auction.auction_results as r').select('r.id').whereRef('r.auction_id', '=', 'a.id').where('r.dealer_org_id', '=', org)),
        ]),
      )
      .orderBy('a.end_at')
      .limit(100)
      .execute();
    return Promise.all(rows.map((r) => this.dealerView(actor, r.id, org)));
  }

  /** Only this dealer's own bid and whether it is currently the highest: never other dealers' amounts or names. */
  async dealerView(actor: Actor, id: string, orgId?: string): Promise<DealerAuctionView> {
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
    const [mine, top, result, km, photos] = await Promise.all([
      this.db.selectFrom('auction.bids').select(['amount_paise']).where('auction_id', '=', id).where('dealer_org_id', '=', org).where('status', 'in', ['active', 'won']).executeTakeFirst(),
      this.core.topBid(this.db, id),
      this.db.selectFrom('auction.auction_results').selectAll().where('auction_id', '=', id).where('dealer_org_id', '=', org).where('status', '<>', 'defaulted').executeTakeFirst(),
      this.vehicles.latestKm(this.db, a.vehicle_id),
      this.dealerPhotos(a.inspection_id),
    ]);
    const myBid = mine ? Number(mine.amount_paise) : null;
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
      end_at: a.end_at.toISOString(),
      decision_deadline: a.decision_deadline.toISOString(),
      my_bid_paise: myBid,
      my_rank: myBid === null || !top ? null : top.dealer_org_id === org ? 'highest' : 'not_highest',
      min_next_bid_paise: minimumBid(Number(a.start_price_paise), Number(a.min_increment_paise), myBid),
      photos,
      report: { overall_score: Number(a.overall_score), sections: p.sections ?? [], red_flags: p.red_flags ?? [] },
      award: result
        ? {
            amount_paise: Number(result.amount_paise),
            buyer_premium_paise: Number(result.buyer_premium_paise),
            confirm_deadline: result.confirm_deadline.toISOString(),
            confirmed: !!result.dealer_confirmed_at,
            pickup: pickup ? `${pickup.name}${pickup.address ? `, ${pickup.address}` : ''}` : 'Seller location (our team will share details after confirmation)',
          }
        : null,
      server_time: new Date(a.server_time).toISOString(),
    };
  }

  /** Inspection photos via short-lived signed URLs (documents, plates and keys excluded). */
  private async dealerPhotos(inspectionId: string) {
    const rows = await this.db
      .selectFrom('inspection.inspection_media as im')
      .innerJoin('media.media_objects as m', 'm.id', 'im.media_id')
      .select(['m.bucket', 'm.object_key', 'im.shot_code', 'im.item_code'])
      .where('im.inspection_id', '=', inspectionId)
      .where('m.status', 'in', ['uploaded', 'processed'])
      .where('m.mime', 'like', 'image/%')
      .orderBy('im.captured_at')
      .limit(30)
      .execute();
    const visible = rows.filter((r) => !r.shot_code || !NON_PUBLIC_SHOTS.includes(r.shot_code));
    return Promise.all(visible.map(async (r) => ({ url: await this.storage.presignDownload(r.bucket, r.object_key, 15 * 60), label: (r.shot_code ?? r.item_code ?? 'photo').replace(/_/g, ' ') })));
  }

  async placeBid(actor: Actor, id: string, amountPaise: number, idempotencyKey: string | undefined, meta: RequestMeta): Promise<DealerAuctionView> {
    const org = await this.dealerOrg(actor);
    await this.db.transaction().execute(async (trx) => {
      // Serialise bids per auction; time comes from the database inside this transaction.
      const a = await trx
        .selectFrom('auction.auctions')
        .select(['id', 'status', 'start_at', 'end_at', 'start_price_paise', 'min_increment_paise', 'city_id', sql<Date>`clock_timestamp()`.as('now')])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      const invited = a && (await trx.selectFrom('auction.auction_invitations').select('dealer_org_id').where('auction_id', '=', id).where('dealer_org_id', '=', org).executeTakeFirst());
      if (!a || !invited) throw Errors.notFound('Auction');
      if (idempotencyKey) {
        const replay = await trx.selectFrom('auction.bids').select('id').where('auction_id', '=', id).where('dealer_org_id', '=', org).where('idempotency_key', '=', idempotencyKey).executeTakeFirst();
        if (replay) return;
      }
      const [f] = await dealerFacts(trx, [org]);
      const reasons = dealerIneligibility({ ...f!.facts, openAwards: 0 }, a.city_id);
      if (reasons.length) throw new AppError('DEALER_NOT_ELIGIBLE', 403, reasons.join('; '));
      const own = await trx.selectFrom('auction.bids').select(['id', 'amount_paise']).where('auction_id', '=', id).where('dealer_org_id', '=', org).where('status', '=', 'active').executeTakeFirst();
      const rejection = bidRejection({
        now: new Date(a.now),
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
        .values({ auction_id: id, dealer_org_id: org, placed_by_user_id: actor.userId, amount_paise: amountPaise, idempotency_key: idempotencyKey ?? null })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.bid_placed', entityType: 'auction', entityId: id, after: { bid_id: bid.id, amount_paise: amountPaise }, meta });
    });
    return this.dealerView(actor, id, org);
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
      await this.tasks.create(trx, { type: 'auction_handover', entityType: 'auction', entityId: id, title: 'Dealer confirmed: arrange handover and payment proof', dueInMinutes: 48 * 60, priority: 1 });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.win_confirmed', entityType: 'auction', entityId: id, meta });
    });
    return this.dealerView(actor, id, org);
  }}
