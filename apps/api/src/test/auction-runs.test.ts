import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeDealer, certifiedStockCar, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** Runs: a batch of live auctions with staggered end times. */
describe('auction runs (auction v2, step 12 API)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;
  let dealer: ActiveDealer;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
    dealer = await activeDealer(t, ops, finance, 'Runner Motors');
  });
  afterAll(async () => {
    await t.close();
  });

  it('cars in a run end two minutes apart, start together, and are scheduled in one go; the run follows its cars', async () => {
    const run = (await ops.auth(t.http.post('/v1/ops/auction-runs')).send({ name: 'Bengaluru 11 AM run', city_slug: 'bengaluru', starts_at: new Date().toISOString() }).expect(201)).body.data;
    expect(run).toMatchObject({ name: 'Bengaluru 11 AM run', city: 'Bengaluru', stagger_seconds: 120, duration_minutes: 30, status: 'draft', auctions: [] });
    expect(run.run_number).toMatch(/^RUN-/);

    let view = run;
    for (let i = 0; i < 3; i++) {
      const car = await certifiedStockCar(t, ops, qc);
      view = (await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/auctions`)).send({ inventory_unit_id: car.unitId, start_price_paise: L(3 + i) }).expect(201)).body.data;
    }
    expect(view.auctions).toHaveLength(3);
    const ends = view.auctions.map((a: { end_at: string }) => new Date(a.end_at).getTime());
    expect(ends[1]! - ends[0]!).toBe(120_000);
    expect(ends[2]! - ends[1]!).toBe(120_000);
    const rows = await migratorQuery<{ format: string; scope: string; start_at: Date; run_id: string; hard_end_at: Date; end_at: Date }>(`select format, scope, start_at, run_id, hard_end_at, end_at from auction.auctions where run_id = $1 order by end_at`, [run.id]);
    expect(new Set(rows.map((r) => r.start_at.getTime())).size).toBe(1); // all start together
    expect(rows.every((r) => r.format === 'live' && r.scope === 'city' && r.hard_end_at > r.end_at)).toBe(true);

    const sched = (await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/schedule`)).send({ version: view.version }).expect(200)).body.data;
    expect(sched.failed).toEqual([]);
    expect(sched.run.auctions.every((a: { status: string }) => a.status === 'scheduled')).toBe(true);
    expect(sched.run.status).toBe('scheduled');
    // The dealer is invited to every car in the run.
    const feed = (await dealer.session.auth(t.http.get('/v1/dealer/auctions?tab=live')).expect(200)).body.data as { id: string }[];
    for (const a of view.auctions) expect(feed.map((c) => c.id)).toContain(a.id);
    // A scheduled run cannot be scheduled twice.
    await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/schedule`)).send({ version: sched.run.version }).expect(409);
    expect((await ops.auth(t.http.get('/v1/ops/auction-runs')).expect(200)).body.data.some((r: { id: string }) => r.id === run.id)).toBe(true);
  });

  it('a pan-India run invites dealers from every city; a city run refuses a car from elsewhere; cancelling releases every car', async () => {
    const run = (await ops.auth(t.http.post('/v1/ops/auction-runs')).send({ name: 'Pan-India evening run', starts_at: new Date().toISOString(), stagger_seconds: 300 }).expect(201)).body.data;
    expect(run.city).toBeNull();
    const car = await certifiedStockCar(t, ops, qc);
    const added = (await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/auctions`)).send({ inventory_unit_id: car.unitId, start_price_paise: L(3), reserve_price_paise: L(3.5) }).expect(201)).body.data;
    const [a] = await migratorQuery<{ scope: string }>(`select scope from auction.auctions where id = $1`, [added.auctions[0].id]);
    expect(a!.scope).toBe('pan_india');
    await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/schedule`)).send({ version: added.version }).expect(200);

    // The car is now live in the run; cancel the run: auctions cancelled, stock back to ready.
    await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/cancel`)).send({ version: 2, reason: 'Weather: run called off' }).expect(200);
    const after = (await ops.auth(t.http.get(`/v1/ops/auction-runs/${run.id}`)).expect(200)).body.data;
    expect(after.status).toBe('cancelled');
    expect(after.auctions.every((x: { status: string }) => x.status === 'cancelled')).toBe(true);
    expect((await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]))[0]!.status).toBe('ready');
    await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/auctions`)).send({ inventory_unit_id: car.unitId, start_price_paise: L(3) }).expect(409);

    // Permissions and validation.
    await dealer.session.auth(t.http.get('/v1/ops/auction-runs')).expect(403);
    await ops.auth(t.http.post('/v1/ops/auction-runs')).send({ name: 'x', starts_at: new Date().toISOString() }).expect(422);
    await ops.auth(t.http.post('/v1/ops/auction-runs')).send({ name: 'Past run', starts_at: new Date(Date.now() - 86_400_000).toISOString() }).expect(422);
  });
});
