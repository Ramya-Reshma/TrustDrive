import { PLATE_VISIBLE_SHOTS } from '@trust-drive/domain';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STORAGE, type Storage } from '../media/storage';
import { loadPlateDetectionConfig, loadPlateMaskConfig, PlateDetector, PlateMaskingPipeline, type PlateModel } from '../plate-masking';
import { PlateMaskService } from '../plate-masking/plate-mask.service';
import { activeDealer, certifiedStockCar, makeInspector, uploadFile, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

/**
 * Plate masking in the app flow: raw for the seller and staff, masked (and approved by a person) for buyers and
 * dealers. A fake model stands in for the ONNX one: it "finds" a plate at a fixed place with a chosen confidence.
 */
describe('plate masking in the app: raw for staff, approved masked copies for buyers and dealers', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;
  let dealer: ActiveDealer;
  let svc: PlateMaskService;
  let storage: Storage;
  let score = 0.9;
  let plates = 1;

  const fakeModel: PlateModel = {
    inputSize: 640,
    run: async () => (plates ? [{ box: { x1: 260, y1: 300, x2: 380, y2: 340 }, score }] : []),
  };

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
    dealer = await activeDealer(t, ops, finance, 'Mask Flow Motors');
    svc = t.app.get(PlateMaskService);
    storage = t.app.get<Storage>(STORAGE);
    const env = { PLATE_CONFIDENCE_LOW: '0.25', PLATE_CONFIDENCE_HIGH: '0.6', PLATE_BRAND_LOGO_PATH: '' };
    const detection = loadPlateDetectionConfig(env);
    svc.usePipeline(new PlateMaskingPipeline(new PlateDetector(detection, async () => fakeModel), loadPlateMaskConfig(env), { maxInputPixels: detection.maxInputPixels }));
  });
  afterAll(async () => {
    svc.usePipeline(null);
    await t.close();
  });

  /** The inspection photos of a listing's car, by shot. */
  const shotsOf = (listingId: string) =>
    migratorQuery<{ media_id: string; shot_code: string | null; object_key: string }>(
      `select im.media_id, im.shot_code, m.object_key from listing.listings l
         join inspection.inspection_reports r on r.id = l.inspection_report_id
         join inspection.inspection_media im on im.inspection_id = r.inspection_id
         join media.media_objects m on m.id = im.media_id
        where l.id = $1`,
      [listingId],
    );
  /** Real photo bytes for an original (fixtures store placeholder bytes for inspection shots). */
  async function realPhoto(objectKey: string) {
    const img = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 90, g: 120, b: 160 } } }).jpeg().toBuffer();
    await storage.put('private', objectKey, img, 'image/jpeg');
  }
  const maskOf = async (mediaId: string) =>
    (await migratorQuery<{ id: string; status: string; row_version: number; version: number }>(`select id, status, row_version, version from media.photo_masks where original_media_id = $1 and status <> 'superseded'`, [mediaId]))[0];

  let listing: { id: string; version: number; candidate_photos: { media_id: string; label: string }[] };
  let front: { media_id: string; object_key: string };
  let rear: { media_id: string; object_key: string };
  /** This test's own photos (the queue also holds photos left by other test files). */
  let mine: string[] = [];

  it('the scan queues front, rear, corner and damage photos, already-live ones included; nothing is public yet', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    listing = (await ops.auth(t.http.post('/v1/ops/listings')).send({ inventory_unit_id: car.unitId, price_paise: 61000000, highlights: ['Single owner'] }).expect(201)).body.data;
    // The sample car comes without damage photos; an inspector who adds a car can take up to three.
    const inspector = (await makeInspector(t)).session;
    for (const shot of PLATE_VISIBLE_SHOTS.filter((code) => code.startsWith('damage_')))
      await migratorQuery(
        `insert into inspection.inspection_media (inspection_id, media_id, shot_code, captured_at)
         select r.inspection_id, $2, $3, now() from listing.listings l join inspection.inspection_reports r on r.id = l.inspection_report_id where l.id = $1`,
        [listing.id, await uploadFile(t, inspector, 'inspection'), shot],
      );
    const shots = await shotsOf(listing.id);
    front = shots.find((s) => s.shot_code === 'front')!;
    rear = shots.find((s) => s.shot_code === 'rear')!;
    mine = shots.map((s) => s.media_id);
    await realPhoto(front.object_key);
    await realPhoto(rear.object_key);

    expect(await svc.scan()).toBeGreaterThanOrEqual(6);
    const queued = await migratorQuery<{ original_media_id: string; status: string }>(`select original_media_id, status from media.photo_masks where original_media_id = any($1::uuid[])`, [shots.map((s) => s.media_id)]);
    const queuedShots = shots.filter((s) => queued.some((q) => q.original_media_id === s.media_id)).map((s) => s.shot_code);
    expect(queuedShots.sort()).toEqual([...PLATE_VISIBLE_SHOTS].sort());
    expect(queued.every((q) => q.status === 'pending')).toBe(true);
    expect(await svc.scan()).toBe(0); // queued once only
    expect(listing.candidate_photos.map((p) => p.media_id)).not.toContain(front.media_id);
  });

  it('processing masks the photo but never approves it; a weak or missing plate goes to manual review', async () => {
    score = 0.9;
    await svc.processDue(500, mine);
    expect((await maskOf(front.media_id))!.status).toBe('processed');
    // Placeholder bytes (the other corners): failed attempt, queued again with a back-off, never approved.
    const others = await migratorQuery<{ status: string; attempts: number; last_error_code: string | null }>(
      `select pm.status, pm.attempts, pm.last_error_code from media.photo_masks pm join inspection.inspection_media im on im.media_id = pm.original_media_id
        where im.inspection_id = (select inspection_id from inspection.inspection_media where media_id = $1) and pm.original_media_id not in ($1, $2)`,
      [front.media_id, rear.media_id],
    );
    expect(others.every((o) => o.status === 'pending' && o.attempts === 1 && !!o.last_error_code)).toBe(true);

    // Rear: retried as a new version with a weak plate → masked, flagged for review.
    const r1 = await maskOf(rear.media_id);
    expect(r1!.status).toBe('processed');
    score = 0.4;
    const retried = (await qc.auth(t.http.post(`/v1/ops/plate-masks/${r1!.id}/retry`)).send({ row_version: r1!.row_version }).expect(200)).body.data;
    expect(retried.status).toBe('pending');
    await svc.processDue(500, [rear.media_id]);
    const r2 = (await qc.auth(t.http.get(`/v1/ops/plate-masks/${retried.id}`)).expect(200)).body.data;
    expect(r2.status).toBe('manual_review');
    expect(r2.review_reasons).toContain('low_confidence_plate');
    expect(r2.masked_url).toBeTruthy();

    // No plate at all → manual review without a copy (nothing to approve).
    plates = 0;
    const r3 = (await qc.auth(t.http.post(`/v1/ops/plate-masks/${r2.id}/retry`)).send({ row_version: r2.row_version }).expect(200)).body.data;
    await svc.processDue(500, [rear.media_id]);
    const v3 = (await qc.auth(t.http.get(`/v1/ops/plate-masks/${r3.id}`)).expect(200)).body.data;
    expect(v3.status).toBe('manual_review');
    expect(v3.review_reasons).toEqual(['no_plate_found']);
    expect(v3.masked_url).toBeNull();
    expect(v3.actions).not.toContain('approve');
    await qc.auth(t.http.post(`/v1/ops/plate-masks/${r3.id}/approve`)).send({ row_version: v3.row_version }).expect(409);
    plates = 1;
    score = 0.9;

    const approved = await migratorQuery(`select 1 from media.photo_masks where status = 'public_approved' and original_media_id in ($1, $2)`, [front.media_id, rear.media_id]);
    expect(approved).toHaveLength(0);
  });

  it('staff see the raw original beside the masked copy; dealers and buyers cannot open the review at all', async () => {
    const m = await maskOf(front.media_id);
    const v = (await qc.auth(t.http.get(`/v1/ops/plate-masks/${m!.id}`)).expect(200)).body.data;
    expect(v.original_url).toContain(front.object_key.split('/').pop()!.split('.')[0]);
    expect(v.masked_url).toBeTruthy();
    expect(v.masked_url).not.toBe(v.original_url);
    expect(v.detection.plates[0].confidence).toBeCloseTo(0.9);
    await dealer.session.auth(t.http.get(`/v1/ops/plate-masks/${m!.id}`)).expect(403);
    await t.http.get(`/v1/ops/plate-masks/${m!.id}`).expect(401);

    // Until approved, dealer auction pages leave the front out.
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: 30000000, start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const auc = (await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200)).body.data;
    const view = (await dealer.session.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200)).body.data;
    expect(view.photos.map((p: { label: string }) => p.label)).not.toContain('front');
  });

  it('after a person approves it, buyers get the masked copy (never the original), and the approval is audited', async () => {
    const m = (await maskOf(front.media_id))!;
    const ap = (await qc.auth(t.http.post(`/v1/ops/plate-masks/${m.id}/approve`)).send({ row_version: m.row_version, note: 'Plate fully covered' }).expect(200)).body.data;
    expect(ap.status).toBe('public_approved');
    const audit = await migratorQuery(`select 1 from platform.audit_log where action = 'plate_mask.approved' and entity_id = $1`, [m.id]);
    expect(audit).toHaveLength(1);

    const l = (await ops.auth(t.http.get(`/v1/ops/listings/${listing.id}`)).expect(200)).body.data;
    const cand = l.candidate_photos.find((p: { media_id: string }) => p.media_id === front.media_id);
    expect(cand).toBeTruthy();
    const others: string[] = l.candidate_photos.filter((p: { media_id: string }) => p.media_id !== front.media_id).slice(0, 5).map((p: { media_id: string }) => p.media_id);
    const pub = (await ops.auth(t.http.post(`/v1/ops/listings/${listing.id}/publish`)).send({ version: l.version, photo_media_ids: [front.media_id, ...others], plates_checked: true }).expect(200)).body.data;

    const [row] = await migratorQuery<{ public_key: string; mask_id: string | null }>(`select public_key, mask_id from listing.listing_media where listing_id = $1 and source_media_id = $2`, [listing.id, front.media_id]);
    expect(row!.mask_id).toBe(m.id);
    expect(row!.public_key).not.toContain(front.media_id);
    const published = await storage.read('public', row!.public_key);
    const original = await storage.read('private', front.object_key);
    expect(published).toBeTruthy();
    expect(published!.equals(original!)).toBe(false);

    const detail = (await t.http.get(`/v1/cars/${pub.slug}`).expect(200)).body.data;
    const urls: string[] = detail.photos.map((p: { url: string }) => p.url);
    expect(urls).toHaveLength(6);
    expect(urls[0]).toContain(encodeURIComponent(row!.public_key));
    expect(JSON.stringify(detail)).not.toContain(front.media_id);
    expect(JSON.stringify(detail)).not.toContain(front.object_key);
    listing = { ...listing, version: pub.version };
    (listing as unknown as { slug: string }).slug = pub.slug;
  });

  it('rejecting or re-masking withdraws the photo from buyers at once; a new approval brings the new copy back', async () => {
    const slug = (listing as unknown as { slug: string }).slug;
    const m = (await maskOf(front.media_id))!;
    await qc.auth(t.http.post(`/v1/ops/plate-masks/${m.id}/reject`)).send({ row_version: m.row_version, note: 'x' }).expect(422);
    const rej = (await qc.auth(t.http.post(`/v1/ops/plate-masks/${m.id}/reject`)).send({ row_version: m.row_version, note: 'Edge of the plate shows' }).expect(200)).body.data;
    expect(rej.status).toBe('manual_review');
    expect((await t.http.get(`/v1/cars/${slug}`).expect(200)).body.data.photos).toHaveLength(5);

    // A person corrects the cover: drawn again from the ORIGINAL as a new version, which still needs approval.
    const fixed = (
      await qc
        .auth(t.http.post(`/v1/ops/plate-masks/${m.id}/correct`))
        .send({ row_version: rej.row_version, regions: [[{ x: 240, y: 280 }, { x: 400, y: 280 }, { x: 400, y: 360 }, { x: 240, y: 360 }]] })
        .expect(200)
    ).body.data;
    expect(fixed.version).toBe(m.version + 1);
    expect(fixed.source).toBe('manual');
    expect(fixed.status).toBe('processed');
    expect((await t.http.get(`/v1/cars/${slug}`).expect(200)).body.data.photos).toHaveLength(5);

    await qc.auth(t.http.post(`/v1/ops/plate-masks/${fixed.id}/approve`)).send({ row_version: fixed.row_version }).expect(200);
    const [row] = await migratorQuery<{ public_key: string; mask_id: string }>(`select public_key, mask_id from listing.listing_media where listing_id = $1 and source_media_id = $2`, [listing.id, front.media_id]);
    expect(row!.mask_id).toBe(fixed.id);
    const photos = (await t.http.get(`/v1/cars/${slug}`).expect(200)).body.data.photos as { url: string }[];
    expect(photos).toHaveLength(6);
    expect(photos.map((p) => p.url).join(' ')).toContain(encodeURIComponent(row!.public_key));

    // Dealers now see the approved masked copy of the front, by a signed URL of the copy (not the original).
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: 30000000, start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const auc = (await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200)).body.data;
    const shots = await migratorQuery<{ media_id: string; object_key: string }>(
      `select im.media_id, m.object_key from auction.auctions a join inspection.inspection_reports r on r.id = a.inspection_report_id
         join inspection.inspection_media im on im.inspection_id = r.inspection_id join media.media_objects m on m.id = im.media_id
        where a.id = $1 and im.shot_code = 'front'`,
      [auc.id],
    );
    const f2 = shots[0]!;
    await realPhoto(f2.object_key);
    await svc.scan();
    await svc.processDue(500, [f2.media_id]);
    const m2 = (await maskOf(f2.media_id))!;
    expect(m2.status).toBe('processed');
    const before = (await dealer.session.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200)).body.data;
    expect(before.photos.map((p: { label: string }) => p.label)).not.toContain('front');
    await qc.auth(t.http.post(`/v1/ops/plate-masks/${m2.id}/approve`)).send({ row_version: m2.row_version }).expect(200);
    const view = (await dealer.session.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200)).body.data;
    const frontPhoto = view.photos.find((p: { label: string }) => p.label === 'front');
    expect(frontPhoto).toBeTruthy();
    expect(frontPhoto.url).not.toContain(encodeURIComponent(f2.object_key));
    expect(frontPhoto.url).toContain('masked');
  });

  it('only staff with the review permission can approve; the database refuses an approval with no person behind it', async () => {
    const m = (await maskOf(rear.media_id))!;
    await ops.auth(t.http.post(`/v1/ops/plate-masks/${m.id}/approve`)).send({ row_version: m.row_version }).expect(403);
    await expect(migratorQuery(`update media.photo_masks set status = 'public_approved' where id = $1`, [m.id])).rejects.toThrow();
  });

  it('the hand-written undo file removes the masking tables cleanly (tested inside a rolled-back transaction)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const down = readFileSync(join(__dirname, '../db/migrations-down/0035_plate_masking.down.sql'), 'utf8');
    const pg = (await import('pg')).default;
    const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL_MIGRATOR });
    await c.connect();
    try {
      await c.query('begin');
      await c.query(down);
      const r = await c.query<{ t: string | null; cols: number }>(
        `select to_regclass('media.photo_masks')::text as t,
                (select count(*)::int from information_schema.columns where table_schema = 'listing' and table_name = 'listing_media' and column_name = 'mask_id') as cols`,
      );
      expect(r.rows[0]).toEqual({ t: null, cols: 0 });
    } finally {
      await c.query('rollback');
      await c.end();
    }
    expect((await migratorQuery(`select to_regclass('media.photo_masks')::text as t`))[0]).toEqual({ t: 'media.photo_masks' });
  });
});
