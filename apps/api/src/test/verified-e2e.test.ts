/**
 * TrustDrive verified listings (ADR 0016). Phase 9: the spec's mandatory end-to-end scenario, step by step, against
 * the real API and database, and its negative scenarios.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pdfStrings } from '../listing/report-pdf.service';
import { drainOutbox, makeInspector, sellerPhotos, submitVerifiedListing, TEST_EXIF_MARKER, uploadFile, verifiedReadyForDecision, type Inspector } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- superagent's parser types its response loosely
const binary = (res: any, cb: (err: Error | null, body: any) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};
const ITEMS = [
  'exterior_condition',
  'tyre_condition',
  'interior_condition',
  'engine_condition',
  'mechanical_condition',
  'odometer_reading',
  'document_verification',
  'ownership_verification',
  'accident_history',
  'additional_observations',
];
const SELLER_NAME = 'Meena Sundaram';
const SELLER_PHONE = '9123456780';
const PRIVATE_NOTE = 'Seller mentioned a loan on the car';

async function titles(userId: string): Promise<string[]> {
  return (await migratorQuery<{ title: string }>(`select title from notify.notifications where recipient_user_id = $1 and channel = 'in_app' order by created_at`, [userId])).map((r) => r.title);
}

describe('TrustDrive verified listings: the mandatory end-to-end scenario (phase 9)', () => {
  let t: TestApp;
  let admin: Session;
  let qc: Session;
  let inspector: Inspector;
  let other: Inspector;

  beforeAll(async () => {
    t = await bootApp();
    admin = await loginStaff(t, 'admin');
    qc = await loginStaff(t, 'qc_reviewer');
    inspector = await makeInspector(t);
    other = await makeInspector(t);
  });
  afterAll(async () => t?.close());

  const sub = async (id: string) => (await admin.auth(t.http.get(`/v1/ops/verified/${id}`)).expect(200)).body.data;
  const fetchBytes = async (signedUrl: string) => {
    const u = new URL(signedUrl);
    return (await t.http.get(u.pathname + u.search).buffer(true).parse(binary).expect(200)).body as Buffer;
  };

  it('runs the 19 steps from seller to buyer download', async () => {
    // 1. Seller registers and logs in (phone and one-time code; the first sign-in creates the account).
    const sellerPhone = randomPhone();
    const seller = await login(t, sellerPhone);
    const me = (await seller.auth(t.http.get('/v1/me')).expect(200)).body.data;
    expect(me).toMatchObject({ id: seller.userId, is_staff: false });

    // 2 and 3. Seller submits the vehicle information with the 20 original photographs.
    const photos = await sellerPhotos(t, seller);
    expect(photos).toHaveLength(20);
    const registration = randomRegistration();
    const [m] = await migratorQuery<{ make_id: string; model_id: string }>(`select make_id, id as model_id from vehicle.models order by name limit 1`);
    const submitted = (
      await seller
        .auth(t.http.post('/v1/me/listing-submissions'))
        .set('Idempotency-Key', randomUUID())
        .send({
          registration: `${registration.slice(0, 2)} ${registration.slice(2, 4)} ${registration.slice(4)}`,
          seller_name: SELLER_NAME,
          contact_phone: SELLER_PHONE,
          ...m,
          mfg_year: 2020,
          km_driven: 36000,
          owner_number: 1,
          fuel: 'diesel',
          city_slug: 'bengaluru',
          expected_price_paise: 900000_00,
          photos,
        })
        .expect(201)
    ).body.data;
    const id = submitted.id;

    // 4. The system generates a permanent TrustDrive id (TD-NNNNNN), stored apart from the registration.
    expect(submitted.td_number).toMatch(/^TD-\d{6}$/);
    const [veh] = await migratorQuery<{ td_number: string; registration_normalized: string }>(
      `select v.td_number, v.registration_normalized from vehicle.vehicles v join acquisition.listing_submissions s on s.vehicle_id = v.id where s.id = $1`,
      [id],
    );
    expect(veh).toEqual({ td_number: submitted.td_number, registration_normalized: registration });
    await expect(migratorQuery(`update vehicle.vehicles set td_number = 'TD-999999' where td_number = $1`, [submitted.td_number])).rejects.toThrow(/permanent/);
    const td = submitted.td_number as string;

    // 5. Admin receives the submission.
    await drainOutbox(t);
    expect(await titles(admin.userId)).toContain(`New car to verify: ${td}`);
    const queue = (await admin.auth(t.http.get('/v1/ops/verified')).query({ status: 'pending_admin_review' }).expect(200)).body.data;
    expect(queue.map((x: { id: string }) => x.id)).toContain(id);

    // 6. Admin views the registration number and the TrustDrive id (and the seller's 20 originals).
    let v = await sub(id);
    expect(v).toMatchObject({ td_number: td, registration, seller_name: SELLER_NAME, seller_phone: `+91${SELLER_PHONE}` });
    expect(v.photos.map((p: { media_id: string }) => p.media_id)).toEqual(photos.map((p) => p.media_id));

    // 7. Admin adjusts and saves the final agreed price (with full history).
    v = (await admin.auth(t.http.post(`/v1/ops/verified/${id}/start-review`)).send({ version: v.version }).expect(200)).body.data;
    v = (await admin.auth(t.http.put(`/v1/ops/verified/${id}/final-price`)).send({ version: v.version, final_price_paise: 880000_00, remark: 'Agreed after the call' }).expect(200)).body.data;
    v = (await admin.auth(t.http.put(`/v1/ops/verified/${id}/final-price`)).send({ version: v.version, final_price_paise: 870000_00, remark: 'Seller accepted 8.7 L' }).expect(200)).body.data;
    expect(v.final_price_paise).toBe(870000_00);
    expect(v.price_history.filter((p: { field: string }) => p.field === 'final')).toEqual([
      expect.objectContaining({ previous_paise: null, new_paise: 880000_00, remark: 'Agreed after the call', by: expect.any(String), at: expect.any(String) }),
      expect.objectContaining({ previous_paise: 880000_00, new_paise: 870000_00, remark: 'Seller accepted 8.7 L' }),
    ]);

    // 8. Admin assigns an inspector.
    v = (
      await admin
        .auth(t.http.post(`/v1/ops/verified/${id}/assign-inspector`))
        .send({ version: v.version, inspector_id: inspector.session.userId, scheduled_start: new Date(Date.now() + 86_400_000).toISOString(), address: '5 Indiranagar 2nd Stage, Bengaluru', instructions: 'Check the odometer against the seller photo' })
        .expect(200)
    ).body.data;
    expect(v.status).toBe('inspector_assigned');
    const jobId = v.inspection.job_id as string;

    // 9. Inspector logs in and receives the assignment.
    await drainOutbox(t);
    expect((await titles(inspector.session.userId)).some((x) => x.startsWith('New inspection:') && x.includes(td))).toBe(true);
    const jobs = (await inspector.session.auth(t.http.get('/v1/inspector/jobs')).expect(200)).body.data;
    expect(jobs.map((j: { id: string }) => j.id)).toContain(jobId);

    // 10. Inspector sees both identifiers and the exact 20 original seller photos (same files, byte for byte).
    const job = (await inspector.session.auth(t.http.get(`/v1/inspector/jobs/${jobId}`)).expect(200)).body.data;
    expect(job).toMatchObject({ td_number: td, registration, instructions: 'Check the odometer against the seller photo' });
    expect(job.seller_photos.map((p: { media_id: string }) => p.media_id)).toEqual(photos.map((p) => p.media_id));
    const asInspector = await fetchBytes((await inspector.session.auth(t.http.get(`/v1/media/${photos[0]!.media_id}/url`)).expect(200)).body.data.url);
    const asSeller = await fetchBytes((await seller.auth(t.http.get(`/v1/media/${photos[0]!.media_id}/url`)).expect(200)).body.data.url);
    expect(createHash('sha256').update(asInspector).digest('hex')).toBe(createHash('sha256').update(asSeller).digest('hex'));
    expect(asInspector.includes(Buffer.from(TEST_EXIF_MARKER))).toBe(true); // untouched original

    // 11. Inspector completes the physical inspection and uploads additional photos.
    const ins = inspector.session;
    await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/start`)).send({ lat: 12.97, lng: 77.64, accuracy_m: 10 }).expect(200);
    expect((await sub(id)).status).toBe('inspection_in_progress');
    await ins
      .auth(t.http.put(`/v1/inspector/jobs/${jobId}/report`))
      .send({
        registration_seen: registration,
        odometer_km: 36120,
        answers: ITEMS.map((item_code) => ({ item_code, severity: item_code === 'tyre_condition' ? 'minor' : 'ok', note: item_code === 'tyre_condition' ? 'Front tyres at 40%' : null })),
        notes: PRIVATE_NOTE,
        public_remarks: 'Clean diesel, one owner, full service history.',
      })
      .expect(200);
    const odo = await uploadFile(t, ins, 'inspection', 'image/jpeg', { realImage: true });
    const extra1 = await uploadFile(t, ins, 'inspection', 'image/jpeg', { realImage: true });
    const extra2 = await uploadFile(t, ins, 'inspection', 'image/jpeg', { realImage: true });
    await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/photos`)).send({ media_id: odo, shot_code: 'odometer' }).expect(200);
    await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/photos`)).send({ media_id: extra1, shot_code: 'extra' }).expect(200);
    await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/photos`)).send({ media_id: extra2, shot_code: 'extra' }).expect(200);

    // 12. Inspector submits the report (QC then approves it, as for every inspection).
    const done = (await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/submit`)).expect(200)).body.data;
    expect(done.inspection.status).toBe('submitted');
    expect((await sub(id)).status).toBe('inspection_completed');
    const claimed = await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspection.id}/qc/claim`)).expect(200);
    await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspection.id}/qc/decision`)).send({ version: claimed.body.data.version, outcome: 'approved' }).expect(200);

    // 13. Admin reviews the report.
    v = await sub(id);
    expect(v.status).toBe('pending_final_approval');
    expect(v.report).toMatchObject({ registration_matches: true, odometer_km: 36120, notes: PRIVATE_NOTE, public_remarks: 'Clean diesel, one owner, full service history.' });
    expect(v.report.items).toHaveLength(10);
    expect(v.report.items.find((i: { code: string }) => i.code === 'tyre_condition')).toMatchObject({ condition: 'Average' });
    expect(v.report.photos.map((p: { media_id: string }) => p.media_id)).toEqual([odo, extra1, extra2]);
    expect(v.report.report.overall_score).toBeGreaterThan(0);

    // 14 and 15. Admin approves; the car is published for buyers automatically.
    const approved = (
      await admin
        .auth(t.http.post(`/v1/ops/verified/${id}/approve`))
        .send({ version: v.version, photo_media_ids: [...photos.slice(2, 10).map((p) => p.media_id), extra1], public_remarks: 'Clean diesel, one owner, full service history.', highlights: ['Single owner', 'Diesel'], plates_checked: true })
        .expect(200)
    ).body.data;
    expect(approved.status).toBe('published');
    expect(approved.history.slice(-2).map((h: { to_status: string }) => h.to_status)).toEqual(['approved', 'published']);
    await drainOutbox(t);
    await drainOutbox(t);
    const slug = approved.listing.slug as string;
    const cards = (await t.http.get('/v1/cars').query({ listed_by: 'trustdrive', limit: 50 }).expect(200)).body.data;
    const card = cards.find((c: { slug: string }) => c.slug === slug);
    expect(card).toMatchObject({ channel: 'verified', price_paise: 870000_00 });

    // 16. Buyer sees TrustDrive branding instead of the registration number and the internal id.
    const buyer = await login(t, randomPhone());
    const page = (await buyer.auth(t.http.get(`/v1/cars/${slug}`)).expect(200)).body.data;
    expect(page.channel).toBe('verified');
    expect(page.verified.listed_by).toBe('TrustDrive');
    expect(page.registration_masked).toBeNull();
    const shown = JSON.stringify({ card, page });
    for (const x of [registration, registration.slice(0, 4), td, td.replace('-', '')]) expect(shown).not.toContain(x);

    // 17. Buyer cannot reach the seller's contact details, anywhere.
    for (const x of [SELLER_NAME, 'Meena', SELLER_PHONE, sellerPhone.slice(-10), PRIVATE_NOTE]) expect(shown).not.toContain(x);
    await buyer.auth(t.http.get(`/v1/ops/verified/${id}`)).expect(403);
    await buyer.auth(t.http.get(`/v1/me/listing-submissions/${id}`)).expect(404);
    await buyer.auth(t.http.get(`/v1/media/${photos[0]!.media_id}/url`)).expect(404);

    // 18. Buyer downloads the TrustDrive-branded PDF.
    expect(page.report_pdf_url).toBe(`/v1/cars/${slug}/report.pdf`);
    const res = await buyer.auth(t.http.get(page.report_pdf_url)).buffer(true).parse(binary).expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="TrustDrive-report-/);
    const pdf = res.body as Buffer;

    // 19. The PDF has the vehicle details and the approved inspection results, and no private identifier or seller data.
    const text = pdfStrings(pdf);
    for (const x of ['TRUST', 'DRIVE', 'LISTED BY TRUSTDRIVE', page.title, 'Rs. 8,70,000', '36,120 km', 'Diesel', 'Bengaluru', 'Single owner', 'The 10 checks', 'Tyre condition', 'Average', 'Clean diesel, one owner, full service history.']) {
      expect(text).toContain(x);
    }
    for (const x of [registration, registration.slice(0, 4), td, td.replace('-', ''), SELLER_NAME, 'Meena', SELLER_PHONE, PRIVATE_NOTE, 'Front tyres at 40%', 'Seller accepted']) {
      expect(text).not.toContain(x);
    }
    expect(pdf.includes(Buffer.from(TEST_EXIF_MARKER))).toBe(false);
  });

  // ---------------------------------------------------------------- negative scenarios
  it('rejected and pending vehicles never appear in buyer listings', async () => {
    const price = 777_777_00;
    const pending = await verifiedReadyForDecision(t, { admin, qc, inspector }, { pricePaise: price });
    const rejected = await verifiedReadyForDecision(t, { admin, qc, inspector }, { pricePaise: price });
    await admin.auth(t.http.post(`/v1/ops/verified/${rejected.id}/reject`)).send({ version: (await sub(rejected.id)).version, reason: 'Flood damage found' }).expect(200);
    const early = await submitVerifiedListing(t); // still waiting for review
    await drainOutbox(t);

    const found = (await t.http.get('/v1/cars').query({ price_min: price, price_max: price, limit: 50 }).expect(200)).body.data;
    expect(found).toEqual([]);
    const listings = await migratorQuery(`select l.id from listing.listings l join acquisition.listing_submissions s on s.vehicle_id = l.vehicle_id where s.id = any($1)`, [[pending.id, rejected.id, early.id]]);
    expect(listings).toEqual([]);
    expect((await sub(pending.id)).status).toBe('pending_final_approval');
    expect((await sub(rejected.id)).status).toBe('rejected');
    // A rejected car can't be approved or published afterwards.
    const r = await sub(rejected.id);
    await admin.auth(t.http.post(`/v1/ops/verified/${rejected.id}/approve`)).send({ version: r.version, photo_media_ids: r.photos.slice(0, 4).map((p: { media_id: string }) => p.media_id), plates_checked: true }).expect(409);
    await admin.auth(t.http.post(`/v1/ops/verified/${rejected.id}/publish`)).send({ version: r.version }).expect(409);
  });

  it('inspectors cannot reach cars assigned to someone else', async () => {
    const s = await submitVerifiedListing(t);
    let v = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: (await sub(s.id)).version }).expect(200)).body.data;
    v = (
      await admin
        .auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`))
        .send({ version: v.version, inspector_id: inspector.session.userId, scheduled_start: new Date(Date.now() + 86_400_000).toISOString(), address: '9 Church Street, Bengaluru' })
        .expect(200)
    ).body.data;
    const jobId = v.inspection.job_id;
    expect((await other.session.auth(t.http.get('/v1/inspector/jobs')).expect(200)).body.data.map((j: { id: string }) => j.id)).not.toContain(jobId);
    await other.session.auth(t.http.get(`/v1/inspector/jobs/${jobId}`)).expect(404);
    await other.session.auth(t.http.post(`/v1/inspector/jobs/${jobId}/start`)).send({ lat: 12.9, lng: 77.6, accuracy_m: 10 }).expect(404);
    await other.session.auth(t.http.get(`/v1/media/${v.photos[0].media_id}/url`)).expect(404);
    const pull = (await other.session.auth(t.http.get('/v1/inspector/sync')).set('X-Device-Id', other.deviceId).expect(200)).body.data;
    expect(pull.jobs.map((j: { id: string }) => j.id)).not.toContain(jobId);
  });

  it('buyers cannot reach private seller or inspection data', async () => {
    const s = await verifiedReadyForDecision(t, { admin, qc, inspector });
    const v = await sub(s.id);
    const buyer = await login(t, randomPhone());
    await buyer.auth(t.http.get(`/v1/ops/verified/${s.id}`)).expect(403);
    await buyer.auth(t.http.get('/v1/ops/verified')).expect(403);
    await buyer.auth(t.http.get(`/v1/me/listing-submissions/${s.id}`)).expect(404);
    await buyer.auth(t.http.get(`/v1/media/${v.photos[0].media_id}/url`)).expect(404);
    await buyer.auth(t.http.get(`/v1/media/${v.report.photos[0].media_id}/url`)).expect(404);
    await buyer.auth(t.http.get(`/v1/ops/inspections/${v.report.inspection_id}`)).expect(403);
    await buyer.auth(t.http.get(`/v1/ops/vehicles/${v.vehicle_id}/history`)).expect((r) => expect([403, 404]).toContain(r.status));
    await buyer.auth(t.http.get(`/v1/inspector/jobs/${v.inspection.job_id}`)).expect(403);
    const mine = (await buyer.auth(t.http.get('/v1/me/listing-submissions')).expect(200)).body.data;
    expect(mine).toEqual([]);
  });

  it('only an admin approves or publishes, through the verified-listing route only', async () => {
    const s = await verifiedReadyForDecision(t, { admin, qc, inspector });
    const v = await sub(s.id);
    const body = { version: v.version, photo_media_ids: v.photos.slice(0, 4).map((p: { media_id: string }) => p.media_id), plates_checked: true };
    const buyer = await login(t, randomPhone());
    for (const who of [buyer, s.seller, inspector.session, qc]) {
      await who.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send(body).expect(403);
      await who.auth(t.http.post(`/v1/ops/verified/${s.id}/publish`)).send({ version: v.version }).expect(403);
    }
    await t.http.post(`/v1/ops/verified/${s.id}/approve`).send(body).expect(401);
    expect((await sub(s.id)).status).toBe('pending_final_approval');
    // Once live, the generic listing tools can't republish, reprice or withdraw it either.
    const live = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send(body).expect(200)).body.data.listing;
    const l = (await admin.auth(t.http.get(`/v1/ops/listings/${live.id}`)).expect(200)).body.data;
    await admin.auth(t.http.post(`/v1/ops/listings/${live.id}/publish`)).send({ version: l.version, photo_media_ids: body.photo_media_ids, plates_checked: true }).expect(409);
    await buyer.auth(t.http.post(`/v1/ops/listings/${live.id}/publish`)).send({ version: l.version, photo_media_ids: body.photo_media_ids, plates_checked: true }).expect(403);
  });

  it('PDF links never expose private files', async () => {
    const s = await verifiedReadyForDecision(t, { admin, qc, inspector });
    const v = await sub(s.id);
    const live = (
      await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send({ version: v.version, photo_media_ids: v.photos.slice(0, 4).map((p: { media_id: string }) => p.media_id), plates_checked: true }).expect(200)
    ).body.data.listing;
    await drainOutbox(t);
    const page = (await t.http.get(`/v1/cars/${live.slug}`).expect(200)).body.data;
    // The link is an API route keyed by the public slug, never a storage key or a signed file URL.
    expect(page.report_pdf_url).toBe(`/v1/cars/${live.slug}/report.pdf`);
    const [row] = await migratorQuery<{ object_key: string }>(`select object_key from listing.listing_report_pdfs where listing_id = $1`, [live.id]);
    expect(JSON.stringify(page)).not.toContain(row!.object_key);
    const res = await t.http.get(page.report_pdf_url).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(res.headers)).not.toContain(row!.object_key);
    // The private file is not reachable as a public object, and unsigned private reads are refused.
    await t.http.get(`/v1/dev-storage/public/${encodeURIComponent(row!.object_key)}`).expect(404);
    expect((await t.http.get(`/v1/dev-storage/${encodeURIComponent(row!.object_key)}`)).status).toBeGreaterThanOrEqual(400);
    // Path tricks and other cars' slugs get nothing.
    for (const bad of ['..%2F..%2F.env', '%2e%2e%2fprivate', 'not-a-car', live.slug.toUpperCase()]) {
      expect((await t.http.get(`/v1/cars/${bad}/report.pdf`)).status).toBe(404);
    }
    // Off sale: the old link stops working.
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/unpublish`)).send({ version: (await sub(s.id)).version, reason: 'Seller changed plans' }).expect(200);
    await t.http.get(page.report_pdf_url).expect(404);
  });
});
