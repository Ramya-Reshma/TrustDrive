/**
 * TrustDrive verified listings (ADR 0016). Phase 4: the inspector's side. Only the assigned inspector sees the job,
 * its identifiers and the seller's original photos; the 10-item report is filled in the web portal (or the phone
 * app) and moves the submission along; QC's decision hands it back to the admin.
 */
import { randomUUID } from 'node:crypto';
import type { TemplateView } from '@trust-drive/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, makeInspector, mut, now, submitVerifiedListing, uploadFile, type Inspector, type VerifiedSubmission } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const tomorrow = () => new Date(Date.now() + 24 * 3600_000).toISOString();
/** The spec's 10 items, grouped by section (exterior with tyres, engine with mechanicals) as the scoring expects. */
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
const BENGALURU = { lat: 12.97, lng: 77.59, accuracy_m: 12 };

async function titles(userId: string, link: string) {
  const rows = await migratorQuery<{ title: string }>(`select title from notify.notifications where recipient_user_id = $1 and channel = 'in_app' and link = $2 order by created_at`, [userId, link]);
  return rows.map((r) => r.title);
}

describe('TrustDrive verified listings: inspector portal (phase 4)', () => {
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

  /** Seller submits, admin reviews and books `inspector`; returns the job id. */
  async function booked(): Promise<{ s: VerifiedSubmission; jobId: string }> {
    const s = await submitVerifiedListing(t);
    const r = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: (await sub(s.id)).version }).expect(200);
    const a = await admin
      .auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`))
      .send({ version: r.body.data.version, inspector_id: inspector.session.userId, scheduled_start: tomorrow(), address: '12 MG Road, Bengaluru', instructions: 'Check the bumper' })
      .expect(200);
    return { s, jobId: a.body.data.inspection.job_id };
  }

  const job = (path = '') => (id: string) => `/v1/inspector/jobs/${id}${path}`;

  /** A complete web report, submitted. */
  async function webReport(jobId: string, registration: string) {
    await inspector.session.auth(t.http.post(job('/start')(jobId))).send(BENGALURU).expect(200);
    await inspector.session
      .auth(t.http.put(job('/report')(jobId)))
      .send({ registration_seen: registration, odometer_km: 41500, answers: ITEMS.map((item_code) => ({ item_code, severity: 'ok' })) })
      .expect(200);
    const photo = await uploadFile(t, inspector.session, 'inspection');
    await inspector.session.auth(t.http.post(job('/photos')(jobId))).send({ media_id: photo, shot_code: 'odometer' }).expect(200);
    return (await inspector.session.auth(t.http.post(job('/submit')(jobId))).expect(200)).body.data;
  }

  it('the assigned inspector sees both identifiers, the instructions and the seller’s original photos; nobody else does', async () => {
    const { s, jobId } = await booked();
    const admins = await sub(s.id);

    const counts = await inspector.session.auth(t.http.get('/v1/inspector/summary')).expect(200);
    expect(counts.body.data.pending).toBeGreaterThanOrEqual(1);
    const list = await inspector.session.auth(t.http.get('/v1/inspector/jobs')).query({ bucket: 'pending' }).expect(200);
    expect(list.body.data.find((j: { id: string }) => j.id === jobId)).toMatchObject({ td_number: s.tdNumber, registration: s.registration, verified: true, inspection_status: null });

    const view = (await inspector.session.auth(t.http.get(job()(jobId))).expect(200)).body.data;
    expect(view).toMatchObject({ td_number: s.tdNumber, registration: s.registration, instructions: 'Check the bumper', web_supported: true, inspection: null });
    expect(view.vehicle).toMatchObject({ mfg_year: 2019, fuel: 'petrol', km_driven: 41000, owner_number: 1 });
    // The very same files the seller uploaded and the admin sees, in the same order.
    expect(view.seller_photos.map((p: { media_id: string }) => p.media_id)).toEqual(admins.photos.map((p: { media_id: string }) => p.media_id));
    expect(view.template.code).toBe('verified');
    expect(view.template.items.map((i: { code: string }) => i.code)).toEqual(ITEMS);
    expect(view.template.tyre_readings_required).toBe(false);
    // The inspector never sees the seller's name, phone or the prices.
    expect(JSON.stringify(view)).not.toMatch(/Ravi|9876543210|650000/);

    const photo = view.seller_photos[0].media_id;
    await inspector.session.auth(t.http.get(`/v1/media/${photo}/url`)).expect(200);
    expect(await migratorQuery(`select 1 from media.media_access_log where media_id = $1 and user_id = $2`, [photo, inspector.session.userId])).toHaveLength(1);

    // Another inspector, the seller and a customer: not found / forbidden, nothing revealed.
    await other.session.auth(t.http.get(job()(jobId))).expect(404);
    await other.session.auth(t.http.post(job('/start')(jobId))).send(BENGALURU).expect(404);
    await other.session.auth(t.http.get(`/v1/media/${photo}/url`)).expect(404);
    const theirs = await other.session.auth(t.http.get('/v1/inspector/jobs')).expect(200);
    expect(theirs.body.data.map((j: { id: string }) => j.id)).not.toContain(jobId);
    await s.seller.auth(t.http.get('/v1/inspector/jobs')).expect(403);
    await s.seller.auth(t.http.get(job()(jobId))).expect(403);

    // The phone app gets the same job with the TD id and the instructions.
    const pull = await inspector.session.auth(t.http.get('/v1/inspector/sync')).set('X-Device-Id', inspector.deviceId).expect(200);
    expect(pull.body.data.jobs.find((j: { id: string }) => j.id === jobId)).toMatchObject({ td_number: s.tdNumber, instructions: 'Check the bumper', verified: true });
  });

  it('a web report: check in, rate the 10 items, add photos, submit; the car moves on and the admins are told', async () => {
    const { s, jobId } = await booked();
    const ins = inspector.session;
    await ins.auth(t.http.put(job('/report')(jobId))).send({ odometer_km: 1 }).expect(409); // not started

    const started = (await ins.auth(t.http.post(job('/start')(jobId))).send(BENGALURU).expect(200)).body.data;
    expect(started.inspection).toMatchObject({ channel: 'web', status: 'in_progress', editable: true });
    expect(started.inspection.checked_in_at).not.toBeNull();
    await ins.auth(t.http.post(job('/start')(jobId))).send(BENGALURU).expect(200); // harmless retry
    expect((await sub(s.id)).status).toBe('inspection_in_progress');

    const early = await ins.auth(t.http.post(job('/submit')(jobId))).expect(422);
    expect(early.body.error.code).toBe('INSPECTION_INCOMPLETE');

    await ins.auth(t.http.put(job('/report')(jobId))).send({ answers: [{ item_code: 'engine_oil_leak', severity: 'ok' }] }).expect(422);
    await ins.auth(t.http.put(job('/report')(jobId))).send({ answers: [{ item_code: 'engine_condition', severity: 'great' }] }).expect(422);
    const saved = (
      await ins
        .auth(t.http.put(job('/report')(jobId)))
        .send({
          registration_seen: s.registration.toLowerCase(),
          odometer_km: 41520,
          answers: ITEMS.map((item_code) => ({ item_code, severity: item_code === 'exterior_condition' ? 'major' : item_code === 'document_verification' ? 'na' : 'ok', note: item_code === 'exterior_condition' ? 'Deep scratch, rear bumper' : null })),
          notes: 'Seller was helpful',
          public_remarks: 'Well kept, single owner. Rear bumper needs a repaint.',
        })
        .expect(200)
    ).body.data;
    expect(saved.inspection).toMatchObject({ registration_seen: s.registration, odometer_km: 41520, public_remarks: 'Well kept, single owner. Rear bumper needs a repaint.' });
    // "Poor" needs a close-up and the inspector's own odometer photo is required.
    expect(saved.inspection.missing).toEqual(expect.arrayContaining([{ code: 'ITEM_PHOTO_MISSING', ref: 'exterior_condition' }, { code: 'SHOT_MISSING', ref: 'odometer' }]));
    expect(saved.inspection.missing).toHaveLength(2);

    // Photos: the inspector's own uploads only, never the seller's files.
    await ins.auth(t.http.post(job('/photos')(jobId))).send({ media_id: saved.seller_photos[0].media_id, shot_code: 'extra' }).expect(422);
    await ins.auth(t.http.post(job('/photos')(jobId))).send({ media_id: randomUUID(), shot_code: 'extra', item_code: 'engine_condition' }).expect(422);
    const odo = await uploadFile(t, ins, 'inspection');
    const scratch = await uploadFile(t, ins, 'inspection');
    const extra = await uploadFile(t, ins, 'inspection');
    await ins.auth(t.http.post(job('/photos')(jobId))).send({ media_id: odo, shot_code: 'odometer' }).expect(200);
    await ins.auth(t.http.post(job('/photos')(jobId))).send({ media_id: scratch, item_code: 'exterior_condition' }).expect(200);
    await ins.auth(t.http.post(job('/photos')(jobId))).send({ media_id: extra, shot_code: 'extra' }).expect(200);
    const removed = (await ins.auth(t.http.delete(job(`/photos/${extra}`)(jobId))).expect(200)).body.data;
    expect(removed.inspection.photos.map((p: { media_id: string }) => p.media_id).sort()).toEqual([odo, scratch].sort());
    expect(removed.inspection.missing).toEqual([]);

    const done = (await ins.auth(t.http.post(job('/submit')(jobId))).expect(200)).body.data;
    expect(done.inspection).toMatchObject({ status: 'submitted', editable: false });
    expect(done.status).toBe('submitted');
    await ins.auth(t.http.put(job('/report')(jobId))).send({ odometer_km: 1 }).expect(409);

    const after = await sub(s.id);
    expect(after.status).toBe('inspection_completed');
    expect(after.history.map((h: { to_status: string }) => h.to_status)).toEqual(expect.arrayContaining(['inspection_in_progress', 'inspection_completed']));
    const [answer] = await migratorQuery<{ severity: string; note: string }>(
      `select a.severity, a.note from inspection.inspection_answers a join inspection.checklist_items i on i.id = a.item_id join inspection.inspections x on x.id = a.inspection_id where x.job_id = $1 and i.code = 'exterior_condition'`,
      [jobId],
    );
    expect(answer).toEqual({ severity: 'major', note: 'Deep scratch, rear bumper' });

    await drainOutbox(t);
    expect(await titles(admin.userId, `/ops/verified/${s.id}`)).toEqual(expect.arrayContaining([`Inspection started: ${s.tdNumber}`, `Inspection report in: ${s.tdNumber}`]));
    const completed = await ins.auth(t.http.get('/v1/inspector/jobs')).query({ bucket: 'completed' }).expect(200);
    expect(completed.body.data.map((j: { id: string }) => j.id)).toContain(jobId);
  });

  it('QC approval sends the car to final approval; a QC rejection hands it back to the admin to book again', async () => {
    const a = await booked();
    const reportA = await webReport(a.jobId, a.s.registration);
    // Inspectors cannot review or approve anything themselves.
    await inspector.session.auth(t.http.post(`/v1/ops/inspections/${reportA.inspection.id}/qc/claim`)).expect(403);
    await inspector.session.auth(t.http.post(`/v1/ops/verified/${a.s.id}/start-review`)).send({ version: 1 }).expect(403);

    const claimed = await qc.auth(t.http.post(`/v1/ops/inspections/${reportA.inspection.id}/qc/claim`)).expect(200);
    await qc.auth(t.http.post(`/v1/ops/inspections/${reportA.inspection.id}/qc/decision`)).send({ version: claimed.body.data.version, outcome: 'approved' }).expect(200);
    expect((await sub(a.s.id)).status).toBe('pending_final_approval');
    await drainOutbox(t);
    expect(await titles(admin.userId, `/ops/verified/${a.s.id}`)).toContain(`Ready for final approval: ${a.s.tdNumber}`);

    const b = await booked();
    const reportB = await webReport(b.jobId, b.s.registration);
    const claimedB = await qc.auth(t.http.post(`/v1/ops/inspections/${reportB.inspection.id}/qc/claim`)).expect(200);
    await qc.auth(t.http.post(`/v1/ops/inspections/${reportB.inspection.id}/qc/decision`)).send({ version: claimedB.body.data.version, outcome: 'rejected', notes: 'Photos blurred' }).expect(200);
    const back = await sub(b.s.id);
    expect(back.status).toBe('under_admin_review');
    expect(back.inspection).toBeNull();
    // No orphan reinspection job: the admin books the next one from the review page.
    const jobs = await migratorQuery<{ status: string }>(`select j.status from inspection.inspection_jobs j join acquisition.listing_submissions s on s.case_id = j.case_id where s.id = $1`, [b.s.id]);
    expect(jobs.map((j) => j.status)).toEqual(['cancelled']);
    const again = await admin
      .auth(t.http.post(`/v1/ops/verified/${b.s.id}/assign-inspector`))
      .send({ version: back.version, inspector_id: other.session.userId, scheduled_start: tomorrow(), address: '12 MG Road, Bengaluru' })
      .expect(200);
    expect(again.body.data.status).toBe('inspector_assigned');
    // The first inspector has lost access to this car's photos; the new one has it.
    await inspector.session.auth(t.http.get(`/v1/media/${back.photos[0].media_id}/url`)).expect(404);
    await other.session.auth(t.http.get(`/v1/media/${back.photos[0].media_id}/url`)).expect(200);
  });

  it('the phone app uses the same 10-item checklist and moves the submission the same way', async () => {
    const { s, jobId } = await booked();
    const pull = await inspector.session.auth(t.http.get('/v1/inspector/sync')).set('X-Device-Id', inspector.deviceId).expect(200);
    const j = pull.body.data.jobs.find((x: { id: string }) => x.id === jobId);
    const template = pull.body.data.templates.find((x: TemplateView) => x.id === j.template_id) as TemplateView;
    expect(template.code).toBe('verified');

    const inspectionId = randomUUID();
    const mutations = [
      mut('START_INSPECTION', { inspection_id: inspectionId, job_id: jobId, template_id: template.id, started_at: now() }),
      mut('CHECK_IN', { inspection_id: inspectionId, at: now(), ...BENGALURU }),
      mut('SET_IDENTITY', { inspection_id: inspectionId, registration_seen: s.registration, odometer_km: 41600 }),
      ...template.items.map((i) => mut('UPSERT_ANSWER', { inspection_id: inspectionId, answer_id: randomUUID(), item_code: i.code, severity: 'ok', updated_at: now() })),
      mut('ATTACH_MEDIA', { inspection_id: inspectionId, media_id: await uploadFile(t, inspector.session, 'inspection'), shot_code: 'odometer', captured_at: now() }),
      mut('SUBMIT_INSPECTION', { inspection_id: inspectionId, submitted_at: now() }),
    ];
    const pushed = await inspector.session.auth(t.http.post('/v1/inspector/sync/mutations')).set('X-Device-Id', inspector.deviceId).send({ mutations }).expect(200);
    // No tyre tread readings are needed for this checklist.
    expect(pushed.body.data.results.map((r: { status: string }) => r.status)).toEqual(mutations.map(() => 'applied'));
    expect((await sub(s.id)).status).toBe('inspection_completed');

    // The portal shows it read-only: it belongs to the phone.
    const view = (await inspector.session.auth(t.http.get(job()(jobId))).expect(200)).body.data;
    expect(view.inspection).toMatchObject({ channel: 'app', status: 'submitted', editable: false });
    await inspector.session.auth(t.http.put(job('/report')(jobId))).send({ odometer_km: 1 }).expect(409);
  });
});
