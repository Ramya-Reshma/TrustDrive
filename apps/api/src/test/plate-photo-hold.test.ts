import { isOutsiderVisibleShot, PLATE_VISIBLE_SHOTS } from '@trust-drive/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeDealer, certifiedStockCar, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

/**
 * Without an approved masked copy, front, rear and 45° corner photos show the number plate, so buyers and dealers never
 * see them: not offered or accepted for publishing, hidden on cars already live, and left off dealer auction pages.
 * Other photos are unchanged. (The verified-listing route is covered in verified-final.test.ts.)
 */
describe('plate-showing photos are held back from buyers and dealers (until a masked copy is approved)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;
  let dealer: ActiveDealer;
  const plateLabels = PLATE_VISIBLE_SHOTS.map((s) => s.replace(/_/g, ' '));

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
    dealer = await activeDealer(t, ops, finance, 'Plate Hold Motors');
  });
  afterAll(async () => {
    await t.close();
  });

  const shotsOf = (listingId: string) =>
    migratorQuery<{ media_id: string; shot_code: string | null }>(
      `select im.media_id, im.shot_code from listing.listings l
         join inspection.inspection_reports r on r.id = l.inspection_report_id
         join inspection.inspection_media im on im.inspection_id = r.inspection_id
        where l.id = $1`,
      [listingId],
    );

  it('the rule: front, rear and the four corners are held back; documents too; everything else is shown', () => {
    for (const s of ['front', 'rear', 'front_left', 'front_right', 'rear_left', 'rear_right', 'reg_plate', 'vin_plate', 'keys']) expect(isOutsiderVisibleShot(s)).toBe(false);
    for (const s of ['left', 'right', 'roof', 'dashboard', 'odometer', 'front_seats', 'rear_seats', 'boot', 'engine_bay', 'tyre_front_left', null]) expect(isOutsiderVisibleShot(s)).toBe(true);
  });

  it('a stock listing never offers or accepts them, and only other views reach the public site', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const l = (await ops.auth(t.http.post('/v1/ops/listings')).send({ inventory_unit_id: car.unitId, price_paise: 55000000, highlights: ['Single owner'] }).expect(201)).body.data;
    const labels: string[] = l.candidate_photos.map((p: { label: string }) => p.label);
    expect(labels.length).toBeGreaterThanOrEqual(6);
    expect(labels.filter((x) => plateLabels.includes(x))).toEqual([]);
    expect(labels).toEqual(expect.arrayContaining(['left', 'right', 'dashboard']));

    const shots = await shotsOf(l.id);
    const front = shots.find((s) => s.shot_code === 'front')!.media_id;
    const rear = shots.find((s) => s.shot_code === 'rear')!.media_id;
    const ok: string[] = l.candidate_photos.slice(0, 6).map((p: { media_id: string }) => p.media_id);
    const refused = await ops.auth(t.http.post(`/v1/ops/listings/${l.id}/publish`)).send({ version: l.version, photo_media_ids: [front, ...ok], plates_checked: true }).expect(422);
    expect(refused.body.error.message).toMatch(/only once their masked copy is approved/);

    const pub = (await ops.auth(t.http.post(`/v1/ops/listings/${l.id}/publish`)).send({ version: l.version, photo_media_ids: ok, plates_checked: true }).expect(200)).body.data;
    const published = await migratorQuery<{ source_media_id: string }>(`select source_media_id from listing.listing_media where listing_id = $1`, [l.id]);
    expect(published.map((p) => p.source_media_id).sort()).toEqual([...ok].sort());
    expect(published.map((p) => p.source_media_id)).not.toContain(rear);

    // A car published before the hotfix: its front and rear photos were copied out, front first as the cover.
    await migratorQuery(`update listing.listing_media set position = position + 10 where listing_id = $1`, [l.id]);
    await migratorQuery(
      `insert into listing.listing_media (listing_id, source_media_id, public_key, label, position) values ($1, $2, $3, 'front', 0), ($1, $4, $5, 'rear', 1)`,
      [l.id, front, `l/${l.id}/${front}.jpg`, rear, `l/${l.id}/${rear}.jpg`],
    );
    const detail = (await t.http.get(`/v1/cars/${pub.slug}`).expect(200)).body.data;
    const urls: string[] = detail.photos.map((p: { url: string }) => p.url);
    expect(urls).toHaveLength(6);
    expect(urls.join(' ')).not.toContain(front);
    expect(urls.join(' ')).not.toContain(rear);
    const cards = (await t.http.get('/v1/cars?sort=newest&limit=50').expect(200)).body.data as { slug: string; cover_url: string | null }[];
    const card = cards.find((c) => c.slug === pub.slug)!;
    expect(card.cover_url).toBeTruthy();
    expect(card.cover_url).not.toContain(front);
    expect(card.cover_url).toContain(ok[0]);
    // Staff still see everything that was published, so they know what to re-process.
    const admin = (await ops.auth(t.http.get(`/v1/ops/listings/${l.id}`)).expect(200)).body.data;
    expect(admin.photos.map((p: { media_id: string }) => p.media_id)).toEqual(expect.arrayContaining([front, rear]));
  });

  it('dealer auction pages leave them out and keep every other photo', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops
      .auth(t.http.post('/v1/ops/auctions'))
      .send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: 30000000, start_at: new Date().toISOString(), duration_minutes: 30 })
      .expect(201);
    const auc = (await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200)).body.data;
    const view = (await dealer.session.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200)).body.data;
    const labels: string[] = view.photos.map((p: { label: string }) => p.label);
    expect(labels.length).toBeGreaterThanOrEqual(6);
    expect(labels.filter((x) => plateLabels.includes(x))).toEqual([]);
    expect(labels).toEqual(expect.arrayContaining(['left', 'right', 'front seats', 'rear seats']));
  });
});
