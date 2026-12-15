/**
 * TrustDrive verified listings (ADR 0016). Phase 5: the admin's final decision. The admin reviews the inspection
 * report beside the seller's photos and approves (the car is published at once, from the same vehicle record, at the
 * agreed amount), asks for another inspection, rejects or asks for corrections. Buyers never get the registration,
 * the TrustDrive id or the seller, and public photo copies carry no file metadata.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, makeInspector, publishable, submitVerifiedListing, TEST_EXIF_MARKER, uploadFile, type Inspector, type VerifiedSubmission } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

/** Reads a response body as raw bytes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- superagent's parser types its response loosely
const binary = (res: any, cb: (err: Error | null, body: any) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};
const tomorrow = () => new Date(Date.now() + 24 * 3600_000).toISOString();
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
const AT_CAR = { lat: 12.97, lng: 77.59, accuracy_m: 12 };

describe('TrustDrive verified listings: final approval and publishing (phase 5)', () => {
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
  const job = (jobId: string, path = '') => `/v1/inspector/jobs/${jobId}${path}`;

  /** A web report by `ins` with one real extra photo (so it can be published), then QC approval. */
  async function inspectAndPass(ins: Inspector, jobId: string, registration: string) {
    await ins.session.auth(t.http.post(job(jobId, '/start'))).send(AT_CAR).expect(200);
    await ins.session
      .auth(t.http.put(job(jobId, '/report')))
      .send({
        registration_seen: registration,
        odometer_km: 41500,
        answers: ITEMS.map((item_code) => ({ item_code, severity: item_code === 'tyre_condition' ? 'minor' : 'ok', note: item_code === 'tyre_condition' ? 'Rear tyres half worn' : null })),
        notes: 'Seller keen to sell quickly',
        public_remarks: 'Well kept, single owner. Rear tyres half worn.',
      })
      .expect(200);
    const odo = await uploadFile(t, ins.session, 'inspection');
    const extra = await uploadFile(t, ins.session, 'inspection', 'image/jpeg', { realImage: true });
    await ins.session.auth(t.http.post(job(jobId, '/photos'))).send({ media_id: odo, shot_code: 'odometer' }).expect(200);
    await ins.session.auth(t.http.post(job(jobId, '/photos'))).send({ media_id: extra, shot_code: 'extra' }).expect(200);
    const done = (await ins.session.auth(t.http.post(job(jobId, '/submit'))).expect(200)).body.data;
    const claimed = await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspection.id}/qc/claim`)).expect(200);
    await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspection.id}/qc/decision`)).send({ version: claimed.body.data.version, outcome: 'approved' }).expect(200);
    return { odo, extra };
  }

  /** Submitted, reviewed, inspected and QC-approved: waiting for the admin's final decision. */
  async function readyForDecision(): Promise<{ s: VerifiedSubmission; jobId: string; odo: string; extra: string }> {
    const s = await submitVerifiedListing(t);
    const r = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: (await sub(s.id)).version }).expect(200);
    const a = await admin
      .auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`))
      .send({ version: r.body.data.version, inspector_id: inspector.session.userId, scheduled_start: tomorrow(), address: '12 MG Road, Bengaluru' })
      .expect(200);
    const jobId = a.body.data.inspection.job_id;
    const photos = await inspectAndPass(inspector, jobId, s.registration);
    expect((await sub(s.id)).status).toBe('pending_final_approval');
    return { s, jobId, ...photos };
  }

  const setPrice = async (id: string, paise: number, remark = 'Agreed on call') =>
    (await admin.auth(t.http.put(`/v1/ops/verified/${id}/final-price`)).send({ version: (await sub(id)).version, final_price_paise: paise, remark }).expect(200)).body.data;

  it('the admin sees the report beside the photos, and approving publishes the car without any identifier', async () => {
    const { s, odo, extra } = await readyForDecision();
    const view = await sub(s.id);
    expect(view.actions).toEqual(expect.arrayContaining(['approve', 'reject', 'request_correction', 'request_reinspection']));
    expect(view.report).toMatchObject({ registration_seen: s.registration, registration_matches: true, odometer_km: 41500, public_remarks: 'Well kept, single owner. Rear tyres half worn.', notes: 'Seller keen to sell quickly' });
    expect(view.report.report.overall_score).toBeGreaterThan(0);
    expect(view.report.items.map((i: { code: string }) => i.code)).toEqual(ITEMS);
    expect(view.report.items.find((i: { code: string }) => i.code === 'tyre_condition')).toMatchObject({ condition: 'Average', note: 'Rear tyres half worn' });
    expect(view.report.photos.map((p: { media_id: string }) => p.media_id)).toEqual([odo, extra]);

    const sellerIds: string[] = view.photos.map((p: { media_id: string }) => p.media_id);
    const approve = (body: Record<string, unknown>) => admin.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send({ version: view.version, ...body });
    const good = { photo_media_ids: [...publishable(view.photos), extra], public_remarks: 'Well kept, single owner.', highlights: ['Single owner', 'Single owner', 'Service records'], plates_checked: true };

    // No agreed amount yet; the plate check is required; photos must come from this car; at least four.
    const noPrice = await approve(good).expect(409);
    expect(noPrice.body.error.message).toMatch(/final agreed amount/);
    await setPrice(s.id, 640000_00);
    const v2 = (await sub(s.id)).version;
    const again = (body: Record<string, unknown>) => admin.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send({ version: v2, ...body });
    await again({ ...good, plates_checked: false }).expect(422);
    // Front, rear and corner views show the plate: refused until plate masking is live.
    const front = view.photos.find((p: { slot: string }) => p.slot === 'front').media_id;
    const held = await again({ ...good, photo_media_ids: [front, ...good.photo_media_ids] }).expect(422);
    expect(held.body.error.message).toMatch(/only once their masked copy is approved/);
    await again({ ...good, photo_media_ids: [...sellerIds.slice(0, 4), randomUUID()] }).expect(422);
    await again({ ...good, photo_media_ids: sellerIds.slice(0, 3) }).expect(422);
    // The inspector's fake (unreadable) odometer file can't be cleaned, so it is refused rather than published as is.
    const unreadable = await again({ ...good, photo_media_ids: [...publishable(view.photos).slice(0, 4), odo] }).expect(409);
    expect(unreadable.body.error.message).toMatch(/not a readable image/);
    // Nobody but an admin decides.
    await inspector.session.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send({ version: v2, ...good }).expect(403);
    await s.seller.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send({ version: v2, ...good }).expect(403);
    await qc.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send({ version: v2, ...good }).expect(403);

    const done = (await again(good).expect(200)).body.data;
    expect(done.status).toBe('published');
    expect(done.approval).toMatchObject({ public_remarks: 'Well kept, single owner.', highlights: ['Single owner', 'Service records'], photo_media_ids: good.photo_media_ids });
    expect(done.listing).toMatchObject({ status: 'published', price_paise: 640000_00 });
    expect(done.history.map((h: { to_status: string }) => h.to_status).slice(-2)).toEqual(['approved', 'published']);
    expect(done.actions).toEqual(expect.arrayContaining(['unpublish']));
    expect(done.actions).not.toContain('approve');

    // Same vehicle, the seller's lead, the QC report; holds the car's single sales-channel lock.
    const [l] = await migratorQuery<{ channel: string; vehicle_id: string; case_id: string; inspection_report_id: string; inventory_unit_id: string | null }>(
      `select channel, vehicle_id, case_id, inspection_report_id, inventory_unit_id from listing.listings where id = $1`,
      [done.listing.id],
    );
    expect(l).toMatchObject({ channel: 'verified', vehicle_id: done.vehicle_id, case_id: done.case_id, inspection_report_id: done.report.report.id, inventory_unit_id: null });
    expect(await migratorQuery(`select 1 from vehicle.vehicle_channel_locks where holder_id = $1 and released_at is null`, [done.listing.id])).toHaveLength(1);

    // What buyers get: no registration (not even masked), no TrustDrive id, no seller, no private notes.
    const card = (await t.http.get('/v1/cars').query({ limit: 50 }).expect(200)).body.data.find((c: { id: string }) => c.id === done.listing.id);
    expect(card).toMatchObject({ channel: 'verified', price_paise: 640000_00, highlights: ['Single owner', 'Service records'] });
    const page = (await t.http.get(`/v1/cars/${done.listing.slug}`).expect(200)).body.data;
    expect(page.registration_masked).toBeNull();
    expect(page.photos).toHaveLength(good.photo_media_ids.length);
    const text = JSON.stringify({ card, page });
    for (const secret of [s.registration, s.registration.slice(0, 4), s.tdNumber, 'Ravi', '9876543210', 'Seller keen']) expect(text).not.toContain(secret);

    // Public copies are clean re-encodes; the seller's originals keep their metadata, untouched.
    const pub = await t.http.get(new URL(page.photos[0].url).pathname).buffer(true).parse(binary).expect(200);
    expect((pub.body as Buffer).subarray(0, 2).toString('hex')).toBe('ffd8');
    expect((pub.body as Buffer).includes(Buffer.from(TEST_EXIF_MARKER))).toBe(false);
    const signed = new URL((await admin.auth(t.http.get(`/v1/media/${sellerIds[2]}/url`)).expect(200)).body.data.url);
    const original = await t.http.get(signed.pathname + signed.search).buffer(true).parse(binary).expect(200);
    expect((original.body as Buffer).includes(Buffer.from(TEST_EXIF_MARKER))).toBe(true);

    // The inspection is over: the inspector no longer opens the seller's photos.
    await inspector.session.auth(t.http.get(`/v1/media/${sellerIds[0]}/url`)).expect(404);

    await drainOutbox(t);
    const seller = await migratorQuery<{ title: string }>(`select title from notify.notifications where recipient_user_id = $1 and channel = 'in_app' order by created_at`, [s.seller.userId]);
    expect(seller.map((n) => n.title)).toContain(`TrustDrive approved your 2019 ${view.make} ${view.model}`);
  });

  it('price changes reach the live listing; the generic listing tools refuse it; unpublish and publish again', async () => {
    const { s, extra } = await readyForDecision();
    await setPrice(s.id, 600000_00);
    const view = await sub(s.id);
    const ids = view.photos.map((p: { media_id: string }) => p.media_id);
    const live = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send({ version: view.version, photo_media_ids: [extra, ...publishable(view.photos).slice(0, 5)], plates_checked: true }).expect(200)).body.data;

    const changed = await setPrice(s.id, 585000_00, 'Seller agreed a small cut');
    expect(changed.listing.price_paise).toBe(585000_00);
    expect(changed.price_history.at(-1)).toMatchObject({ field: 'final', previous_paise: 600000_00, new_paise: 585000_00, remark: 'Seller agreed a small cut' });
    expect((await t.http.get(`/v1/cars/${live.listing.slug}`).expect(200)).body.data.price_paise).toBe(585000_00);

    const ops = await admin.auth(t.http.get(`/v1/ops/listings/${live.listing.id}`)).expect(200);
    await admin.auth(t.http.post(`/v1/ops/listings/${live.listing.id}/price`)).send({ version: ops.body.data.version, price_paise: 1_00, reason: 'Testing' }).expect(409);
    await admin.auth(t.http.post(`/v1/ops/listings/${live.listing.id}/withdraw`)).send({ version: ops.body.data.version, reason: 'Testing' }).expect(409);

    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/unpublish`)).send({ version: changed.version, reason: 'no' }).expect(422);
    const off = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/unpublish`)).send({ version: changed.version, reason: 'Seller travelling for two weeks' }).expect(200)).body.data;
    expect(off.status).toBe('approved');
    expect(off.listing.status).toBe('withdrawn');
    expect(off.actions).toContain('publish');
    await t.http.get(`/v1/cars/${live.listing.slug}`).expect(404);
    expect(await migratorQuery(`select 1 from vehicle.vehicle_channel_locks where holder_id = $1 and released_at is null`, [live.listing.id])).toHaveLength(0);

    const back = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/publish`)).send({ version: off.version }).expect(200)).body.data;
    expect(back.status).toBe('published');
    expect(back.listing.id).not.toBe(live.listing.id);
    expect(back.listing.price_paise).toBe(585000_00);
    const page = (await t.http.get(`/v1/cars/${back.listing.slug}`).expect(200)).body.data;
    expect(page.photos).toHaveLength(6);
  });

  it('another inspection after QC approval: a new job, new inspector, and back to final approval', async () => {
    const { s, jobId } = await readyForDecision();
    const view = await sub(s.id);
    const body = { version: view.version, inspector_id: other.session.userId, scheduled_start: tomorrow(), address: '12 MG Road, Bengaluru', instructions: 'Photograph the odometer clearly' };
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/request-reinspection`)).send(body).expect(422); // reason required
    const re = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/request-reinspection`)).send({ ...body, reason: 'Odometer photo is unclear' }).expect(200)).body.data;
    expect(re.status).toBe('inspector_assigned');
    expect(re.inspection.job_id).not.toBe(jobId);
    expect(re.inspection.inspector_id).toBe(other.session.userId);
    expect(re.report).toBeNull();
    expect(re.history.at(-1)).toMatchObject({ to_status: 'inspector_assigned', event: 'request_reinspection', remark: 'Odometer photo is unclear' });
    const [newJob] = await migratorQuery<{ purpose: string; template_code: string }>(`select purpose, template_code from inspection.inspection_jobs where id = $1`, [re.inspection.job_id]);
    expect(newJob).toEqual({ purpose: 'reinspection', template_code: 'verified' });

    // Only the new inspector has the car and the seller's photos now.
    await inspector.session.auth(t.http.get(job(re.inspection.job_id))).expect(404);
    await inspector.session.auth(t.http.get(`/v1/media/${view.photos[0].media_id}/url`)).expect(404);
    await other.session.auth(t.http.get(`/v1/media/${view.photos[0].media_id}/url`)).expect(200);
    // Nothing to approve while the inspection is redone.
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/approve`)).send({ version: re.version, photo_media_ids: publishable(view.photos).slice(0, 4), plates_checked: true }).expect(409);

    await inspectAndPass(other, re.inspection.job_id, s.registration);
    const after = await sub(s.id);
    expect(after.status).toBe('pending_final_approval');
    expect(after.report.job_number).toBe(re.inspection.job_number);
    expect(after.report.report.version).toBeGreaterThan(view.report.report.version);
    await drainOutbox(t);
    const told = await migratorQuery(`select 1 from notify.notifications where recipient_user_id = $1 and link = $2`, [other.session.userId, `/inspector/jobs/${re.inspection.job_id}`]);
    expect(told.length).toBeGreaterThanOrEqual(1);
  });

  it('rejection and correction requests are still available at the final step', async () => {
    const a = await readyForDecision();
    const rejected = (await admin.auth(t.http.post(`/v1/ops/verified/${a.s.id}/reject`)).send({ version: (await sub(a.s.id)).version, reason: 'Inspection shows flood damage' }).expect(200)).body.data;
    expect(rejected.status).toBe('rejected');
    expect(rejected.listing).toBeNull();
    const [kase] = await migratorQuery<{ status: string }>(`select status from acquisition.acquisition_cases where id = $1`, [rejected.case_id]);
    expect(kase?.status).toBe('closed_lost');

    const b = await readyForDecision();
    const fix = (await admin.auth(t.http.post(`/v1/ops/verified/${b.s.id}/request-correction`)).send({ version: (await sub(b.s.id)).version, note: 'Please add a clearer boot photo' }).expect(200)).body.data;
    expect(fix.status).toBe('correction_required');

    // A customer can't reach any of it.
    const customer = await login(t, randomPhone());
    await customer.auth(t.http.get(`/v1/ops/verified/${b.s.id}`)).expect(403);
    await customer.auth(t.http.post(`/v1/ops/verified/${b.s.id}/unpublish`)).send({ version: 1, reason: 'Testing it' }).expect(403);
    await customer.auth(t.http.post(`/v1/ops/verified/${b.s.id}/request-reinspection`)).send({ version: 1, inspector_id: randomUUID(), scheduled_start: tomorrow(), address: 'Somewhere 1', reason: 'Testing it' }).expect(403);
  });
});
