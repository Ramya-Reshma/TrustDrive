/**
 * TrustDrive verified listings (ADR 0016). Phase 6: what buyers see. Public responses are built from an allow-list,
 * carry the "Listed by TrustDrive" channel and the 10 checks, and never the registration (not even masked), the
 * TrustDrive id, the seller or any inspector note. Text the admin writes for buyers is checked at approval, and the
 * API refuses to send a car page that would leak an identifier.
 */
import { PUBLIC_CARD_KEYS, PUBLIC_DETAIL_KEYS } from '@trust-drive/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, makeInspector, submitVerifiedListing, uploadFile, type Inspector, type VerifiedSubmission } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

const tomorrow = () => new Date(Date.now() + 24 * 3600_000).toISOString();
const istDate = (daysAhead: number) => new Date(Date.now() + 5.5 * 3600_000 + daysAhead * 86_400_000).toISOString().slice(0, 10);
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
const PRIVATE_NOTE = 'Seller wants cash quickly';
const ITEM_NOTE = 'Scratch near the rear number plate';

describe('TrustDrive verified listings: what buyers see (phase 6)', () => {
  let t: TestApp;
  let admin: Session;
  let qc: Session;
  let inspector: Inspector;

  beforeAll(async () => {
    t = await bootApp();
    admin = await loginStaff(t, 'admin');
    qc = await loginStaff(t, 'qc_reviewer');
    inspector = await makeInspector(t);
  });
  afterAll(async () => t?.close());

  const sub = async (id: string) => (await admin.auth(t.http.get(`/v1/ops/verified/${id}`)).expect(200)).body.data;

  /** Submitted, inspected (one Poor, one Average, notes everywhere), QC-approved and priced. */
  async function readyForDecision(): Promise<VerifiedSubmission> {
    const s = await submitVerifiedListing(t);
    const r = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: (await sub(s.id)).version }).expect(200);
    const a = await admin
      .auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`))
      .send({ version: r.body.data.version, inspector_id: inspector.session.userId, scheduled_start: tomorrow(), address: '12 MG Road, Bengaluru' })
      .expect(200);
    const jobId = a.body.data.inspection.job_id;
    const ins = inspector.session;
    await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/start`)).send(AT_CAR).expect(200);
    await ins
      .auth(t.http.put(`/v1/inspector/jobs/${jobId}/report`))
      .send({
        registration_seen: s.registration,
        odometer_km: 41500,
        answers: ITEMS.map((item_code) => ({
          item_code,
          severity: item_code === 'exterior_condition' ? 'major' : item_code === 'tyre_condition' ? 'minor' : item_code === 'document_verification' ? 'na' : 'ok',
          note: item_code === 'exterior_condition' ? ITEM_NOTE : null,
        })),
        notes: PRIVATE_NOTE,
        public_remarks: 'Well kept. Front bumper scuffed.',
      })
      .expect(200);
    for (const p of [{ shot_code: 'odometer' }, { item_code: 'exterior_condition' }]) {
      await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/photos`)).send({ media_id: await uploadFile(t, ins, 'inspection'), ...p }).expect(200);
    }
    const done = (await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/submit`)).expect(200)).body.data;
    const claimed = await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspection.id}/qc/claim`)).expect(200);
    await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspection.id}/qc/decision`)).send({ version: claimed.body.data.version, outcome: 'approved' }).expect(200);
    await admin.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: (await sub(s.id)).version, final_price_paise: 610000_00, remark: 'Agreed on call' }).expect(200);
    return s;
  }

  /** Approves with the given overrides and checks the status code. */
  async function publish(s: VerifiedSubmission, over: Record<string, unknown> = {}, status = 200) {
    const v = await sub(s.id);
    return admin
      .auth(t.http.post(`/v1/ops/verified/${s.id}/approve`))
      .send({ version: v.version, photo_media_ids: v.photos.slice(2, 8).map((p: { media_id: string }) => p.media_id), public_remarks: 'Well kept. Front bumper scuffed.', highlights: ['Single owner'], plates_checked: true, ...over })
      .expect(status);
  }

  it('the card and the page carry only allow-listed fields, the badge channel and the 10 checks, and no identifier anywhere a buyer looks', async () => {
    const s = await readyForDecision();
    const live = (await publish(s)).body.data.listing;
    const buyer = await login(t, randomPhone());

    // Search, anonymous and signed in; the "listed by TrustDrive" filter returns verified cars only.
    const all = (await t.http.get('/v1/cars').query({ limit: 50 }).expect(200)).body.data;
    const card = all.find((c: { id: string }) => c.id === live.id);
    expect(Object.keys(card).sort()).toEqual([...PUBLIC_CARD_KEYS].sort());
    expect(card.channel).toBe('verified');
    const onlyOurs = (await t.http.get('/v1/cars').query({ listed_by: 'trustdrive', limit: 50 }).expect(200)).body.data;
    expect(onlyOurs.map((c: { id: string }) => c.id)).toContain(live.id);
    expect(onlyOurs.every((c: { channel: string }) => c.channel === 'verified')).toBe(true);
    await t.http.get('/v1/cars').query({ listed_by: 'someone' }).expect(422);

    // The car page: exactly the allowed keys, the 10 checks in plain words, the approved remarks.
    const page = (await buyer.auth(t.http.get(`/v1/cars/${live.slug}`)).expect(200)).body.data;
    expect(Object.keys(page).sort()).toEqual([...PUBLIC_DETAIL_KEYS].sort());
    expect(page.registration_masked).toBeNull();
    expect(page.report.tyres).toEqual([]);
    expect(page.report.damages).toEqual([]);
    expect(page.verified.listed_by).toBe('TrustDrive');
    expect(page.verified.remarks).toBe('Well kept. Front bumper scuffed.');
    expect(page.verified.checks).toHaveLength(10);
    expect(page.verified.checks[0]).toEqual({ label: expect.any(String), section: expect.any(String), condition: 'Poor', tone: 'poor' });
    expect(page.verified.checks.map((c: { condition: string }) => c.condition)).toEqual(['Poor', 'Average', 'Good', 'Good', 'Good', 'Good', 'Not verified', 'Good', 'Good', 'Good']);

    // Everything else a buyer can reach about this car.
    await buyer.auth(t.http.put(`/v1/listings/${live.id}/wishlist`)).expect(200);
    const wish = (await buyer.auth(t.http.get('/v1/me/wishlist')).expect(200)).body.data;
    const slots = (await t.http.get(`/v1/listings/${live.id}/test-drive-slots`).query({ date: istDate(1) }).expect(200)).body.data;
    const slot = slots.find((x: { available: boolean }) => x.available);
    const drive = (await buyer.auth(t.http.post(`/v1/listings/${live.id}/test-drives`)).send({ slot_start: slot.start }).expect(201)).body.data;
    const drives = (await buyer.auth(t.http.get('/v1/me/test-drives')).expect(200)).body.data;
    await buyer.auth(t.http.post(`/v1/listings/${live.id}/enquiries`)).send({ message: 'Is the price negotiable?' }).expect(201);
    // A price drop reaches the wishlister as a notification.
    await admin.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: (await sub(s.id)).version, final_price_paise: 560000_00, remark: 'Seller agreed a cut' }).expect(200);
    await drainOutbox(t);
    const notes = (await buyer.auth(t.http.get('/v1/me/notifications')).expect(200)).body.data;
    expect(JSON.stringify(notes)).toContain('Price drop');

    const everything = JSON.stringify({ all, onlyOurs, page, wish, slots, drive, drives, notes });
    for (const secret of [s.registration, s.registration.slice(0, 4), s.tdNumber, s.tdNumber.replace('-', ''), 'Ravi', '9876543210', PRIVATE_NOTE, ITEM_NOTE, 'Agreed on call', 'Seller agreed a cut']) {
      expect(everything).not.toContain(secret);
    }
  });

  it('remarks and highlights for buyers may not carry the registration, the TrustDrive id or contact details', async () => {
    const s = await readyForDecision();
    const reg = await publish(s, { public_remarks: `Clean car, number ${s.registration.slice(0, 4)} ${s.registration.slice(4)}` }, 422);
    expect(reg.body.error.message).toMatch(/registration number/);
    const td = await publish(s, { highlights: ['Single owner', s.tdNumber] }, 422);
    expect(td.body.error.message).toMatch(/TrustDrive vehicle id/);
    const phone = await publish(s, { public_remarks: 'Call the owner on 98765 43210' }, 422);
    expect(phone.body.error.message).toMatch(/phone numbers/);
    expect((await sub(s.id)).status).toBe('pending_final_approval');
    await publish(s, { public_remarks: 'Clean car, one owner.' });
  });

  it('a car page that would leak an identifier is refused, and a leaking card is left out of search', async () => {
    const s = await readyForDecision();
    const live = (await publish(s)).body.data.listing;
    // Simulate bad data slipping past every check: the registration ends up in a highlight.
    await migratorQuery(`update listing.listings set highlights = array['Reg ' || $2] where id = $1`, [live.id, s.registration]);
    const page = await t.http.get(`/v1/cars/${live.slug}`).expect(500);
    expect(JSON.stringify(page.body)).not.toContain(s.registration);
    const all = (await t.http.get('/v1/cars').query({ listed_by: 'trustdrive', limit: 50 }).expect(200)).body.data;
    expect(all.map((c: { id: string }) => c.id)).not.toContain(live.id);
    expect(JSON.stringify(all)).not.toContain(s.registration);
    // Put right, it shows again.
    await migratorQuery(`update listing.listings set highlights = array['Single owner'] where id = $1`, [live.id]);
    await t.http.get(`/v1/cars/${live.slug}`).expect(200);
  });
});
