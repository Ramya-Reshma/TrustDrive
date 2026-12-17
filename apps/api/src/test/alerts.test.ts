import type { SavedSearchView } from '@trust-drive/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certifiedStockCar, drainOutbox } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

const PRICE = 55500000; // ₹5,55,000

describe('saved searches and price alerts', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, pricing] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'pricing_manager')]);
    // Cars published by other test files are not this test's business: sent later, they would match the searches saved below.
    await drainOutbox(t);
  });
  afterAll(async () => {
    await t.close();
  });

  /** A 2021 Hyundai Creta in Bengaluru, listed and published at PRICE. */
  async function publish() {
    const car = await certifiedStockCar(t, ops, qc);
    const created = (await ops.auth(t.http.post('/v1/ops/listings')).send({ inventory_unit_id: car.unitId, price_paise: PRICE }).expect(201)).body.data;
    const photos = created.candidate_photos.slice(0, 5).map((p: { media_id: string }) => p.media_id);
    return (await ops.auth(t.http.post(`/v1/ops/listings/${created.id}/publish`)).send({ version: created.version, photo_media_ids: photos, plates_checked: true }).expect(200)).body.data as { id: string; slug: string; version: number; title: string };
  }
  const titles = async (s: Session) => ((await s.auth(t.http.get('/v1/me/notifications')).expect(200)).body.data.items as { title: string }[]).map((i) => i.title);

  it('a new matching car alerts the saved search; a price drop alerts wishlisters and searches it now fits', async () => {
    const [match, budget, other] = await Promise.all([login(t, randomPhone()), login(t, randomPhone()), login(t, randomPhone())]);
    const saved = (await match.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { make: 'hyundai', city: 'bengaluru', price_max: 60000000, year_min: 2020 } }).expect(201)).body.data as SavedSearchView;
    expect(saved).toMatchObject({ name: 'Hyundai · under ₹6 L · 2020 or newer · Bengaluru', alert: true });
    await match.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { make: 'hyundai', city: 'bengaluru', price_max: 60000000, year_min: 2020 } }).expect(422); // same again
    await budget.auth(t.http.post('/v1/me/saved-searches')).send({ name: 'Cheap Creta', filters: { make: 'hyundai', price_max: 54000000 } }).expect(201);
    await other.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { make: 'hyundai', fuel: 'diesel' } }).expect(201);
    await match.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { price_min: 70000000, price_max: 60000000 } }).expect(422);

    const l = await publish();
    await drainOutbox(t);
    expect(await titles(match)).toContain(`New: ${l.title}, ₹5,55,000`);
    expect((await titles(budget)).some((x) => x.includes(l.title))).toBe(false); // above their budget
    expect((await titles(other)).some((x) => x.includes(l.title))).toBe(false); // petrol, not diesel
    const mine = (await match.auth(t.http.get('/v1/me/saved-searches')).expect(200)).body.data as SavedSearchView[];
    expect(mine[0]!.matching_now).toBeGreaterThanOrEqual(1);

    // A wishlister and the "cheap" search hear about the drop; a rise tells nobody.
    const fan = await login(t, randomPhone());
    await fan.auth(t.http.put(`/v1/listings/${l.id}/wishlist`)).expect(200);
    const down = (await pricing.auth(t.http.post(`/v1/ops/listings/${l.id}/price`)).send({ version: l.version, price_paise: 53500000, reason: 'Weekend offer' }).expect(200)).body.data;
    await drainOutbox(t);
    expect(await titles(fan)).toContain(`Price drop: ${l.title}`);
    expect(await titles(budget)).toContain(`Now in your budget: ${l.title}`);
    // The first search already heard about this car; not told again.
    expect((await titles(match)).filter((x) => x.includes(l.title))).toHaveLength(1);
    await pricing.auth(t.http.post(`/v1/ops/listings/${l.id}/price`)).send({ version: down.version, price_paise: 54500000, reason: 'Back up' }).expect(200);
    await drainOutbox(t);
    expect((await titles(fan)).filter((x) => x.startsWith('Price drop'))).toHaveLength(1);
  }, 120_000);

  it('alerts can be switched off; a daily cap; at most ten saved searches', async () => {
    const quiet = await login(t, randomPhone());
    const busy = await login(t, randomPhone());
    const s = (await quiet.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { make: 'hyundai', city: 'bengaluru' } }).expect(201)).body.data as SavedSearchView;
    await quiet.auth(t.http.patch(`/v1/me/saved-searches/${s.id}`)).send({ alert: false }).expect(200);
    await busy.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { make: 'hyundai', city: 'bengaluru' } }).expect(201);
    // The busy buyer already had five alerts today.
    await migratorQuery(
      `insert into notify.notifications (dedupe_key, template_code, channel, recipient_user_id, to_address, payload, status, sent_at, category, title, body)
       select 'cap-test:' || g || ':' || $1, 'saved_search.match', 'in_app', $1::uuid, 'in_app', '{}', 'sent', now(), 'buying', 'Earlier alert ' || g, 'x' from generate_series(1, 5) g`,
      [busy.userId],
    );
    const l = await publish();
    await drainOutbox(t);
    expect((await titles(quiet)).some((x) => x.includes(l.title))).toBe(false);
    expect((await titles(busy)).some((x) => x.includes(l.title))).toBe(false);

    for (let i = 0; i < 9; i++) await quiet.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { price_max: (i + 1) * 10000000 } }).expect(201);
    await quiet.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { price_max: 999000000 } }).expect(409);
    await quiet.auth(t.http.delete(`/v1/me/saved-searches/${s.id}`)).expect(204);
    await quiet.auth(t.http.post('/v1/me/saved-searches')).send({ filters: { price_max: 999000000 } }).expect(201);
    // Someone else's search cannot be changed.
    await busy.auth(t.http.delete(`/v1/me/saved-searches/${s.id}`)).expect(404);
  }, 120_000);
});
