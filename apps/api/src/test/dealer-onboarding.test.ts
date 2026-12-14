import { createEsignProvider } from '../dealer/onboarding/esign';
import { randomUUID } from 'node:crypto';
import { DEALER_TRIAL_POLICY } from '@trust-drive/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { STORAGE, type Storage } from '../media/storage';
import { activeDealer, certifiedStockCar, drainOutbox, uploadFile } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

const gstin = () => {
  const L = () => String.fromCharCode(65 + Math.floor(Math.random() * 26));
  const D = () => String(Math.floor(Math.random() * 10));
  return `29${L()}${L()}${L()}${L()}${L()}${D()}${D()}${D()}${D()}${L()}1Z${D()}`;
};

/**
 * Dealer onboarding: sign up on the web → five steps in the app → Aadhaar eSign submits the dealer →
 * ops verifies the KYC files and activates. The free trial lets an onboarding dealer bid within a small
 * limit without a deposit. Aadhaar numbers are never stored.
 */
describe('dealer onboarding: web sign-up, app steps, eSign, review', () => {
  let t: TestApp;
  let ops: Session;
  let dealer: Session;
  let orgId: string;

  beforeAll(async () => {
    t = await bootApp();
    ops = await loginStaff(t, 'ops');
    dealer = await login(t, randomPhone(), 'mobile');
  });
  afterAll(async () => {
    await t?.close();
  });

  const post = (path: string, body: object = {}) => dealer.auth(t.http.post(`/v1${path}`)).send(body);

  it('signs up on the web with name and city only, and gets the app link', async () => {
    const res = await post('/dealers/signup', { first_name: 'Ramya', last_name: 'P', city_slug: 'bengaluru' }).expect(201);
    const v = res.body.data.onboarding;
    orgId = v.organisation_id;
    expect(res.body.data.app_url).toMatch(/^https?:\/\//);
    expect(v).toMatchObject({ status: 'onboarding', first_name: 'Ramya', last_name: 'P', city: 'Bengaluru', can_submit: false });
    expect(v.steps.map((s: { done: boolean }) => s.done)).toEqual([false, false, false, false, false]);
    expect(v.deposit).toMatchObject({ required_paise: 10_000_00, held_paise: 0, paid: false });
    expect(v.trial).toMatchObject({ available: true, started: false, active: false, hours: 48 });
    expect(v.bidding_blocked_reasons.join(' ')).toMatch(/Complete onboarding/);
    // Signing up again reopens the same onboarding.
    const again = await post('/dealers/signup', { first_name: 'Ramya', last_name: 'P', city_slug: 'bengaluru' }).expect(201);
    expect(again.body.data.onboarding.organisation_id).toBe(orgId);
  });

  it('the free trial lets the dealer bid within the trial limit, once, for 48 hours', async () => {
    const v = (await post('/dealer/onboarding/trial').expect(200)).body.data;
    expect(v.trial).toMatchObject({ started: true, active: true, available: false });
    expect(new Date(v.trial.ends_at).getTime() - Date.now()).toBeGreaterThan(47 * 3_600_000);
    expect(v.bidding_blocked_reasons).toEqual([]);
    const wallet = (await dealer.auth(t.http.get('/v1/dealer/wallet')).expect(200)).body.data;
    expect(wallet.buying_limit_paise).toBe(DEALER_TRIAL_POLICY.buyingLimitPaise);
    const first = v.trial.ends_at;
    expect((await post('/dealer/onboarding/trial').expect(200)).body.data.trial.ends_at).toBe(first);
  });

  it('the trial ends after 48 hours: bidding is blocked until onboarding is done', async () => {
    await migratorQuery(`update identity.dealer_profiles set trial_ends_at = now() - interval '1 minute' where organisation_id = $1`, [orgId]);
    const v = (await dealer.auth(t.http.get('/v1/dealer/onboarding')).expect(200)).body.data;
    expect(v.trial).toMatchObject({ active: false, started: true, available: false });
    expect(v.bidding_blocked_reasons.join(' ')).toMatch(/Free trial ended/);
    await migratorQuery(`update identity.dealer_profiles set trial_ends_at = now() + interval '1 hour' where organisation_id = $1`, [orgId]);
  });

  it('step 1, business information: GSTIN checked and unique', async () => {
    await post('/dealer/onboarding/business', { business_name: 'Ramya Cars', gstin: 'BAD', address: '12 MG Road, Bengaluru', pincode: '560001', operating_city_slugs: ['bengaluru'] }).expect(422);
    const v = (await post('/dealer/onboarding/business', { business_name: 'Ramya Cars', gstin: gstin(), address: '12 MG Road, Bengaluru', pincode: '560001', operating_city_slugs: ['bengaluru'] }).expect(200)).body.data;
    expect(v.steps[0]).toMatchObject({ step: 'business', done: true });
    expect(v.business).toMatchObject({ business_name: 'Ramya Cars', address: '12 MG Road, Bengaluru, PIN 560001' });
  });

  it('step 2, selfie and shop photo with location; only the dealer\'s own uploads count', async () => {
    const other = await login(t, randomPhone(), 'mobile');
    const stranger = await uploadFile(t, other, 'dealer_document');
    const shop = await uploadFile(t, dealer, 'dealer_document');
    await post('/dealer/onboarding/photos', { owner_selfie_media_id: stranger, shop_photo_media_id: shop, lat: 12.97, lng: 77.59 }).expect(422);
    const selfie = await uploadFile(t, dealer, 'dealer_document');
    await post('/dealer/onboarding/photos', { owner_selfie_media_id: selfie, shop_photo_media_id: selfie, lat: 12.97, lng: 77.59 }).expect(422);
    // Location is optional (web), but half a location is refused.
    await post('/dealer/onboarding/photos', { owner_selfie_media_id: selfie, shop_photo_media_id: shop, lat: 12.97 }).expect(422);
    const v = (await post('/dealer/onboarding/photos', { owner_selfie_media_id: selfie, shop_photo_media_id: shop, lat: 12.97, lng: 77.59, accuracy_m: 12 }).expect(200)).body.data;
    expect(v.steps[1].done).toBe(true);
  });

  it('step 3, Aadhaar and PAN: only the PAN\'s last four characters are stored', async () => {
    const [front, back, pan] = [await uploadFile(t, dealer, 'dealer_document'), await uploadFile(t, dealer, 'dealer_document'), await uploadFile(t, dealer, 'dealer_document', 'application/pdf')];
    await post('/dealer/onboarding/kyc', { aadhaar_front_media_id: front, aadhaar_back_media_id: back, pan_media_id: pan, pan: 'ABCDE1234' }).expect(422);
    const v = (await post('/dealer/onboarding/kyc', { aadhaar_front_media_id: front, aadhaar_back_media_id: back, pan_media_id: pan, pan: 'abcde1234f' }).expect(200)).body.data;
    expect(v.steps[2].done).toBe(true);
    expect((await migratorQuery(`select pan_last4 from identity.organisations where id = $1`, [orgId]))[0]).toEqual({ pan_last4: '234F' });
  });

  it('step 4, deposit: "I\'ll pay later" completes the step without paying', async () => {
    const v = (await post('/dealer/onboarding/deposit/later').expect(200)).body.data;
    expect(v.steps[3]).toEqual({ step: 'deposit', done: true, deferred: true });
  });

  it('eSign needs every other step first; step 5, business documents', async () => {
    await post('/dealer/onboarding/esign', { aadhaar_or_vid: '123412341234', consent: true }).expect(422);
    const [cert, cheque] = [await uploadFile(t, dealer, 'dealer_document', 'application/pdf'), await uploadFile(t, dealer, 'dealer_document')];
    const v = (await post('/dealer/onboarding/documents', { gstin_certificate_media_id: cert, cancelled_cheque_media_id: cheque }).expect(200)).body.data;
    expect(v.steps.every((s: { done: boolean }) => s.done)).toBe(true);
    expect(v.can_submit).toBe(false); // the agreement is not signed yet
  });

  it('the agreement is shown with the dealer\'s names; Aadhaar eSign with a wrong then right OTP submits the dealer', async () => {
    const a = (await dealer.auth(t.http.get('/v1/dealer/onboarding/agreement')).expect(200)).body.data;
    expect(a.party).toMatchObject({ dealer_name: 'Ramya P', business_name: 'Ramya Cars' });
    expect(a.sections.length).toBeGreaterThan(5);
    await post('/dealer/onboarding/esign', { aadhaar_or_vid: '123412341234', consent: false }).expect(422);
    const s = (await post('/dealer/onboarding/esign', { aadhaar_or_vid: '999988887777', consent: true }).expect(200)).body.data;
    expect(s).toMatchObject({ aadhaar_last4: '7777', dev_otp: '123456' });
    const wrong = await post('/dealer/onboarding/esign/verify', { request_id: s.request_id, otp: '000000' }).expect(422);
    expect(wrong.body.error.details).toEqual({ attempts_left: 4 });
    const v = (await post('/dealer/onboarding/esign/verify', { request_id: s.request_id, otp: '123456' }).expect(200)).body.data;
    expect(v).toMatchObject({ status: 'applied', can_submit: false, agreement: { signed: true, aadhaar_last4: '7777', version: 'TD-DA-2026-12' } });
    expect(v.submitted_at).not.toBeNull();
    // The full Aadhaar number is stored nowhere.
    const hits = await migratorQuery<{ n: number }>(
      `select (select count(*) from identity.dealer_esign_requests where provider_txn_id like '%999988887777%')
            + (select count(*) from platform.audit_log where after::text like '%999988887777%' or before::text like '%999988887777%')::int as n`,
    );
    expect(Number(hits[0]!.n)).toBe(0);
    // The signed PDF is a private, restricted dealer document.
    const doc = (await migratorQuery<{ mime: string; sensitivity: string; bucket: string; object_key: string }>(
      `select m.mime, m.sensitivity, m.bucket, m.object_key from identity.dealer_documents d join media.media_objects m on m.id = d.media_id where d.organisation_id = $1 and d.doc_type = 'signed_agreement'`,
      [orgId],
    ))[0]!;
    expect(doc).toMatchObject({ mime: 'application/pdf', sensitivity: 'restricted', bucket: 'private' });
    const pdf = (await t.app.get<Storage>(STORAGE).read('private', doc.object_key))!;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    // No more step changes once submitted.
    await post('/dealer/onboarding/deposit/later').expect(409);
  });

  it('ops activates only after the selfie, shop photo, Aadhaar and business documents are verified', async () => {
    const d = (await ops.auth(t.http.get(`/v1/ops/dealers/${orgId}`)).expect(200)).body.data;
    expect(d.status).toBe('applied');
    const act = await ops.auth(t.http.post(`/v1/ops/dealers/${orgId}/activate`)).send({ version: d.version }).expect(422);
    expect(act.body.error.message).toMatch(/owner selfie|shop photo|aadhaar/);
    for (const doc of ['gstin_certificate', 'pan_card', 'cancelled_cheque', 'owner_selfie', 'shop_photo', 'aadhaar_front', 'aadhaar_back']) {
      await ops.auth(t.http.post(`/v1/ops/dealers/${orgId}/documents/${doc}/verify`)).send({ status: 'verified' }).expect(200);
    }
    const ok = await ops.auth(t.http.post(`/v1/ops/dealers/${orgId}/activate`)).send({ version: d.version }).expect(200);
    expect(ok.body.data.status).toBe('active');
    // Active now: bidding needs the ₹10,000 deposit (the trial limit no longer applies).
    const v = (await dealer.auth(t.http.get('/v1/dealer/onboarding')).expect(200)).body.data;
    expect(v.bidding_blocked_reasons).toEqual(['Security deposit below the required amount']);
  });

  it('staff cannot sign up as dealers', async () => {
    await ops.auth(t.http.post('/v1/dealers/signup')).send({ first_name: 'Op', last_name: 'S', city_slug: 'bengaluru' }).expect(403);
  });

  it('the hand-written undo file removes the onboarding tables cleanly (tested inside a rolled-back transaction)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const down = readFileSync(join(__dirname, '../db/migrations-down/0036_dealer_onboarding.down.sql'), 'utf8');
    const pg = (await import('pg')).default;
    const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL_MIGRATOR });
    await c.connect();
    try {
      await c.query('begin');
      await c.query(down);
      const r = await c.query<{ t: string | null; cols: number }>(
        `select to_regclass('identity.dealer_onboarding')::text as t,
                (select count(*)::int from information_schema.columns where table_schema = 'identity' and table_name = 'dealer_profiles' and column_name = 'trial_ends_at') as cols`,
      );
      expect(r.rows[0]).toEqual({ t: null, cols: 0 });
    } finally {
      await c.query('rollback');
      await c.end();
    }
    expect((await migratorQuery(`select to_regclass('identity.dealer_onboarding')::text as t`))[0]).toEqual({ t: 'identity.dealer_onboarding' });
  });
});

