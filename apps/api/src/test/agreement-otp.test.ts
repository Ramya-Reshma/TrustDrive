import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uploadFile } from './fixtures';
import { bootApp, login, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

// Read when the app boots (beforeAll).
process.env.ESIGN_PROVIDER = 'phone_otp';

/** Signing the dealer agreement with a one-time code to the registered number (ESIGN_PROVIDER=phone_otp, the launch setting). */
describe('dealer agreement signed with a phone code', () => {
  let t: TestApp;
  let dealer: Session;
  let orgId: string;
  const phone = randomPhone();

  const L = () => String.fromCharCode(65 + Math.floor(Math.random() * 26));
  const pan = `${L()}${L()}${L()}${L()}${L()}${1000 + Math.floor(Math.random() * 9000)}${L()}`;
  const post = (s: Session, path: string, body: object = {}) => s.auth(t.http.post(`/v1${path}`)).send(body);
  const file = () => uploadFile(t, dealer, 'dealer_document');

  async function finishSteps(s: Session) {
    orgId = (await post(s, '/dealers/signup', { first_name: 'Asha', last_name: 'K', city_slug: 'bengaluru' }).expect(201)).body.data.onboarding.organisation_id;
    await post(s, '/dealer/onboarding/business', { business_name: 'Asha Cars', gstin: `29${pan}1Z5`, address: '12 Test Street, Indiranagar', pincode: '560038', operating_city_slugs: ['bengaluru'] }).expect(200);
    await post(s, '/dealer/onboarding/photos', { owner_selfie_media_id: await file(), shop_photo_media_id: await file() }).expect(200);
    await post(s, '/dealer/onboarding/kyc', { aadhaar_front_media_id: await file(), aadhaar_back_media_id: await file(), pan_media_id: await file(), pan }).expect(200);
    await post(s, '/dealer/onboarding/deposit/later').expect(200);
    await post(s, '/dealer/onboarding/documents', { gstin_certificate_media_id: await file(), cancelled_cheque_media_id: await file() }).expect(200);
  }

  beforeAll(async () => {
    t = await bootApp();
    dealer = await login(t, phone, 'mobile');
    await finishSteps(dealer);
  });
  afterAll(async () => {
    await t?.close();
  });

  it('needs the tick, sends a code without asking for Aadhaar, and refuses a wrong code', async () => {
    await post(dealer, '/dealer/onboarding/esign', { consent: false }).expect(422);
    const s = (await post(dealer, '/dealer/onboarding/esign', { consent: true }).expect(200)).body.data;
    expect(s).toMatchObject({ sent_to_last4: phone.slice(-4), aadhaar_last4: null });
    const wrong = s.dev_otp === '000000' ? '111111' : '000000';
    await post(dealer, '/dealer/onboarding/esign/verify', { request_id: s.request_id, otp: wrong }).expect(422);

    // Another person can never use this request, even with the right code.
    const other = await login(t, randomPhone(), 'mobile');
    await post(other, '/dealer/onboarding/esign/verify', { request_id: s.request_id, otp: s.dev_otp }).expect(404);

    const v = (await post(dealer, '/dealer/onboarding/esign/verify', { request_id: s.request_id, otp: s.dev_otp }).expect(200)).body.data;
    expect(v).toMatchObject({ status: 'applied', agreement: { method: 'phone_otp', signed: true, version: 'TD-DA-2026-12-OTP', aadhaar_last4: null } });
    expect(v.agreement.document_media_id).toBeTruthy();
    const [row] = await migratorQuery<{ provider: string; status: string; phone_last4: string; aadhaar_last4: string | null }>(`select provider, status, phone_last4, aadhaar_last4 from identity.dealer_esign_requests where organisation_id = '${orgId}'`);
    expect(row).toEqual({ provider: 'phone_otp', status: 'signed', phone_last4: phone.slice(-4), aadhaar_last4: null });
    // The code works once.
    await post(dealer, '/dealer/onboarding/esign/verify', { request_id: s.request_id, otp: s.dev_otp }).expect(409);
  });

  it('the agreement text says how it was accepted and does not mention Aadhaar eSign', async () => {
    const a = (await dealer.auth(t.http.get('/v1/dealer/onboarding/agreement')).expect(200)).body.data;
    const text = JSON.stringify(a);
    expect(text).toContain('one-time code sent to the registered mobile number');
    expect(text).not.toContain('eSign');
  });
});
