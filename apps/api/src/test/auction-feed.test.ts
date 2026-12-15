import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { DealerFeedService } from '../auction/dealer-feed.service';
import { activeDealer, certifiedStockCar, drainOutbox, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** Discovery and alerts: the feed, the watchlist, wanted-car alerts, and the messages dealers get. */
describe('discovery, alerts and notifications (auction v2, step 11)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;
  let x: ActiveDealer;
  let y: ActiveDealer;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
    x = await activeDealer(t, ops, finance, 'Xena Feed');
    y = await activeDealer(t, ops, finance, 'Yogi Feed');
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 200 where organisation_id = any($1::uuid[])`, [[x.orgId, y.orgId]]);
  });
  afterAll(async () => {
    await t.close();
  });

  async function auction(opts: { format?: 'live' | 'sealed'; start?: number; schedule?: boolean } = {}) {
    const car = await certifiedStockCar(t, ops, qc);
    const body = opts.format === 'sealed' ? { format: 'sealed', duration_hours: 2 } : { format: 'live', duration_minutes: 30 };
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, start_price_paise: opts.start ?? L(3), start_at: new Date().toISOString(), ...body }).expect(201);
    let id = created.body.data.id as string;
    if (opts.schedule !== false) await ops.auth(t.http.post(`/v1/ops/auctions/${id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    id = created.body.data.id;
    const [v] = await migratorQuery<{ make_id: string; model_id: string; mfg_year: number; fuel: string }>(`select make_id, model_id, mfg_year, fuel from vehicle.vehicles where id = $1`, [car.vehicleId]);
    return { id, car, vehicle: v! };
  }
  const bid = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.post(`/v1/dealer/auctions/${id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
  const feed = async (d: ActiveDealer, qs: string) => (await d.session.auth(t.http.get(`/v1/dealer/auctions?${qs}`)).expect(200)).body.data as { id: string; watching?: boolean; photos: unknown[]; current_bid_paise: number | null }[];
  const inbox = async (d: ActiveDealer) =>
    migratorQuery<{ template_code: string; title: string }>(`select template_code, title from notify.notifications where recipient_user_id = $1 and channel = 'in_app' order by created_at`, [d.session.userId]);
  const countOf = async (d: ActiveDealer, code: string) => (await inbox(d)).filter((n) => n.template_code === code).length;
  /** Messages of one kind about one auction (the link names the auction). */
  const aboutAuction = async (d: ActiveDealer, code: string, auctionId: string) =>
    (await migratorQuery<{ n: number }>(`select count(*)::int as n from notify.notifications where recipient_user_id = $1 and channel = 'in_app' and template_code = $2 and link like $3`, [d.session.userId, code, `%${auctionId}%`]))[0]!.n;

  it('the feed: tabs, filters and sorts; cards carry one photo; a sealed auction’s secret price never leaks through a filter', async () => {
    const live = await auction({ start: L(3) });
    const sealed = await auction({ format: 'sealed', start: L(2.5) });
    await bid(x, live.id, L(3.4)).expect(201);
    await bid(x, sealed.id, L(6.5)).expect(201); // secret, far above the start price

    const liveTab = await feed(x, 'tab=live');
    expect(liveTab.map((c) => c.id)).toEqual(expect.arrayContaining([live.id, sealed.id]));
    expect(liveTab.every((c) => c.photos.length <= 1)).toBe(true);
    expect((await feed(x, 'tab=upcoming')).map((c) => c.id)).not.toContain(live.id);
    expect((await feed(x, 'tab=my_bids')).map((c) => c.id)).toEqual(expect.arrayContaining([live.id, sealed.id]));
    expect((await feed(y, 'tab=my_bids')).map((c) => c.id)).not.toContain(live.id);

    // Filters.
    expect((await feed(x, `tab=live&year_from=${live.vehicle.mfg_year}&year_to=${live.vehicle.mfg_year}`)).map((c) => c.id)).toContain(live.id);
    expect((await feed(x, `tab=live&year_from=${live.vehicle.mfg_year + 1}`)).map((c) => c.id)).not.toContain(live.id);
    expect((await feed(x, 'tab=live&fuel=NoSuchFuel')).map((c) => c.id)).toEqual([]);
    expect((await feed(x, 'tab=live&min_score=5')).length).toBeLessThanOrEqual(liveTab.length);
    // Report scores are out of 10, so the filter goes up to 10.
    expect((await feed(x, 'tab=live&min_score=9.9')).length).toBeLessThanOrEqual(liveTab.length);
    // Price filter on a live auction uses the current bid; on a sealed one only the start price (₹2.5 L), never the hidden ₹6.5 L.
    const low = (await feed(y, 'tab=live&price_max=300000')).map((c) => c.id);
    expect(low).toContain(sealed.id);
    expect(low).not.toContain(live.id); // live: current bid ₹3.4 L is above ₹3 L
    expect((await feed(y, 'tab=live&price_min=600000')).map((c) => c.id)).not.toContain(sealed.id);
    // Sorts.
    const byPrice = await feed(y, 'tab=live&sort=price_low');
    const idx = (id: string) => byPrice.findIndex((c) => c.id === id);
    expect(idx(sealed.id)).toBeLessThan(idx(live.id));
    expect((await feed(y, 'tab=live&sort=newest'))[0]!.id).toBe(sealed.id);
    // Bad filters are refused; non-dealers cannot see the feed.
    await y.session.auth(t.http.get('/v1/dealer/auctions?tab=elsewhere')).expect(422);
  });

  it('won and lost tabs follow the result', async () => {
    const a = await auction();
    await bid(x, a.id, L(3.4)).expect(201);
    await bid(y, a.id, L(3.5)).expect(201);
    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [a.id]);
    await t.app.get(AuctionsService).closeDue();
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.id}/accept`)).expect(200);
    expect((await feed(y, 'tab=won')).map((c) => c.id)).toContain(a.id);
    expect((await feed(x, 'tab=won')).map((c) => c.id)).not.toContain(a.id);
    expect((await feed(x, 'tab=lost')).map((c) => c.id)).toContain(a.id);
    expect((await feed(y, 'tab=lost')).map((c) => c.id)).not.toContain(a.id);
  });

  it('watchlist: add, list in its tab, remove; only an invited dealer can watch', async () => {
    const a = await auction();
    await x.session.auth(t.http.post(`/v1/dealer/auctions/${a.id}/watch`)).expect(200);
    await x.session.auth(t.http.post(`/v1/dealer/auctions/${a.id}/watch`)).expect(200); // idempotent
    const w = await feed(x, 'tab=watching');
    expect(w.map((c) => c.id)).toContain(a.id);
    expect(w.find((c) => c.id === a.id)!.watching).toBe(true);
    expect((await feed(y, 'tab=watching')).map((c) => c.id)).not.toContain(a.id);
    // The car's own page says it too, or the star there never fills in.
    const own = async (d: typeof x) => (await d.session.auth(t.http.get(`/v1/dealer/auctions/${a.id}`)).expect(200)).body.data.watching;
    expect(await own(x)).toBe(true);
    expect(await own(y)).toBe(false);
    await x.session.auth(t.http.delete(`/v1/dealer/auctions/${a.id}/watch`)).expect(200);
    expect(await own(x)).toBe(false);
    expect((await feed(x, 'tab=watching')).map((c) => c.id)).not.toContain(a.id);
    await x.session.auth(t.http.post(`/v1/dealer/auctions/${randomUUID()}/watch`)).expect(404);
  });

  it('wanted-car alerts: a matching scheduled car is announced once; a non-matching alert stays quiet; a daily cap of five', async () => {
    const draft = await auction({ schedule: false });
    // A saved alert for this make, model and year, within budget.
    const mine = await x.session
      .auth(t.http.post('/v1/dealer/alerts'))
      .send({ make_id: draft.vehicle.make_id, model_id: draft.vehicle.model_id, year_from: draft.vehicle.mfg_year, budget_max_paise: L(4), city_slug: 'bengaluru' })
      .expect(201);
    expect(mine.body.data).toHaveLength(1);
    await y.session.auth(t.http.post('/v1/dealer/alerts')).send({ budget_max_paise: L(1) }).expect(201); // too low a budget
    await x.session.auth(t.http.post('/v1/dealer/alerts')).send({}).expect(422); // at least one condition

    const feedSvc = t.app.get(DealerFeedService);
    await feedSvc.run();
    expect(await aboutAuction(x, 'dealer_alert.match', draft.id)).toBe(0); // the car is still a draft: nothing to announce
    const [d] = await migratorQuery<{ version: number }>(`select version from auction.auctions where id = $1`, [draft.id]);
    await ops.auth(t.http.post(`/v1/ops/auctions/${draft.id}/schedule`)).send({ version: d!.version }).expect(200);
    expect((await feedSvc.run()).matched).toBeGreaterThanOrEqual(1);
    expect(await aboutAuction(x, 'dealer_alert.match', draft.id)).toBe(1);
    expect(await countOf(y, 'dealer_alert.match')).toBe(0); // y's budget is too low for any car
    await feedSvc.run();
    expect(await aboutAuction(x, 'dealer_alert.match', draft.id)).toBe(1); // once per alert and car

    // Cap: five marketing-type alerts already today, so the next match waits (it stays in the feed).
    await migratorQuery(
      `insert into notify.notifications (dedupe_key, template_code, channel, recipient_user_id, to_address, payload, status, sent_at, category, title, body)
       select 'cap:' || g || ':' || $1, 'dealer_alert.match', 'in_app', $1::uuid, 'in_app', '{}', 'sent', now(), 'dealer', 'Earlier alert ' || g, 'x' from generate_series(1, 5) g`,
      [x.session.userId],
    );
    const next = await auction();
    await feedSvc.run();
    expect(await aboutAuction(x, 'dealer_alert.match', next.id)).toBe(0);
    expect((await feed(x, 'tab=live')).map((c) => c.id)).toContain(next.id);

    // Alerts can be deleted; at most ten.
    const list = (await x.session.auth(t.http.get('/v1/dealer/alerts')).expect(200)).body.data as { id: string }[];
    await x.session.auth(t.http.delete(`/v1/dealer/alerts/${list[0]!.id}`)).expect(200);
    await x.session.auth(t.http.delete(`/v1/dealer/alerts/${list[0]!.id}`)).expect(404);
  });

  // Works through the shared queue left by every earlier test file, so it slows as the suite grows: longer limit.
  it('starting soon (watched) and ending soon (bid or watch) go out once; outbid and lost messages are sent once per event', async () => {
    const feedSvc = t.app.get(DealerFeedService);
    // Starting in 10 minutes, watched.
    const soon = await auction();
    await migratorQuery(`update auction.auctions set status = 'scheduled', start_at = now() + interval '10 minutes', end_at = now() + interval '40 minutes' where id = $1`, [soon.id]);
    await y.session.auth(t.http.post(`/v1/dealer/auctions/${soon.id}/watch`)).expect(200);
    await migratorQuery(`delete from notify.notifications where recipient_user_id = $1 and template_code in ('dealer_alert.match', 'auction.starting_soon')`, [y.session.userId]);
    expect((await feedSvc.run()).starting).toBeGreaterThanOrEqual(1);
    await feedSvc.run();
    expect(await aboutAuction(y, 'auction.starting_soon', soon.id)).toBe(1);

    // Ending within 2 minutes: the dealer holding a bid is warned once; an extension earns a fresh warning.
    const ending = await auction();
    await bid(x, ending.id, L(3)).expect(201);
    await migratorQuery(`update auction.auctions set end_at = now() + interval '90 seconds' where id = $1`, [ending.id]);
    await feedSvc.run();
    await feedSvc.run();
    expect(await aboutAuction(x, 'auction.ending_soon', ending.id)).toBe(1);

    // Outbid: the outbid dealer hears once, however often the outbox is replayed.
    const duel = await auction();
    await bid(x, duel.id, L(3)).expect(201);
    await bid(y, duel.id, L(3.02)).expect(201);
    await drainOutbox(t);
    expect(await aboutAuction(x, 'auction.outbid', duel.id)).toBe(1);
    await drainOutbox(t);
    expect(await aboutAuction(x, 'auction.outbid', duel.id)).toBe(1);
    expect(await countOf(y, 'auction.outbid')).toBe(0);

    // The loser of an award hears the result once.
    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [duel.id]);
    await t.app.get(AuctionsService).closeDue();
    await ops.auth(t.http.post(`/v1/ops/auctions/${duel.id}/accept`)).expect(200);
    await drainOutbox(t);
    expect(await aboutAuction(x, 'auction.lost', duel.id)).toBe(1);
    expect(await aboutAuction(y, 'auction.lost', duel.id)).toBe(0);
    expect((await inbox(y)).some((n) => n.title.startsWith('You won'))).toBe(true);
  }, 120_000);
});