describe('free trial: a dealer still onboarding bids on a live auction within the trial limit', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
    await activeDealer(t, ops, finance, 'Trial Anchor Motors'); // scheduling needs one eligible dealer
  });
  afterAll(async () => {
    await t?.close();
  });

  it('starting the trial invites the dealer to auctions already live; bids above the trial limit are refused', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops
      .auth(t.http.post('/v1/ops/auctions'))
      .send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: 3_00_000_00, start_at: new Date().toISOString(), duration_minutes: 30 })
      .expect(201);
    const auc = (await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200)).body.data;

    const s = await login(t, randomPhone(), 'mobile');
    await s.auth(t.http.post('/v1/dealers/signup')).send({ first_name: 'Trial', last_name: 'Dealer', city_slug: 'bengaluru' }).expect(201);
    await s.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(404); // not invited before the trial
    await s.auth(t.http.post('/v1/dealer/onboarding/trial')).expect(200);
    await drainOutbox(t);
    await t.app.get(AuctionsService).tick(); // start time reached: the auction goes live
    const v = (await s.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200)).body.data;
    expect(v.status).toBe('live');
    const bid = (amount: number) => s.auth(t.http.post(`/v1/dealer/auctions/${auc.id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
    await bid(3_00_000_00).expect(201);
    // ₹5 L trial limit: a bid of ₹6 L is refused (buying power).
    const over = await bid(DEALER_TRIAL_POLICY.buyingLimitPaise + 1_00_000_00);
    expect(over.status).toBe(422);
    expect(over.body.error.message).toMatch(/deposit|limit/i);
  });
});

describe('eSign provider "none" (production before a provider is contracted)', () => {
  it('refuses to start signing with a clear 503', async () => {
    const p = createEsignProvider('none');
    await expect(p.start({ aadhaarOrVid: '999911112222', signerName: 'X', documentSha256: 'a'.repeat(64) })).rejects.toMatchObject({ status: 503, code: 'UPSTREAM_UNAVAILABLE' });
    expect(await p.verify({ txnId: 'x', otp: '123456' })).toEqual({ ok: false });
  });
});
