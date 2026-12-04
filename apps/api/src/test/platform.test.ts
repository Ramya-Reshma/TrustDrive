import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGBOSS_CRON_QUEUE, QUEUES } from '../jobs/queues';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type TestApp } from './helpers';

describe('platform: append-only data, media uploads, health, catalog', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('scheduled jobs can run: every queue and the pg-boss internal cron queue are installed by the migrator', async () => {
    // The worker's role cannot create tables; pg-boss swallows that error, so a missing cron queue means
    // scheduled jobs silently never run.
    const rows = await migratorQuery<{ name: string }>(`select name from pgboss.queue`);
    const names = rows.map((r) => r.name);
    for (const q of [...QUEUES, PGBOSS_CRON_QUEUE]) expect(names).toContain(q);
  });

  it('health endpoints respond without auth', async () => {
    await t.http.get('/healthz').expect(200, { status: 'ok' });
    await t.http.get('/readyz').expect(200, { status: 'ready' });
  });

  it('public catalog lists cities and models', async () => {
    const cities = await t.http.get('/v1/public/cities').expect(200);
    expect(cities.body.data.map((c: { slug: string }) => c.slug)).toContain('bengaluru');
    const models = await t.http.get('/v1/public/catalog/makes/hyundai/models').expect(200);
    expect(models.body.data.map((m: { slug: string }) => m.slug)).toContain('creta');
    await t.http.get('/v1/public/catalog/makes/nope/models').expect(404);
  });

  it('the application role cannot modify or delete audit and history rows', async () => {
    await login(t, randomPhone()); // writes an audit row
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await client.connect();
    try {
      await expect(client.query(`update platform.audit_log set action = 'tampered'`)).rejects.toThrow(/permission denied/);
      await expect(client.query(`delete from platform.status_transitions`)).rejects.toThrow(/permission denied/);
      await expect(client.query(`delete from acquisition.case_submissions`)).rejects.toThrow(/permission denied/);
    } finally {
      await client.end();
    }
    // Even the owner role is stopped by the trigger.
    const owner = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL_MIGRATOR });
    await owner.connect();
    try {
      await expect(owner.query(`update platform.audit_log set action = 'tampered'`)).rejects.toThrow(/append-only/);
    } finally {
      await owner.end();
    }
  });

  it('upload flow: slot → signed PUT → complete; checksum verified; idempotent; attachable to a sell request', async () => {
    const s = await login(t, randomPhone());
    const bytes = Buffer.from(`fake-jpeg-${randomUUID()}`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const id = randomUUID();
    const slotBody = { client_media_id: id, context_type: 'case_submission', mime: 'image/jpeg', bytes: bytes.length, sha256 };
    const slot = await s.auth(t.http.post('/v1/media/upload-slots')).send(slotBody).expect(200);
    expect(slot.body.data.status).toBe('pending');
    const url = new URL(slot.body.data.upload.url);

    // Not uploaded yet → cannot complete, and cannot be attached.
    const early = await s.auth(t.http.post(`/v1/media/${id}/complete`)).expect(409);
    expect(early.body.error.code).toBe('UPLOAD_INCOMPLETE');

    // Tampered bytes are refused by the signed URL.
    await t.http.put(url.pathname + url.search).set('content-type', 'image/jpeg').send(Buffer.from('x'.repeat(bytes.length))).expect(422);
    await t.http.put(url.pathname + url.search).set('content-type', 'image/jpeg').send(bytes).expect(200);
    const done = await s.auth(t.http.post(`/v1/media/${id}/complete`)).expect(200);
    expect(done.body.data.status).toBe('uploaded');

    // Retrying the slot is idempotent; reusing the id for other content is not allowed.
    const retry = await s.auth(t.http.post('/v1/media/upload-slots')).send(slotBody).expect(200);
    expect(retry.body.data).toMatchObject({ media_id: id, status: 'uploaded', upload: null });
    await s.auth(t.http.post('/v1/media/upload-slots')).send({ ...slotBody, sha256: 'a'.repeat(64) }).expect(422);

    // Another user cannot see or reuse it.
    const other = await login(t, randomPhone());
    await other.auth(t.http.get(`/v1/media/${id}/url`)).expect(404);
    const steal = await other
      .auth(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', randomUUID())
      .send({ registration: randomRegistration(), km_driven: 1000, city_slug: 'bengaluru', media_ids: [id] })
      .expect(422);
    expect(steal.body.error.code).toBe('VALIDATION_FAILED');

    const res = await s
      .auth(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', randomUUID())
      .send({ registration: randomRegistration(), km_driven: 1000, city_slug: 'bengaluru', media_ids: [id] })
      .expect(201);

    // Ops staff can fetch a signed download URL; the owner can too.
    const ops = await loginStaff(t, 'ops');
    const dl = await ops.auth(t.http.get(`/v1/media/${id}/url`)).expect(200);
    const dlUrl = new URL(dl.body.data.url);
    const file = await t.http.get(dlUrl.pathname + dlUrl.search).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(Buffer.compare(file.body as Buffer, bytes)).toBe(0);
    const detail = await ops.auth(t.http.get(`/v1/ops/cases/${res.body.data.case_id}`)).expect(200);
    expect(detail.body.data.submission_list[0].media_ids).toEqual([id]);
  });

  it('error envelope for unknown routes', async () => {
    const s = await login(t, randomPhone());
    const res = await s.auth(t.http.get('/v1/does-not-exist')).expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
