/**
 * Closing a seller lead (close, reject, duplicate) cancels its open inspection, so nobody inspects or QC-approves a
 * car for a lead that is already closed. A lead in the verified-listing flow is rejected from Verified listings only.
 * (Found in dev: a lead closed as "not good" still had its inspection done and QC-approved.)
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeInspector, mut, now, submitVerifiedListing, type Inspector } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

describe('closing a seller lead cancels its open inspection', () => {
  let t: TestApp;
  let ops: Session;
  let inspector: Inspector;

  beforeAll(async () => {
    t = await bootApp();
    ops = await loginStaff(t, 'admin');
    inspector = await makeInspector(t);
  });
  afterAll(async () => t?.close());

  /** A lead with an evaluation inspection booked and assigned. */
  async function leadWithInspection() {
    const seller = await login(t, randomPhone());
    const created = await seller
      .auth(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', randomUUID())
      .send({ registration: randomRegistration(), km_driven: 42000, city_slug: 'bengaluru' })
      .expect(201);
    const caseId = created.body.data.case_id as string;
    const q = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/qualify`)).send({ version: 1 }).expect(200);
    const job = (
      await ops
        .auth(t.http.post(`/v1/ops/cases/${caseId}/evaluation-jobs`))
        .send({ case_version: q.body.data.version, scheduled_start: new Date(Date.now() + 3600_000).toISOString(), address: '12 MG Road, Bengaluru', assignee_id: inspector.session.userId })
        .expect(201)
    ).body.data as { id: string };
    return { caseId, jobId: job.id };
  }
  const caseVersion = async (caseId: string) => (await ops.auth(t.http.get(`/v1/ops/cases/${caseId}`)).expect(200)).body.data.version as number;
  const jobRow = async (jobId: string) =>
    (await migratorQuery<{ status: string; cancel_reason: string | null }>(`select status, cancel_reason from inspection.inspection_jobs where id = $1`, [jobId]))[0]!;

  it('closing the lead cancels a booked inspection; the inspector no longer has it', async () => {
    const { caseId, jobId } = await leadWithInspection();
    const pulled = await inspector.session.auth(t.http.get('/v1/inspector/sync')).set('X-Device-Id', inspector.deviceId).expect(200);
    expect(pulled.body.data.jobs.map((j: { id: string }) => j.id)).toContain(jobId);

    const closed = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/close`)).send({ version: await caseVersion(caseId), reason: 'not good' }).expect(200);
    expect(closed.body.data.status).toBe('closed_lost');
    expect(await jobRow(jobId)).toEqual({ status: 'cancelled', cancel_reason: 'Lead closed: not good' });
    const after = await inspector.session.auth(t.http.get('/v1/inspector/sync')).set('X-Device-Id', inspector.deviceId).expect(200);
    expect(after.body.data.jobs.map((j: { id: string }) => j.id)).not.toContain(jobId);
  });

  it('an inspection already started or waiting for QC is cancelled too, and drops out of the QC queue', async () => {
    const { caseId, jobId } = await leadWithInspection();
    const pulled = await inspector.session.auth(t.http.get('/v1/inspector/sync')).set('X-Device-Id', inspector.deviceId).expect(200);
    const job = pulled.body.data.jobs.find((j: { id: string }) => j.id === jobId);
    const inspectionId = randomUUID();
    await inspector.session
      .auth(t.http.post('/v1/inspector/sync/mutations'))
      .set('X-Device-Id', inspector.deviceId)
      .send({ mutations: [mut('START_INSPECTION', { inspection_id: inspectionId, job_id: jobId, template_id: job.template_id, started_at: now() })] })
      .expect(200);
    expect((await jobRow(jobId)).status).toBe('in_progress');

    await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/close`)).send({ version: await caseVersion(caseId), reason: 'Seller sold it elsewhere' }).expect(200);
    expect(await jobRow(jobId)).toEqual({ status: 'cancelled', cancel_reason: 'Lead closed: Seller sold it elsewhere' });
    // The phone can no longer send anything for it.
    const late = await inspector.session
      .auth(t.http.post('/v1/inspector/sync/mutations'))
      .set('X-Device-Id', inspector.deviceId)
      .send({ mutations: [mut('SET_IDENTITY', { inspection_id: inspectionId, registration_seen: 'KA01AB1234', odometer_km: 1000 })] })
      .expect(200);
    expect(late.body.data.results[0].status).not.toBe('applied');
    const queue = (await ops.auth(t.http.get('/v1/ops/qc/queue')).expect(200)).body.data;
    expect(queue.map((q: { job_id: string }) => q.job_id)).not.toContain(jobId);
  });

  it('a lead in the verified-listing flow is not closed from the lead page', async () => {
    const s = await submitVerifiedListing(t);
    const [row] = await migratorQuery<{ case_id: string }>(`select case_id from acquisition.listing_submissions where id = $1`, [s.id]);
    const res = await ops.auth(t.http.post(`/v1/ops/cases/${row!.case_id}/close`)).send({ version: await caseVersion(row!.case_id), reason: 'Testing' }).expect(409);
    expect(res.body.error.message).toBe(`This car is a TrustDrive verified listing (${s.tdNumber}). Reject it from Verified listings instead.`);
    const [c] = await migratorQuery<{ status: string }>(`select status from acquisition.acquisition_cases where id = $1`, [row!.case_id]);
    expect(c!.status).not.toBe('closed_lost');
  });
});
