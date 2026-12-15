import { Inject, Injectable } from '@nestjs/common';
import type { DealerAlertView } from '@trust-drive/contracts';
import { ALERT_POLICY, formatINR } from '@trust-drive/domain';
import { sql } from 'kysely';
import { Errors } from '../common/errors';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { NotificationCenter } from '../notify/center.module';

export interface FeedQuery {
  tab: 'live' | 'upcoming' | 'my_bids' | 'won' | 'lost' | 'watching';
  make?: string;
  model?: string;
  year_from?: number;
  year_to?: number;
  max_km?: number;
  fuel?: string;
  transmission?: string;
  body_type?: string;
  price_min?: number;
  price_max?: number;
  city?: string;
  min_score?: number;
  sort: 'ending_soonest' | 'newest' | 'price_low' | 'price_high';
}

const OPEN = ['scheduled', 'live', 'closed', 'awaiting_seller', 'negotiation'];
const MAX_ALERTS = 10;
const ist = (d: Date | string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/**
 * What a dealer does to find cars: the feed (tabs, filters, sorts), the watchlist, and saved wanted-car alerts; plus the
 * job that tells them when a matching car is scheduled, a watched auction is about to start, or one they are in is about
 * to end. Price filters and sorts use the start price for sealed auctions (the current price of a sealed auction is secret).
 */
@Injectable()
export class DealerFeedService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly center: NotificationCenter,
  ) {}

  private async org(actor: Actor): Promise<string> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'auction.bid.place', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    return m.organisation_id;
  }

  // ---------------------------------------------------------------- feed
  /** The ids of this dealer's auctions for a tab, filtered and sorted. Cards are built by DealerAuctionsService. */
  async feedIds(actor: Actor, q: FeedQuery): Promise<{ orgId: string; ids: string[] }> {
    const org = await this.org(actor);
    const priceExpr = sql<number>`case when a.format = 'live' then coalesce((select max(b.amount_paise) from auction.bids b where b.auction_id = a.id and b.status = 'active'), a.start_price_paise) else a.start_price_paise end`;
    const km = sql<number>`(select r.km from vehicle.vehicle_odometer_readings r where r.vehicle_id = v.id order by r.recorded_at desc limit 1)`;
    let b = this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('auction.auction_invitations as i', (j) => j.onRef('i.auction_id', '=', 'a.id').on('i.dealer_org_id', '=', org))
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .innerJoin('vehicle.cities as c', 'c.id', 'a.city_id')
      .innerJoin('inspection.inspection_reports as rep', 'rep.id', 'a.inspection_report_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['a.id', 'a.end_at', 'a.created_at', priceExpr.as('price')]);

    const myBid = (eb: ReturnType<typeof sql>) => eb;
    void myBid;
    switch (q.tab) {
      case 'live':
        b = b.where('a.status', 'in', ['scheduled', 'live']).where('a.start_at', '<=', sql<Date>`now()`).where('a.end_at', '>', sql<Date>`now()`);
        break;
      case 'upcoming':
        b = b.where('a.status', '=', 'scheduled').where('a.start_at', '>', sql<Date>`now()`);
        break;
      case 'my_bids':
        b = b.where('a.status', 'in', OPEN).where(sql<boolean>`exists (select 1 from auction.bids x where x.auction_id = a.id and x.dealer_org_id = ${org} and x.status = 'active')`);
        break;
      case 'won':
        b = b.where(sql<boolean>`exists (select 1 from auction.auction_results r where r.auction_id = a.id and r.dealer_org_id = ${org} and r.status in ('awarded', 'completed'))`);
        break;
      case 'lost':
        b = b
          .where('a.status', 'in', ['closed', 'awaiting_seller', 'negotiation', 'awarded', 'completed', 'no_sale'])
          .where(sql<boolean>`exists (select 1 from auction.bids x where x.auction_id = a.id and x.dealer_org_id = ${org} and x.status <> 'void')`)
          .where(sql<boolean>`not exists (select 1 from auction.auction_results r where r.auction_id = a.id and r.dealer_org_id = ${org} and r.status in ('awarded', 'completed'))`)
          .where(sql<boolean>`not (a.status in ('closed', 'awaiting_seller', 'negotiation') and exists (select 1 from auction.bids x where x.auction_id = a.id and x.dealer_org_id = ${org} and x.status = 'active'))`);
        break;
      case 'watching':
        b = b.where(sql<boolean>`exists (select 1 from auction.watchlist w where w.auction_id = a.id and w.dealer_org_id = ${org})`);
        break;
    }
    if (q.make) b = b.where('mk.name', 'ilike', q.make);
    if (q.model) b = b.where('md.name', 'ilike', q.model);
    if (q.year_from) b = b.where('v.mfg_year', '>=', q.year_from);
    if (q.year_to) b = b.where('v.mfg_year', '<=', q.year_to);
    if (q.fuel) b = b.where('v.fuel', 'ilike', q.fuel);
    if (q.transmission) b = b.where('v.transmission', 'ilike', q.transmission);
    if (q.body_type) b = b.where('md.body_type', 'ilike', q.body_type);
    if (q.city) b = b.where((eb) => eb.or([eb('c.name', 'ilike', q.city!), eb('c.slug', '=', q.city!.toLowerCase())]));
    if (q.min_score !== undefined) b = b.where('rep.overall_score', '>=', q.min_score);
    if (q.max_km !== undefined) b = b.where(sql<boolean>`coalesce(${km}, 0) <= ${q.max_km}`);
    if (q.price_min !== undefined) b = b.where(sql<boolean>`${priceExpr} >= ${q.price_min * 100}`);
    if (q.price_max !== undefined) b = b.where(sql<boolean>`${priceExpr} <= ${q.price_max * 100}`);
    const sorted =
      q.sort === 'newest' ? b.orderBy('a.created_at', 'desc') : q.sort === 'price_low' ? b.orderBy(priceExpr, 'asc') : q.sort === 'price_high' ? b.orderBy(priceExpr, 'desc') : b.orderBy('a.end_at', q.tab === 'won' || q.tab === 'lost' ? 'desc' : 'asc');
    const rows = await sorted.limit(60).execute();
    return { orgId: org, ids: rows.map((r) => r.id) };
  }

  // ---------------------------------------------------------------- watchlist
  async watch(actor: Actor, auctionId: string): Promise<void> {
    const org = await this.org(actor);
    const inv = await this.db.selectFrom('auction.auction_invitations').select('auction_id').where('auction_id', '=', auctionId).where('dealer_org_id', '=', org).executeTakeFirst();
    if (!inv) throw Errors.notFound('Auction');
    await this.db.insertInto('auction.watchlist').values({ dealer_org_id: org, auction_id: auctionId, added_by: actor.userId }).onConflict((oc) => oc.doNothing()).execute();
  }

  async unwatch(actor: Actor, auctionId: string): Promise<void> {
    const org = await this.org(actor);
    await this.db.deleteFrom('auction.watchlist').where('dealer_org_id', '=', org).where('auction_id', '=', auctionId).execute();
  }

  async watching(actor: Actor): Promise<string[]> {
    const org = await this.org(actor);
    return (await this.db.selectFrom('auction.watchlist').select('auction_id').where('dealer_org_id', '=', org).execute()).map((r) => r.auction_id);
  }

  // ---------------------------------------------------------------- wanted-car alerts
  async alerts(actor: Actor): Promise<DealerAlertView[]> {
    const org = await this.org(actor);
    const rows = await this.db
      .selectFrom('auction.dealer_alerts as al')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'al.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'al.model_id')
      .leftJoin('vehicle.cities as c', 'c.id', 'al.city_id')
      .select(['al.id', 'mk.name as make', 'md.name as model', 'al.year_from', 'al.year_to', 'al.max_km', 'al.fuel', 'al.budget_max_paise', 'c.name as city', 'al.created_at'])
      .where('al.dealer_org_id', '=', org)
      .where('al.active', '=', true)
      .orderBy('al.created_at', 'desc')
      .execute();
    return rows.map((r) => ({ id: r.id, make: r.make, model: r.model, year_from: r.year_from, year_to: r.year_to, max_km: r.max_km, fuel: r.fuel, budget_max_paise: r.budget_max_paise === null ? null : Number(r.budget_max_paise), city: r.city, created_at: r.created_at.toISOString() }));
  }

  async createAlert(
    actor: Actor,
    b: { make_id?: string; model_id?: string; year_from?: number; year_to?: number; max_km?: number; fuel?: string; budget_max_paise?: number; city_slug?: string },
  ): Promise<DealerAlertView[]> {
    const org = await this.org(actor);
    if (b.year_from && b.year_to && b.year_from > b.year_to) throw Errors.validation('The first year must not be after the last year');
    const n = await this.db.selectFrom('auction.dealer_alerts').select(sql<number>`count(*)::int`.as('n')).where('dealer_org_id', '=', org).where('active', '=', true).executeTakeFirstOrThrow();
    if (Number(n.n) >= MAX_ALERTS) throw Errors.validation(`You can save at most ${MAX_ALERTS} wanted-car alerts`);
    let cityId: string | null = null;
    if (b.city_slug) {
      const c = await this.db.selectFrom('vehicle.cities').select('id').where('slug', '=', b.city_slug).where('active', '=', true).executeTakeFirst();
      if (!c) throw Errors.validation('Unknown city');
      cityId = c.id;
    }
    await this.db
      .insertInto('auction.dealer_alerts')
      .values({ dealer_org_id: org, created_by: actor.userId, make_id: b.make_id ?? null, model_id: b.model_id ?? null, year_from: b.year_from ?? null, year_to: b.year_to ?? null, max_km: b.max_km ?? null, fuel: b.fuel ?? null, budget_max_paise: b.budget_max_paise ?? null, city_id: cityId })
      .execute();
    return this.alerts(actor);
  }

  async deleteAlert(actor: Actor, id: string): Promise<void> {
    const org = await this.org(actor);
    const r = await this.db.updateTable('auction.dealer_alerts').set({ active: false }).where('id', '=', id).where('dealer_org_id', '=', org).where('active', '=', true).returning('id').executeTakeFirst();
    if (!r) throw Errors.notFound('Alert');
  }

  // ---------------------------------------------------------------- the clock (job auctions.alerts, every minute)
  /** How many marketing-type alerts this person already had today (India day). */
  private async sentToday(userId: string): Promise<number> {
    const r = await this.db
      .selectFrom('notify.notifications')
      .select(sql<number>`count(*)::int`.as('n'))
      .where('recipient_user_id', '=', userId)
      .where('channel', '=', 'in_app')
      .where('template_code', 'in', ['dealer_alert.match', 'auction.starting_soon'])
      .where('created_at', '>=', sql<Date>`date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  private async members(orgId: string): Promise<string[]> {
    return this.center.orgMembers(orgId);
  }

  async run(): Promise<{ matched: number; starting: number; ending: number }> {
    const out = { matched: 0, starting: 0, ending: 0 };
    const km = sql<number>`coalesce((select r.km from vehicle.vehicle_odometer_readings r where r.vehicle_id = v.id order by r.recorded_at desc limit 1), 0)`;

    // 1. A car matching a saved wanted-car alert has been scheduled for an auction the dealer is invited to.
    const matches = await this.db
      .selectFrom('auction.dealer_alerts as al')
      .innerJoin('auction.auction_invitations as i', 'i.dealer_org_id', 'al.dealer_org_id')
      .innerJoin('auction.auctions as a', 'a.id', 'i.auction_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['al.id as alert_id', 'al.dealer_org_id', 'a.id as auction_id', 'a.start_at', 'a.start_price_paise', 'a.format', 'v.mfg_year', 'mk.name as make', 'md.name as model'])
      .where('al.active', '=', true)
      .where('a.status', '=', 'scheduled')
      .where('a.end_at', '>', sql<Date>`now()`)
      .where(sql<boolean>`(al.make_id is null or v.make_id = al.make_id) and (al.model_id is null or v.model_id = al.model_id)
        and (al.year_from is null or v.mfg_year >= al.year_from) and (al.year_to is null or v.mfg_year <= al.year_to)
        and (al.max_km is null or ${km} <= al.max_km) and (al.fuel is null or lower(v.fuel) = lower(al.fuel))
        and (al.budget_max_paise is null or a.start_price_paise <= al.budget_max_paise) and (al.city_id is null or a.city_id = al.city_id)`)
      .where(sql<boolean>`not exists (select 1 from auction.dealer_alert_matches m where m.alert_id = al.id and m.auction_id = a.id)`)
      .limit(200)
      .execute();
    for (const m of matches) {
      const fresh = await this.db.insertInto('auction.dealer_alert_matches').values({ alert_id: m.alert_id, auction_id: m.auction_id }).onConflict((oc) => oc.doNothing()).returning('alert_id').executeTakeFirst();
      if (!fresh) continue;
      const title = [m.mfg_year, m.make, m.model].filter(Boolean).join(' ') || 'A car';
      for (const u of await this.members(m.dealer_org_id)) {
        if ((await this.sentToday(u)) >= ALERT_POLICY.maxAlertsPerDay) continue; // the rest wait: the match stays in the feed
        await this.center.send(this.db, `dealer_alert.match:${m.alert_id}:${m.auction_id}`, [
          { userId: u, category: 'dealer', title: `Wanted car scheduled: ${title}`, body: `Starts ${ist(m.start_at)} at ${formatINR(Number(m.start_price_paise))}. It matches your saved alert.`, link: `/dealer/auctions/${m.auction_id}`, push: { kind: 'wanted', car: title } },
        ]);
      }
      out.matched++;
    }

    // 2. A watched auction starts in 15 minutes (once).
    const soon = await this.db
      .selectFrom('auction.watchlist as w')
      .innerJoin('auction.auctions as a', 'a.id', 'w.auction_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['w.dealer_org_id', 'w.auction_id', 'a.start_at', 'v.mfg_year', 'mk.name as make', 'md.name as model'])
      .where('w.reminded_at', 'is', null)
      .where('a.status', '=', 'scheduled')
      .where('a.start_at', '<=', sql<Date>`now() + interval '15 minutes'`)
      .where('a.start_at', '>', sql<Date>`now()`)
      .execute();
    for (const s of soon) {
      const upd = await this.db.updateTable('auction.watchlist').set({ reminded_at: new Date() }).where('dealer_org_id', '=', s.dealer_org_id).where('auction_id', '=', s.auction_id).where('reminded_at', 'is', null).returning('auction_id').executeTakeFirst();
      if (!upd) continue;
      const title = [s.mfg_year, s.make, s.model].filter(Boolean).join(' ') || 'Your watched car';
      for (const u of await this.members(s.dealer_org_id)) {
        if ((await this.sentToday(u)) >= ALERT_POLICY.maxAlertsPerDay) continue;
        await this.center.send(this.db, `auction.starting_soon:${s.auction_id}:${s.dealer_org_id}`, [{ userId: u, category: 'dealer', title: `Starting in 15 minutes: ${title}`, body: `Bidding opens at ${ist(s.start_at)}.`, link: `/dealer/auctions/${s.auction_id}`, push: { kind: 'starting', car: title } }]);
      }
      out.starting++;
    }

    // 3. A live auction ends within 2 minutes: tell the dealers who hold a bid, an auto-bid or a watch. Keyed by the end time,
    //    so an anti-sniping extension earns a fresh warning and a minute-by-minute job never repeats one.
    const ending = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['a.id', 'a.end_at', 'v.mfg_year', 'mk.name as make', 'md.name as model'])
      .where('a.format', '=', 'live')
      .where('a.status', 'in', ['scheduled', 'live'])
      .where('a.end_at', '>', sql<Date>`now()`)
      .where('a.end_at', '<=', sql<Date>`now() + interval '2 minutes'`)
      .execute();
    for (const a of ending) {
      const orgs = await this.db
        .selectFrom('auction.auction_invitations as i')
        .select('i.dealer_org_id')
        .where('i.auction_id', '=', a.id)
        .where((eb) =>
          eb.or([
            eb.exists(eb.selectFrom('auction.bids as b').select('b.id').whereRef('b.auction_id', '=', 'i.auction_id').whereRef('b.dealer_org_id', '=', 'i.dealer_org_id').where('b.status', '=', 'active')),
            eb.exists(eb.selectFrom('auction.watchlist as w').select('w.auction_id').whereRef('w.auction_id', '=', 'i.auction_id').whereRef('w.dealer_org_id', '=', 'i.dealer_org_id')),
          ]),
        )
        .execute();
      const title = [a.mfg_year, a.make, a.model].filter(Boolean).join(' ') || 'The car';
      for (const o of orgs) {
        const users = await this.members(o.dealer_org_id);
        await this.center.send(this.db, `auction.ending_soon:${a.id}:${Math.floor(a.end_at.getTime() / 1000)}:${o.dealer_org_id}`, users.map((u) => ({ userId: u, category: 'dealer' as const, title: `Ending in 2 minutes: ${title}`, body: 'Place your final bid or set an auto-bid now.', link: `/dealer/auctions/${a.id}`, push: { kind: 'ending' as const, car: title } })));
        out.ending++;
      }
    }
    return out;
  }
}
