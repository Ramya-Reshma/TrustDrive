import { Inject, Injectable } from '@nestjs/common';
import type { AuctionCandidateView, AuctionGuidanceView, AuctionReportView, DealerStatsView, KamOption } from '@trust-drive/contracts';
import { AUCTION_POLICY, buyingLimit, dealerIneligibility, floorToBidStep } from '@trust-drive/domain';
import { sql } from 'kysely';
import { Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db } from '../db/database';
import { dealerFacts } from '../dealer/eligibility';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';

const OPEN_AUCTION = ['draft', 'scheduled', 'live', 'closed', 'awaiting_seller', 'negotiation', 'awarded'];
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

/**
 * Back-office support for auctions: what can be auctioned, guidance while scheduling (valuation, how similar cars did, who
 * will be invited and why others will not), a dealer's record and key account manager, and the auction report.
 */
@Injectable()
export class OpsInsightService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- what can be auctioned
  async candidates(actor: Actor): Promise<AuctionCandidateView[]> {
    this.authz.require(actor, 'auction.manage');
    const noOpenAuction = (vehicleCol: string) => sql<boolean>`not exists (select 1 from auction.auctions a where a.vehicle_id = ${sql.ref(vehicleCol)} and a.status in (${sql.join(OPEN_AUCTION)}))`;
    const hasReport = (vehicleCol: string) => sql<boolean>`exists (select 1 from inspection.inspection_reports r where r.vehicle_id = ${sql.ref(vehicleCol)} and r.superseded_by is null)`;
    const [stock, cases] = await Promise.all([
      this.db
        .selectFrom('inventory.inventory_units as u')
        .innerJoin('vehicle.vehicles as v', 'v.id', 'u.vehicle_id')
        .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
        .innerJoin('vehicle.cities as c', 'c.id', 'h.city_id')
        .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
        .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
        .select(['u.id', 'v.mfg_year', 'mk.name as make', 'md.name as model', 'v.registration_normalized as reg', 'c.name as city'])
        .where('u.status', '=', 'ready')
        .where(noOpenAuction('v.id'))
        .where(hasReport('v.id'))
        .orderBy('u.ready_at', 'desc')
        .limit(100)
        .execute(),
      this.db
        .selectFrom('acquisition.acquisition_cases as ac')
        .innerJoin('acquisition.route_decisions as d', (j) => j.onRef('d.case_id', '=', 'ac.id').on('d.status', '=', 'active').on('d.route', '=', 'dealer_auction'))
        .innerJoin('vehicle.vehicles as v', 'v.id', 'ac.vehicle_id')
        .innerJoin('vehicle.cities as c', 'c.id', 'ac.city_id')
        .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
        .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
        .select(['ac.id', 'v.mfg_year', 'mk.name as make', 'md.name as model', 'v.registration_normalized as reg', 'c.name as city'])
        .where('ac.status', '=', 'route_active')
        .where(noOpenAuction('v.id'))
        .where(hasReport('v.id'))
        .limit(100)
        .execute(),
    ]);
    const title = (r: { mfg_year: number | null; make: string | null; model: string | null }) => [r.mfg_year, r.make, r.model].filter(Boolean).join(' ') || 'Car';
    return [
      ...cases.map((r) => ({ kind: 'case' as const, id: r.id, title: title(r), registration: r.reg, city: r.city })),
      ...stock.map((r) => ({ kind: 'stock' as const, id: r.id, title: title(r), registration: r.reg, city: r.city })),
    ];
  }

  // ---------------------------------------------------------------- guidance while scheduling
  async guidance(actor: Actor, subject: { caseId?: string; unitId?: string }): Promise<AuctionGuidanceView> {
    this.authz.require(actor, 'auction.manage');
    if (!!subject.caseId === !!subject.unitId) throw Errors.validation('Give either case_id or inventory_unit_id');
    let vehicleId: string;
    let cityId: string;
    let valuation: AuctionGuidanceView['valuation'] = null;
    if (subject.caseId) {
      const c = await this.db.selectFrom('acquisition.acquisition_cases').select(['vehicle_id', 'city_id']).where('id', '=', subject.caseId).executeTakeFirst();
      if (!c) throw Errors.notFound('Case');
      vehicleId = c.vehicle_id;
      cityId = c.city_id;
      const v = await this.db.selectFrom('acquisition.valuations').select('retail_estimate_paise').where('case_id', '=', subject.caseId).orderBy('created_at', 'desc').limit(1).executeTakeFirst();
      if (v) {
        const retail = Number(v.retail_estimate_paise);
        // A starting point only: a sensible opening is well under retail, so dealers can compete the price up.
        valuation = { retail_estimate_paise: retail, recommended_start_paise: floorToBidStep(Math.round(retail * 0.8)) };
      }
    } else {
      const u = await this.db
        .selectFrom('inventory.inventory_units as u')
        .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
        .select(['u.vehicle_id', 'h.city_id'])
        .where('u.id', '=', subject.unitId!)
        .executeTakeFirst();
      if (!u) throw Errors.notFound('Stock unit');
      vehicleId = u.vehicle_id;
      cityId = u.city_id;
      const cost = await this.db
        .selectFrom('finance.journal_lines')
        .select(sql<number>`coalesce(sum(debit_paise - credit_paise), 0)::bigint`.as('cost'))
        .where('vehicle_id', '=', vehicleId)
        .where('account_code', 'in', ['1200', '1210'])
        .executeTakeFirstOrThrow();
      const c = Number(cost.cost);
      valuation = c > 0 ? { retail_estimate_paise: null, recommended_start_paise: floorToBidStep(c) } : null;
    }
    const v = await this.db
      .selectFrom('vehicle.vehicles as v')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['v.make_id', 'v.model_id', 'v.mfg_year', 'mk.name as make', 'md.name as model'])
      .where('v.id', '=', vehicleId)
      .executeTakeFirstOrThrow();
    const city = await this.db.selectFrom('vehicle.cities').select('name').where('id', '=', cityId).executeTakeFirstOrThrow();

    // How similar cars (same model, within three years) did in recent auctions.
    const similar = v.model_id
      ? await this.db
          .selectFrom('auction.auctions as a')
          .innerJoin('vehicle.vehicles as sv', 'sv.id', 'a.vehicle_id')
          .leftJoin('vehicle.makes as mk', 'mk.id', 'sv.make_id')
          .leftJoin('vehicle.models as md', 'md.id', 'sv.model_id')
          .select([
            'a.auction_number',
            'a.start_price_paise',
            'a.reserve_price_paise',
            'a.status',
            'a.end_at',
            'sv.mfg_year',
            'mk.name as make',
            'md.name as model',
            sql<string | null>`(select max(b.amount_paise)::text from auction.bids b where b.auction_id = a.id and b.status <> 'void')`.as('top'),
          ])
          .where('sv.model_id', '=', v.model_id)
          .where('a.vehicle_id', '<>', vehicleId)
          .where('a.status', 'in', ['completed', 'awarded', 'no_sale', 'awaiting_seller', 'negotiation'])
          .where(sql<boolean>`abs(coalesce(sv.mfg_year, ${v.mfg_year ?? 0}) - ${v.mfg_year ?? 0}) <= 3`)
          .orderBy('a.end_at', 'desc')
          .limit(6)
          .execute()
      : [];

    // Who will be invited, and why the others will not.
    const facts = await dealerFacts(this.db);
    const names = new Map((await this.db.selectFrom('identity.organisations').select(['id', 'trade_name', 'legal_name']).execute()).map((o) => [o.id, o.trade_name ?? o.legal_name]));
    const dealers = facts
      .map((d) => {
        const reasons = dealerIneligibility(d.facts, cityId);
        return { id: d.orgId, name: names.get(d.orgId) ?? 'Dealer', eligible: reasons.length === 0, reasons };
      })
      .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.name.localeCompare(b.name));
    return {
      title: [v.mfg_year, v.make, v.model].filter(Boolean).join(' ') || 'Car',
      city: city.name,
      valuation,
      similar: similar.map((s) => {
        const top = s.top === null ? null : Number(s.top);
        return {
          title: [s.mfg_year, s.make, s.model].filter(Boolean).join(' '),
          auction_number: s.auction_number,
          start_price_paise: Number(s.start_price_paise),
          top_bid_paise: top,
          reserve_met: top !== null && s.reserve_price_paise !== null ? top >= Number(s.reserve_price_paise) : null,
          outcome: s.status,
          at: s.end_at.toISOString(),
        };
      }),
      dealers,
    };
  }

  // ---------------------------------------------------------------- a dealer's record and key account manager
  async dealerStats(actor: Actor, orgId: string): Promise<DealerStatsView> {
    if (!this.authz.hasAnywhere(actor, 'dealer.manage') && !this.authz.hasAnywhere(actor, 'commerce.payment.record')) throw Errors.forbidden();
    const [f] = await dealerFacts(this.db, [orgId]);
    if (!f) throw Errors.notFound('Dealer');
    const one = <T>(q: ReturnType<typeof sql<T>>) => q.execute(this.db).then((r) => r.rows[0]!);
    const [bid, won, vs, pay, claims, flags, kam, prof] = await Promise.all([
      one<{ n: number }>(sql`select count(distinct auction_id)::int as n from auction.bids where dealer_org_id = ${orgId}`),
      one<{ n: number }>(sql`select count(*)::int as n from auction.auction_results where dealer_org_id = ${orgId} and status in ('awarded', 'completed')`),
      one<{ v: number | null }>(sql`select avg(b.amount_paise::float / r.amount_paise * 100) as v from auction.auction_results r join auction.bids b on b.id = r.winning_bid_id where r.dealer_org_id = ${orgId} and r.status in ('awarded', 'completed')`),
      one<{ h: number | null }>(sql`select avg(extract(epoch from (pw.paid_at - r.dealer_confirmed_at)) / 3600) as h from auction.post_win pw join auction.auction_results r on r.id = pw.result_id where pw.dealer_org_id = ${orgId} and pw.paid_at is not null and r.dealer_confirmed_at is not null`),
      one<{ n: number }>(sql`select count(*)::int as n from auction.mismatch_claims c join auction.post_win pw on pw.id = c.post_win_id where pw.dealer_org_id = ${orgId}`),
      one<{ n: number }>(sql`select count(*)::int as n from auction.integrity_flags where status = 'open' and (dealer_org_id = ${orgId} or other_dealer_org_id = ${orgId})`),
      this.db.selectFrom('identity.dealer_profiles as d').leftJoin('identity.users as u', 'u.id', 'd.kam_user_id').select(['u.id', 'u.name', 'u.phone_e164']).where('d.organisation_id', '=', orgId).executeTakeFirst(),
      this.db.selectFrom('identity.dealer_profiles').select('strikes').where('organisation_id', '=', orgId).executeTakeFirstOrThrow(),
    ]);
    return {
      organisation_id: orgId,
      deposit_held_paise: f.facts.depositHeldPaise,
      buying_limit_paise: buyingLimit(f.facts.depositHeldPaise, f.multiplier, f.trialLimitPaise),
      multiplier: f.multiplier ?? AUCTION_POLICY.buyingLimitMultiplier,
      strikes: prof.strikes,
      auctions_bid: Number(bid.n),
      auctions_won: Number(won.n),
      win_rate_pct: pct(Number(won.n), Number(bid.n)),
      avg_bid_vs_result_pct: round1(vs.v === null ? null : Number(vs.v)),
      avg_hours_to_payment: round1(pay.h === null ? null : Number(pay.h)),
      claims: Number(claims.n),
      open_flags: Number(flags.n),
      kam: kam?.id ? { id: kam.id, name: kam.name, phone: kam.phone_e164 } : null,
    };
  }

  async kamOptions(actor: Actor): Promise<KamOption[]> {
    this.authz.require(actor, 'dealer.manage');
    const rows = await this.db
      .selectFrom('identity.role_assignments as ra')
      .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
      .innerJoin('identity.users as u', 'u.id', 'ra.user_id')
      .select(['u.id', 'u.name', 'u.phone_e164'])
      .where('r.code', '=', 'dealer_kam')
      .where('ra.revoked_at', 'is', null)
      .orderBy('u.name')
      .execute();
    return rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone_e164 }));
  }

  /** Assigns (or clears) the dealer's key account manager: a staff member with the dealer_kam role. The dealer sees their name and phone. */
  async assignKam(actor: Actor, orgId: string, kamUserId: string | null, meta: RequestMeta): Promise<DealerStatsView> {
    this.authz.require(actor, 'dealer.manage');
    await this.db.transaction().execute(async (trx) => {
      if (kamUserId) {
        const ok = await trx
          .selectFrom('identity.role_assignments as ra')
          .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
          .select('ra.id')
          .where('ra.user_id', '=', kamUserId)
          .where('r.code', '=', 'dealer_kam')
          .where('ra.revoked_at', 'is', null)
          .executeTakeFirst();
        if (!ok) throw Errors.validation('That person is not a key account manager');
      }
      const r = await trx.updateTable('identity.dealer_profiles').set({ kam_user_id: kamUserId, version: sql`version + 1` }).where('organisation_id', '=', orgId).returning('organisation_id').executeTakeFirst();
      if (!r) throw Errors.notFound('Dealer');
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.kam_assigned', entityType: 'dealer', entityId: orgId, after: { kam_user_id: kamUserId }, meta });
    });
    return this.dealerStats(actor, orgId);
  }

  // ---------------------------------------------------------------- the report
  async report(actor: Actor, from: string, to: string): Promise<AuctionReportView> {
    this.authz.require(actor, 'reports.read');
    const lo = sql`(${from}::date)::timestamptz`;
    const hi = sql`((${to}::date) + 1)::timestamptz`;
    const q = <T>(s: ReturnType<typeof sql<T>>) => s.execute(this.db).then((r) => r.rows[0]!);
    const [sched, sold, bids, dealers, ratio, reauction, neg, pay, top] = await Promise.all([
      q<{ n: number }>(sql`select count(*)::int as n from auction.auctions where start_at >= ${lo} and start_at < ${hi} and status not in ('draft', 'cancelled')`),
      q<{ n: number }>(sql`select count(*)::int as n from auction.auctions where start_at >= ${lo} and start_at < ${hi} and status in ('awarded', 'completed')`),
      q<{ v: number | null }>(sql`select avg(c)::float as v from (select count(*) filter (where b.status <> 'void') as c from auction.auctions a left join auction.bids b on b.auction_id = a.id where a.start_at >= ${lo} and a.start_at < ${hi} and a.status not in ('draft', 'cancelled') group by a.id) x`),
      q<{ v: number | null }>(sql`select avg(c)::float as v from (select count(distinct b.dealer_org_id) filter (where b.status <> 'void') as c from auction.auctions a left join auction.bids b on b.auction_id = a.id where a.start_at >= ${lo} and a.start_at < ${hi} and a.status not in ('draft', 'cancelled') group by a.id) x`),
      q<{ v: number | null }>(sql`select avg(r.amount_paise::float / a.reserve_price_paise * 100) as v from auction.auction_results r join auction.auctions a on a.id = r.auction_id where a.reserve_price_paise is not null and r.status in ('awarded', 'completed') and a.start_at >= ${lo} and a.start_at < ${hi}`),
      q<{ n: number; total: number }>(sql`select count(*) filter (where attempt_number > 1)::int as n, count(*)::int as total from auction.auctions where start_at >= ${lo} and start_at < ${hi} and status not in ('draft', 'cancelled')`),
      q<{ started: number; sold: number }>(sql`select count(*)::int as started, count(*) filter (where a.status in ('awarded', 'completed'))::int as sold from auction.negotiations n join auction.auctions a on a.id = n.auction_id where n.created_at >= ${lo} and n.created_at < ${hi}`),
      q<{ h: number | null }>(sql`select avg(extract(epoch from (pw.paid_at - r.dealer_confirmed_at)) / 3600) as h from auction.post_win pw join auction.auction_results r on r.id = pw.result_id where pw.paid_at >= ${lo} and pw.paid_at < ${hi} and r.dealer_confirmed_at is not null`),
      sql<{ dealer: string; wins: number; volume: string }>`select coalesce(o.trade_name, o.legal_name) as dealer, count(*)::int as wins, sum(r.amount_paise)::text as volume from auction.auction_results r join identity.organisations o on o.id = r.dealer_org_id where r.status in ('awarded', 'completed') and r.created_at >= ${lo} and r.created_at < ${hi} group by 1 order by sum(r.amount_paise) desc limit 5`.execute(this.db),
    ]);
    return {
      from,
      to,
      scheduled: Number(sched.n),
      sold: Number(sold.n),
      conversion_pct: pct(Number(sold.n), Number(sched.n)),
      avg_bids_per_car: round1(bids.v === null ? null : Number(bids.v)),
      avg_dealers_per_auction: round1(dealers.v === null ? null : Number(dealers.v)),
      price_vs_reserve_pct: round1(ratio.v === null ? null : Number(ratio.v)),
      re_auction_rate_pct: pct(Number(reauction.n), Number(reauction.total)),
      negotiation_started: Number(neg.started),
      negotiation_success_pct: pct(Number(neg.sold), Number(neg.started)),
      avg_hours_to_payment: round1(pay.h === null ? null : Number(pay.h)),
      top_dealers: top.rows.map((r) => ({ dealer: r.dealer, wins: Number(r.wins), volume_paise: Number(r.volume) })),
    };
  }
}
