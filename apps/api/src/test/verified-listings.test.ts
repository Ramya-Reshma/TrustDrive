/**
 * TrustDrive verified listings (ADR 0016). Phase 2: the seller's submission with 20 original photos, the permanent
 * TrustDrive vehicle id, the seller's own view, corrections and the privacy of other sellers' submissions.
 */
import { SELLER_PHOTO_SLOT_CODES } from '@trust-drive/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, uploadFile } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

type Photo = { slot: string; media_id: string };

async function sellerPhotos(t: TestApp, seller: Session): Promise<Photo[]> {
  const out: Photo[] = [];
  for (const slot of SELLER_PHOTO_SLOT_CODES) out.push({ slot, media_id: await uploadFile(t, seller, 'seller_photo') });
  return out;
}

describe('TrustDrive verified listings: seller submission (phase 2)', () => {
  let t: TestApp;
  let admin: Session;
  let make: { make_id: string; model_id: string };

  beforeAll(async () => {
    t = await bootApp();
    admin = await loginStaff(t, 'admin');
    const [m] = await migratorQuery<{ make_id: string; model_id: string }>(`select make_id, id as model_id from vehicle.models order by name limit 1`);
    make = m!;
  });
  afterAll(async () => t?.close());

  const body = (registration: string, photos: Photo[], over: Record<string, unknown> = {}) => ({
    registration,
    seller_name: 'Ravi Kumar',
    contact_phone: '9876543210',
    ...make,
    mfg_year: 2019,
    km_driven: 41000,
    owner_number: 1,
    fuel: 'petrol',
    city_slug: 'bengaluru',
    expected_price_paise: 650000_00,
    photos,
    ...over,
  });

  it('submits with 20 photos: permanent TD id apart from the registration, pending admin review, lead opened, admins told', async () => {
    const seller = await login(t, randomPhone());
    const registration = randomRegistration();
    const photos = await sellerPhotos(t, seller);
    const res = await seller.auth(t.http.post('/v1/me/listing-submissions')).set('Idempotency-Key', crypto.randomUUID()).send(body(registration, photos)).expect(201);
    const { id, td_number, status } = res.body.data;
    expect(td_number).toMatch(/^TD-\d{6,}$/);
    expect(status).toBe('pending_admin_review');

    // The TD id lives on the vehicle, separately from the registration number, and the submission points at both.
    const [row] = await migratorQuery<{ td_number: string; registration_normalized: string; status: string; case_id: string; seller_name: string; seller_phone_e164: string }>(
      `select v.td_number, v.registration_normalized, s.status, s.case_id, s.seller_name, s.seller_phone_e164
         from acquisition.listing_submissions s join vehicle.vehicles v on v.id = s.vehicle_id where s.id = $1`,
      [id],
    );
    expect(row).toMatchObject({ td_number, registration_normalized: registration, status: 'pending_admin_review', seller_name: 'Ravi Kumar', seller_phone_e164: '+919876543210' });
    // Reuses the existing lead workflow: one case for the car, owned by this seller.
    const [kase] = await migratorQuery<{ status: string; seller_user: string }>(
      `select c.status, p.user_id as seller_user from acquisition.acquisition_cases c join identity.parties p on p.id = c.seller_party_id where c.id = $1`,
      [row!.case_id],
    );
    expect(kase).toMatchObject({ status: 'new', seller_user: seller.userId });

    // All 20 originals are attached, restricted, and untouched.
    const media = await migratorQuery<{ sensitivity: string; owner_context_id: string; slot: string }>(
      `select m.sensitivity, m.owner_context_id, p.slot from acquisition.submission_photos p join media.media_objects m on m.id = p.media_id where p.submission_id = $1`,
      [id],
    );
    expect(media).toHaveLength(20);
    expect(new Set(media.map((m) => m.slot)).size).toBe(20);
    expect(media.every((m) => m.sensitivity === 'restricted' && m.owner_context_id === id)).toBe(true);

    // Price and status history start on record.
    const prices = await migratorQuery<{ field: string; previous_paise: string | null; new_paise: string; changed_by: string }>(
      `select field, previous_paise, new_paise, changed_by from acquisition.submission_price_history where submission_id = $1`,
      [id],
    );
    expect(prices).toEqual([{ field: 'expected', previous_paise: null, new_paise: 65000000, changed_by: seller.userId }]);
    const history = await migratorQuery<{ to_status: string; actor_user_id: string }>(
      `select to_status, actor_user_id from platform.status_transitions where entity_type = 'listing_submission' and entity_id = $1`,
      [id],
    );
    expect(history).toEqual([{ to_status: 'pending_admin_review', actor_user_id: seller.userId }]);

    // Admins get an in-app message linking to the review page.
    await drainOutbox(t);
    const inbox = await migratorQuery<{ title: string; link: string }>(
      `select title, link from notify.notifications where recipient_user_id = $1 and channel = 'in_app' and link = $2`,
      [admin.userId, `/ops/verified/${id}`],
    );
    expect(inbox[0]?.title).toBe(`New car to verify: ${td_number}`);

    // The seller sees their own submission, photos in slot order, and its history.
    const list = await seller.auth(t.http.get('/v1/me/listing-submissions')).expect(200);
    expect(list.body.data[0]).toMatchObject({ id, td_number, registration, status_label: 'Pending admin review' });
    const view = await seller.auth(t.http.get(`/v1/me/listing-submissions/${id}`)).expect(200);
    expect(view.body.data.photos.map((p: Photo) => p.slot)).toEqual(SELLER_PHOTO_SLOT_CODES);
    expect(view.body.data).toMatchObject({ can_edit: false, owner_number: 1, fuel: 'petrol', expected_price_paise: 65000000, final_price_paise: null });
    expect(view.body.data.history).toHaveLength(1);
  });

  it('refuses a submission unless all 20 slots have a usable photo', async () => {
    const seller = await login(t, randomPhone());
    const photos = await sellerPhotos(t, seller);
    const post = (b: object) => seller.auth(t.http.post('/v1/me/listing-submissions')).set('Idempotency-Key', crypto.randomUUID()).send(b);
    const reg = randomRegistration();

    const missing = await post(body(reg, photos.slice(0, 19))).expect(422);
    expect(missing.body.error.code).toBe('PHOTOS_INCOMPLETE');
    expect(missing.body.error.message).toContain('Missing photos');

    const twice = await post(body(reg, [...photos.slice(0, 19), { slot: photos[19]!.slot, media_id: photos[0]!.media_id }])).expect(422);
    expect(twice.body.error.details.problems).toContain('The same photo is used in more than one slot');

    const pdf = await uploadFile(t, seller, 'seller_photo', 'application/pdf');
    const notImage = await post(body(reg, [...photos.slice(0, 19), { slot: photos[19]!.slot, media_id: pdf }])).expect(422);
    expect(notImage.body.error.message).toContain('JPEG, PNG or WebP');

    const big = await uploadFile(t, seller, 'seller_photo');
    await migratorQuery(`update media.media_objects set bytes = $2 where id = $1`, [big, 11 * 1024 * 1024]);
    const tooBig = await post(body(reg, [...photos.slice(0, 19), { slot: photos[19]!.slot, media_id: big }])).expect(422);
    expect(tooBig.body.error.message).toContain('larger than 10 MB');

    const wrongPurpose = await uploadFile(t, seller, 'case_submission' as 'seller_photo');
    const purpose = await post(body(reg, [...photos.slice(0, 19), { slot: photos[19]!.slot, media_id: wrongPurpose }])).expect(422);
    expect(purpose.body.error.message).toContain('not found');

    const someoneElse = await login(t, randomPhone());
    const theirs = await uploadFile(t, someoneElse, 'seller_photo');
    await post(body(reg, [...photos.slice(0, 19), { slot: photos[19]!.slot, media_id: theirs }])).expect(422);

    const unknownSlot = await post(body(reg, [...photos.slice(0, 19), { slot: 'number_plate', media_id: photos[19]!.media_id }])).expect(422);
    expect(unknownSlot.body.error.message).toContain('Unknown photo slot');

    // Nothing was recorded by any of the refused attempts.
    const [{ n }] = (await migratorQuery<{ n: string }>(
      `select count(*) as n from acquisition.listing_submissions s join vehicle.vehicles v on v.id = s.vehicle_id where v.registration_normalized = $1`,
      [reg],
    )) as [{ n: string }];
    expect(Number(n)).toBe(0);
  });

  it('one active submission per car, and nobody else can see a seller’s submission', async () => {
    const seller = await login(t, randomPhone());
    const reg = randomRegistration();
    const first = await seller.auth(t.http.post('/v1/me/listing-submissions')).set('Idempotency-Key', crypto.randomUUID()).send(body(reg, await sellerPhotos(t, seller))).expect(201);

    const again = await seller.auth(t.http.post('/v1/me/listing-submissions')).set('Idempotency-Key', crypto.randomUUID()).send(body(reg, await sellerPhotos(t, seller))).expect(409);
    expect(again.body.error).toMatchObject({ code: 'SUBMISSION_EXISTS', message: `You have already submitted this car (${first.body.data.td_number}).` });

    const other = await login(t, randomPhone());
    const theirs = await other.auth(t.http.post('/v1/me/listing-submissions')).set('Idempotency-Key', crypto.randomUUID()).send(body(reg, await sellerPhotos(t, other))).expect(409);
    expect(theirs.body.error.code).toBe('SUBMISSION_EXISTS');
    expect(theirs.body.error.message).not.toContain('TD-');

    await other.auth(t.http.get(`/v1/me/listing-submissions/${first.body.data.id}`)).expect(404);
    const list = await other.auth(t.http.get('/v1/me/listing-submissions')).expect(200);
    expect(list.body.data).toEqual([]);
    await other.auth(t.http.put(`/v1/me/listing-submissions/${first.body.data.id}`)).send({}).expect(422);
  });

  it('the seller can resubmit only after a correction request; replaced photos stay on record', async () => {
    const seller = await login(t, randomPhone());
    const photos = await sellerPhotos(t, seller);
    const created = await seller.auth(t.http.post('/v1/me/listing-submissions')).set('Idempotency-Key', crypto.randomUUID()).send(body(randomRegistration(), photos)).expect(201);
    const id = created.body.data.id as string;
    const { registration: _r, ...fields } = body('', photos);

    const early = await seller.auth(t.http.put(`/v1/me/listing-submissions/${id}`)).send({ ...fields, version: 1 }).expect(409);
    expect(early.body.error.code).toBe('INVALID_TRANSITION');

    // The admin's correction request is built in phase 3; here the status is set directly.
    await migratorQuery(`update acquisition.listing_submissions set status = 'correction_required', correction_note = 'Retake the odometer photo', version = 2 where id = $1`, [id]);
    const view = await seller.auth(t.http.get(`/v1/me/listing-submissions/${id}`)).expect(200);
    expect(view.body.data).toMatchObject({ can_edit: true, correction_note: 'Retake the odometer photo' });

    const odometer = await uploadFile(t, seller, 'seller_photo');
    const newPhotos = photos.map((p) => (p.slot === 'odometer' ? { slot: 'odometer', media_id: odometer } : p));
    await seller.auth(t.http.put(`/v1/me/listing-submissions/${id}`)).send({ ...fields, photos: newPhotos, expected_price_paise: 620000_00, version: 1 }).expect(409);
    const done = await seller.auth(t.http.put(`/v1/me/listing-submissions/${id}`)).send({ ...fields, photos: newPhotos, expected_price_paise: 620000_00, version: 2 }).expect(200);
    expect(done.body.data).toMatchObject({ status: 'pending_admin_review', can_edit: false, correction_note: null, expected_price_paise: 62000000 });
    expect(done.body.data.photos.find((p: Photo) => p.slot === 'odometer').media_id).toBe(odometer);

    const odometerRows = await migratorQuery<{ media_id: string; replaced: boolean }>(
      `select media_id, replaced_at is not null as replaced from acquisition.submission_photos where submission_id = $1 and slot = 'odometer' order by created_at`,
      [id],
    );
    expect(odometerRows).toEqual([
      { media_id: photos.find((p) => p.slot === 'odometer')!.media_id, replaced: true },
      { media_id: odometer, replaced: false },
    ]);
    const prices = await migratorQuery<{ previous_paise: string; new_paise: string }>(
      `select previous_paise, new_paise from acquisition.submission_price_history where submission_id = $1 order by changed_at`,
      [id],
    );
    expect(prices.at(-1)).toEqual({ previous_paise: 65000000, new_paise: 62000000 });
    expect(done.body.data.history.at(-1)).toMatchObject({ from_status: 'correction_required', to_status: 'pending_admin_review' });
  });

  it('every vehicle has a permanent TD id that nobody can change', async () => {
    const [{ missing }] = (await migratorQuery<{ missing: string }>(`select count(*) as missing from vehicle.vehicles where td_number is null`)) as [{ missing: string }];
    expect(Number(missing)).toBe(0);
    const [v] = await migratorQuery<{ id: string }>(`select id from vehicle.vehicles limit 1`);
    await expect(migratorQuery(`update vehicle.vehicles set td_number = 'TD-999999' where id = $1`, [v!.id])).rejects.toThrow(/permanent/);
  });
});
