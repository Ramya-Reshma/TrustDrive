/** Shared multi-step fixtures for integration tests (Phase 2+). */
import { createHash, randomUUID } from 'node:crypto';
import type { SyncMutation, TemplateView } from '@trust-drive/contracts';
import { expect } from 'vitest';
import { OutboxService } from '../platform/outbox.service';
import { login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

export interface Inspector {
  session: Session;
  deviceId: string;
}

export async function makeInspector(t: TestApp): Promise<Inspector> {
  const session = await loginStaff(t, 'inspector');
  const [d] = await migratorQuery<{ id: string }>(
    `insert into identity.staff_devices (user_id, device_fingerprint, platform, status, approved_at)
     values ($1, $2, 'android', 'approved', now()) returning id`,
    [session.userId, `fp-${randomUUID()}`],
  );
  return { session, deviceId: d!.id };
}

export const now = () => new Date().toISOString();
export const mut = (type: SyncMutation['type'], payload: Record<string, unknown>) => ({ client_mutation_id: randomUUID(), type, payload }) as SyncMutation;

export async function drainOutbox(t: TestApp) {
  const outbox = t.app.get(OutboxService);
  while ((await outbox.dispatchBatch(t.db)) > 0) {
    /* drain */
  }
}

/** Uploads a small file for the given media context and returns its id. */
export async function uploadFile(
  t: TestApp,
  s: Session,
  context: 'inspection' | 'vehicle_document' | 'expense_invoice' | 'dealer_document' | 'seller_photo',
  mime = 'image/jpeg',
  opts: { realImage?: boolean } = {},
): Promise<string> {
  const bytes = opts.realImage ? await testJpeg() : Buffer.from(`${context}-${randomUUID()}`);
  const id = randomUUID();
  const slot = await s
    .auth(t.http.post('/v1/media/upload-slots'))
    .send({ client_media_id: id, context_type: context, mime, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
    .expect(200);
  const url = new URL(slot.body.data.upload.url);
  await t.http.put(url.pathname + url.search).set('content-type', mime).send(bytes).expect(200);
  await s.auth(t.http.post(`/v1/media/${id}/complete`)).expect(200);
  return id;
}

/** Marker written into test photos' EXIF data; public copies must not contain it. */
export const TEST_EXIF_MARKER = 'TrustDriveTestCam';

/**
 * A real, small JPEG of random pixels (so no two files look alike, even to the near-duplicate check) with
 * camera-style EXIF metadata.
 */
export async function testJpeg(): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  const { randomBytes } = await import('node:crypto');
  const [w, h] = [32, 24];
  return sharp(randomBytes(w * h * 3), { raw: { width: w, height: h, channels: 3 } })
    .jpeg()
    .withExif({ IFD0: { Make: TEST_EXIF_MARKER, Model: 'Phone 1', Copyright: 'seller' } })
    .toBuffer();
}

/** The 20 required seller photos, uploaded by the seller. */
export async function sellerPhotos(t: TestApp, seller: Session): Promise<{ slot: string; media_id: string }[]> {
  const { SELLER_PHOTO_SLOT_CODES } = await import('@trust-drive/domain');
  const out: { slot: string; media_id: string }[] = [];
  for (const slot of SELLER_PHOTO_SLOT_CODES) out.push({ slot, media_id: await uploadFile(t, seller, 'seller_photo', 'image/jpeg', { realImage: true }) });
  return out;
}

export interface VerifiedSubmission {
  id: string;
  tdNumber: string;
  registration: string;
  seller: Session;
}

/** A seller submits a car for a TrustDrive verified listing with all 20 photos (status pending_admin_review). */
export async function submitVerifiedListing(t: TestApp, over: Record<string, unknown> = {}): Promise<VerifiedSubmission> {
  const seller = await login(t, randomPhone());
  const registration = randomRegistration();
  const [m] = await migratorQuery<{ make_id: string; model_id: string }>(`select make_id, id as model_id from vehicle.models order by name limit 1`);
  const res = await seller
    .auth(t.http.post('/v1/me/listing-submissions'))
    .set('Idempotency-Key', randomUUID())
    .send({
      registration,
      seller_name: 'Ravi Kumar',
      contact_phone: '9876543210',
      ...m,
      mfg_year: 2019,
      km_driven: 41000,
      owner_number: 1,
      fuel: 'petrol',
      city_slug: 'bengaluru',
      expected_price_paise: 650000_00,
      photos: await sellerPhotos(t, seller),
      ...over,
    })
    .expect(201);
  return { id: res.body.data.id, tdNumber: res.body.data.td_number, registration, seller };
}

export interface EvaluatedCase {
  caseId: string;
  vehicleId: string;
  registration: string;
  seller: Session;
}

/**
 * Seller submission → qualify → evaluation job → full offline inspection (all OK, 42,100 km)
 * → QC approval. Returns a case in status `evaluated`.
 */
export async function evaluatedCase(t: TestApp, ops: Session, qc: Session, opts: { expectedPricePaise?: number } = {}): Promise<EvaluatedCase> {
  const seller = await login(t, randomPhone());
  const registration = randomRegistration();
  const created = await seller
    .auth(t.http.post('/v1/me/sell-requests'))
    .set('Idempotency-Key', randomUUID())
    .send({ registration, km_driven: 42000, city_slug: 'bengaluru', ...(opts.expectedPricePaise ? { expected_price_paise: opts.expectedPricePaise } : {}) })
    .expect(201);
  const caseId = created.body.data.case_id as string;
  const q = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/qualify`)).send({ version: 1 }).expect(200);

  const ins = await makeInspector(t);
  const job = await ops
    .auth(t.http.post(`/v1/ops/cases/${caseId}/evaluation-jobs`))
    .send({ case_version: q.body.data.version, scheduled_start: new Date(Date.now() + 3600_000).toISOString(), address: '12 MG Road, Bengaluru', assignee_id: ins.session.userId })
    .expect(201);
  await inspectAndApprove(t, qc, ins, job.body.data.id, registration);
  const [c] = await migratorQuery<{ status: string; vehicle_id: string }>(`select status, vehicle_id from acquisition.acquisition_cases where id = $1`, [caseId]);
  expect(c!.status).toBe('evaluated');
  return { caseId, vehicleId: c!.vehicle_id, registration, seller };
}

/** Fills in the vehicle details routing needs (year etc.). */
export async function setVehicleYear(t: TestApp, ops: Session, vehicleId: string, year: number) {
  const v = await ops.auth(t.http.get(`/v1/ops/vehicles/${vehicleId}`)).expect(200);
  const models = await t.http.get('/v1/public/catalog/makes/hyundai/models').expect(200);
  const creta = models.body.data.find((m: { slug: string }) => m.slug === 'creta');
  await ops
    .auth(t.http.patch(`/v1/ops/vehicles/${vehicleId}`))
    .send({ version: v.body.data.version, model_id: creta.id, mfg_year: year, fuel: 'petrol', transmission: 'manual' })
    .expect(200);
}

/** Inspector completes the job offline (all OK, 42,100 km, every required shot), then QC approves. Returns the inspection id. */
export async function inspectAndApprove(t: TestApp, qc: Session, ins: Inspector, jobId: string, registration: string): Promise<string> {
  const pull = await ins.session.auth(t.http.get('/v1/inspector/sync')).set('X-Device-Id', ins.deviceId).expect(200);
  const template = pull.body.data.templates[0] as TemplateView;

  const inspectionId = randomUUID();
  const mutations: SyncMutation[] = [
    mut('START_INSPECTION', { inspection_id: inspectionId, job_id: jobId, template_id: template.id, started_at: now() }),
    mut('CHECK_IN', { inspection_id: inspectionId, at: now(), lat: 12.97, lng: 77.59, accuracy_m: 8 }),
    mut('SET_IDENTITY', { inspection_id: inspectionId, registration_seen: registration, odometer_km: 42100 }),
  ];
  for (const item of template.items) {
    const answer = item.input_type === 'flag' ? { severity: null, value: false } : item.input_type === 'condition' ? { severity: 'ok' } : { value: 'n/a' };
    mutations.push(mut('UPSERT_ANSWER', { inspection_id: inspectionId, answer_id: randomUUID(), item_code: item.code, ...answer, updated_at: now() }));
  }
  for (const position of ['fl', 'fr', 'rl', 'rr']) mutations.push(mut('UPSERT_TYRE', { inspection_id: inspectionId, position, tread_mm: 6.5 }));
  for (const shot of template.shots.filter((s) => s.required)) {
    const mediaId = await uploadFile(t, ins.session, 'inspection');
    mutations.push(mut('ATTACH_MEDIA', { inspection_id: inspectionId, media_id: mediaId, shot_code: shot.code, captured_at: now() }));
  }
  mutations.push(mut('SUBMIT_INSPECTION', { inspection_id: inspectionId, submitted_at: now() }));
  const pushed = await ins.session.auth(t.http.post('/v1/inspector/sync/mutations')).set('X-Device-Id', ins.deviceId).send({ mutations }).expect(200);
  expect(pushed.body.data.results.every((r: { status: string }) => r.status === 'applied')).toBe(true);

  const claimed = await qc.auth(t.http.post(`/v1/ops/inspections/${inspectionId}/qc/claim`)).expect(200);
  await qc.auth(t.http.post(`/v1/ops/inspections/${inspectionId}/qc/decision`)).send({ version: claimed.body.data.version, outcome: 'approved' }).expect(200);
  return inspectionId;
}

export interface StockCar {
  unitId: string;
  vehicleId: string;
  registration: string;
  costPaise: number;
}

/**
 * A Trust Drive-owned car ready for sale with an approved certification report. The purchase
 * itself is seeded directly (the purchase flow is covered by purchase.test.ts): stock unit,
 * ownership and a ₹6,00,000 + ₹12,500 refurb cost in the ledger.
 */
export async function certifiedStockCar(t: TestApp, ops: Session, qc: Session): Promise<StockCar> {
  const ec = await evaluatedCase(t, ops, qc);
  await setVehicleYear(t, ops, ec.vehicleId, 2021);
  const [hub] = await migratorQuery<{ id: string }>(`select h.id from vehicle.hubs h join vehicle.cities c on c.id = h.city_id where c.slug = 'bengaluru' limit 1`);
  const [unit] = await migratorQuery<{ id: string }>(
    `insert into inventory.inventory_units (unit_number, vehicle_id, hub_id, status, ready_at)
     values ('STK-TEST-' || substr(md5(random()::text), 1, 8), $1, $2, 'ready', now()) returning id`,
    [ec.vehicleId, hub!.id],
  );
  await migratorQuery(
    `insert into vehicle.vehicle_ownerships (vehicle_id, owner_party_id, period, source) values ($1, '7d000000-0000-4000-8000-000000000001', tstzrange(now(), null), 'manual')`,
    [ec.vehicleId],
  );
  await migratorQuery(
    `with e as (
       insert into finance.journal_entries (entry_number, entry_type, source_type, source_id, description, idempotency_key)
       values ('JE-TEST-' || substr(md5(random()::text), 1, 10), 'purchase_committed', 'test', $1::uuid, 'Seeded purchase', 'test:' || $1::uuid::text) returning id)
     insert into finance.journal_lines (entry_id, account_code, debit_paise, credit_paise, vehicle_id)
     select e.id, x.code, x.dr, x.cr, $2 from e, (values ('1200', 60000000, 0), ('1210', 1250000, 0), ('2200', 0, 61250000)) as x(code, dr, cr)`,
    [unit!.id, ec.vehicleId],
  );
  const ins = await makeInspector(t);
  const job = await ops
    .auth(t.http.post(`/v1/ops/inventory/${unit!.id}/certification-jobs`))
    .send({ scheduled_start: new Date(Date.now() + 3600_000).toISOString(), assignee_id: ins.session.userId })
    .expect(201);
  expect(job.body.data.purpose).toBe('certification');
  await inspectAndApprove(t, qc, ins, job.body.data.id, ec.registration);
  return { unitId: unit!.id, vehicleId: ec.vehicleId, registration: ec.registration, costPaise: 61250000 };
}

function randomGstin() {
  const letters = () => Array.from({ length: 5 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
  const digits = String(Math.floor(Math.random() * 10_000)).padStart(4, '0');
  return `29${letters()}${digits}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}1Z${Math.floor(Math.random() * 10)}`;
}

export interface ActiveDealer {
  session: Session;
  orgId: string;
  name: string;
}

/** Applies, has staff verify KYC and activate, and records the ₹25,000 deposit (finance). */
export async function activeDealer(t: TestApp, ops: Session, finance: Session, name: string): Promise<ActiveDealer> {
  const session = await login(t, randomPhone());
  const documents = [];
  for (const doc_type of ['gstin_certificate', 'pan_card', 'cancelled_cheque']) {
    documents.push({ doc_type, media_id: await uploadFile(t, session, 'dealer_document', 'application/pdf') });
  }
  const res = await session
    .auth(t.http.post('/v1/dealers/applications'))
    .send({ legal_name: `${name} Motors Pvt Ltd`, trade_name: name, gstin: randomGstin(), city_slug: 'bengaluru', address: '42 Hosur Road, Bengaluru 560068', operating_city_slugs: ['bengaluru'], documents })
    .expect(201);
  const orgId = res.body.data.organisation_id as string;
  for (const doc of ['gstin_certificate', 'pan_card', 'cancelled_cheque']) {
    await ops.auth(t.http.post(`/v1/ops/dealers/${orgId}/documents/${doc}/verify`)).send({ status: 'verified' }).expect(200);
  }
  await ops.auth(t.http.post(`/v1/ops/dealers/${orgId}/activate`)).send({ version: res.body.data.version }).expect(200);
  await finance.auth(t.http.post(`/v1/ops/dealers/${orgId}/receipts`)).send({ purpose: 'deposit', amount_paise: 25_000_00, bank_reference: `DEP${randomUUID().slice(0, 12)}` }).expect(201);
  return { session, orgId, name };
}

/**
 * A verified listing waiting for the admin's final decision: submitted, reviewed, inspected on the web portal (Exterior
 * Poor with a note, Tyres Average, Documents Not verified, the rest Good; private notes and proposed remarks), QC
 * approved and priced at `pricePaise`.
 */
export async function verifiedReadyForDecision(
  t: TestApp,
  who: { admin: Session; qc: Session; inspector: Inspector },
  opts: { pricePaise?: number; privateNote?: string; itemNote?: string } = {},
): Promise<VerifiedSubmission> {
  const { admin, qc, inspector } = who;
  const sub = async (id: string) => (await admin.auth(t.http.get(`/v1/ops/verified/${id}`)).expect(200)).body.data;
  const s = await submitVerifiedListing(t);
  const r = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: (await sub(s.id)).version }).expect(200);
  const a = await admin
    .auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`))
    .send({ version: r.body.data.version, inspector_id: inspector.session.userId, scheduled_start: new Date(Date.now() + 86_400_000).toISOString(), address: '12 MG Road, Bengaluru' })
    .expect(200);
  const jobId = a.body.data.inspection.job_id;
  const ins = inspector.session;
  const items = ['exterior_condition', 'tyre_condition', 'interior_condition', 'engine_condition', 'mechanical_condition', 'odometer_reading', 'document_verification', 'ownership_verification', 'accident_history', 'additional_observations'];
  await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/start`)).send({ lat: 12.97, lng: 77.59, accuracy_m: 12 }).expect(200);
  await ins
    .auth(t.http.put(`/v1/inspector/jobs/${jobId}/report`))
    .send({
      registration_seen: s.registration,
      odometer_km: 41500,
      answers: items.map((item_code) => ({
        item_code,
        severity: item_code === 'exterior_condition' ? 'major' : item_code === 'tyre_condition' ? 'minor' : item_code === 'document_verification' ? 'na' : 'ok',
        note: item_code === 'exterior_condition' ? (opts.itemNote ?? 'Scratch near the rear number plate') : null,
      })),
      notes: opts.privateNote ?? 'Seller wants cash quickly',
      public_remarks: 'Well kept. Front bumper scuffed.',
    })
    .expect(200);
  for (const p of [{ shot_code: 'odometer' }, { item_code: 'exterior_condition' }]) {
    await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/photos`)).send({ media_id: await uploadFile(t, ins, 'inspection'), ...p }).expect(200);
  }
  const done = (await ins.auth(t.http.post(`/v1/inspector/jobs/${jobId}/submit`)).expect(200)).body.data;
  const claimed = await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspection.id}/qc/claim`)).expect(200);
  await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspection.id}/qc/decision`)).send({ version: claimed.body.data.version, outcome: 'approved' }).expect(200);
  await admin
    .auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`))
    .send({ version: (await sub(s.id)).version, final_price_paise: opts.pricePaise ?? 610000_00, remark: 'Agreed on call' })
    .expect(200);
  return s;
}

/** Photos an admin may publish today: front, rear and corner views need an approved masked copy first. */
export function publishable<T extends { slot?: string | null; shot_code?: string | null; media_id: string }>(photos: T[]): string[] {
  const held = ['front', 'front_left', 'front_right', 'rear', 'rear_left', 'rear_right', 'vin_plate', 'reg_plate', 'keys'];
  return photos.filter((p) => !held.includes((p.slot ?? p.shot_code ?? '') as string)).map((p) => p.media_id);
}
