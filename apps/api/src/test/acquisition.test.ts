import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotifyService } from '../notify/notify.module';
import { OutboxService } from '../platform/outbox.service';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type TestApp } from './helpers';

const sell = (registration: string, extra: Record<string, unknown> = {}) => ({
  registration,
  km_driven: 42000,
  city_slug: 'bengaluru',
  expected_price_paise: 65000000,
  ...extra,
});

describe('acquisition: seller intake and ops case handling', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('requires an Idempotency-Key', async () => {
    const s = await login(t, randomPhone());
    const res = await s.auth(t.http.post('/v1/me/sell-requests')).send(sell(randomRegistration())).expect(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('creates a case with vehicle, submission, odometer reading, ops task, outbox event and audit', async () => {
    const s = await login(t, randomPhone());
    const reg = randomRegistration();
    const res = await s
      .auth(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', randomUUID())
      .send(sell(`${reg.slice(0, 2)}-${reg.slice(2, 4)} ${reg.slice(4)}`))
      .expect(201);
    expect(res.body.data.outcome).toBe('created');
    expect(res.body.data.case_number).toMatch(/^CASE-\d{4}-\d{6}$/);
    const caseId = res.body.data.case_id;

    const [c] = await migratorQuery<{ status: string; reg: string; km: number }>(
      `select c.status, v.registration_normalized as reg, c.km_at_submission as km
       from acquisition.acquisition_cases c join vehicle.vehicles v on v.id = c.vehicle_id where c.id = $1`,
      [caseId],
    );
    expect(c).toEqual({ status: 'new', reg, km: 42000 });
    const tasks = await migratorQuery<{ type: string }>(`select type from ops.ops_tasks where entity_id = $1`, [caseId]);
    expect(tasks.map((x) => x.type)).toEqual(['call_seller']);
    const events = await migratorQuery<{ event_type: string }>(`select event_type from platform.outbox_events where aggregate_id = $1`, [caseId]);
    expect(events.map((e) => e.event_type)).toEqual(['case.created']);
    const transitions = await migratorQuery<{ to_status: string }>(`select to_status from platform.status_transitions where entity_id = $1`, [caseId]);
    expect(transitions.map((x) => x.to_status)).toEqual(['new']);

    const mine = await s.auth(t.http.get('/v1/me/sell-requests')).expect(200);
    expect(mine.body.data.map((x: { id: string }) => x.id)).toContain(caseId);
  });

  it('replays the same response for a repeated Idempotency-Key and rejects a different body', async () => {
    const s = await login(t, randomPhone());
    const key = randomUUID();
    const body = sell(randomRegistration());
    const first = await s.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', key).send(body).expect(201);
    const replay = await s.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', key).send(body).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    const mismatch = await s
      .auth(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', key)
      .send({ ...body, km_driven: 1 })
      .expect(422);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const cases = await migratorQuery(`select 1 from acquisition.acquisition_cases where id = $1`, [first.body.data.case_id]);
    expect(cases).toHaveLength(1);
  });

  it('same car from a different person links to the open case and flags an ownership conflict', async () => {
    const reg = randomRegistration();
    const a = await login(t, randomPhone());
    const b = await login(t, randomPhone());
    const first = await a.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send(sell(reg)).expect(201);
    const second = await b.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send(sell(reg.toLowerCase())).expect(201);
    expect(second.body.data.outcome).toBe('linked_to_existing');
    expect(second.body.data.case_id).toBe(first.body.data.case_id);

    const vehicles = await migratorQuery(`select id from vehicle.vehicles where registration_normalized = $1`, [reg]);
    expect(vehicles).toHaveLength(1);
    const [c] = await migratorQuery<{ flags: string[]; subs: number }>(
      `select flags, (select count(*)::int from acquisition.case_submissions s where s.case_id = c.id) as subs
       from acquisition.acquisition_cases c where c.id = $1`,
      [first.body.data.case_id],
    );
    expect(c!.flags).toEqual(['ownership_conflict']);
    expect(c!.subs).toBe(2);
    const tasks = await migratorQuery<{ type: string }>(`select type from ops.ops_tasks where entity_id = $1 order by type`, [first.body.data.case_id]);
    expect(tasks.map((x) => x.type)).toEqual(['call_seller', 'resolve_ownership_conflict']);
    // b cannot see a's case through the seller API.
    await b.auth(t.http.get(`/v1/me/sell-requests/${first.body.data.case_id}`)).expect(404);
  });

  it('concurrent submissions of the same car produce exactly one vehicle and one open case', async () => {
    const reg = randomRegistration();
    const sellers = await Promise.all([1, 2, 3, 4, 5].map(() => login(t, randomPhone())));
    const results = await Promise.all(
      sellers.map((s) => s.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send(sell(reg))),
    );
    for (const r of results) expect(r.status).toBe(201);
    const outcomes = results.map((r) => r.body.data.outcome).sort();
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
    expect(new Set(results.map((r) => r.body.data.case_id)).size).toBe(1);
    const vehicles = await migratorQuery(`select id from vehicle.vehicles where registration_normalized = $1`, [reg]);
    expect(vehicles).toHaveLength(1);
    const subs = await migratorQuery<{ n: number }>(
      `select count(*)::int as n from acquisition.case_submissions where case_id = $1`,
      [results[0]!.body.data.case_id],
    );
    expect(subs[0]!.n).toBe(5);
  });

  it('validates registration and city', async () => {
    const s = await login(t, randomPhone());
    const bad = await s.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send(sell('HELLO')).expect(422);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    await s
      .auth(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', randomUUID())
      .send(sell(randomRegistration(), { city_slug: 'atlantis' }))
      .expect(422);
    await s
      .auth(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', randomUUID())
      .send({ ...sell(randomRegistration()), unexpected: true })
      .expect(422);
  });

  it('ops qualifies and rejects with optimistic locking and a full history', async () => {
    const seller = await login(t, randomPhone());
    const created = await seller.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send(sell(randomRegistration())).expect(201);
    const caseId = created.body.data.case_id;
    const ops = await loginStaff(t, 'ops');

    const list = await ops.auth(t.http.get('/v1/ops/cases?status=new&limit=100')).expect(200);
    expect(list.body.data.some((c: { id: string }) => c.id === caseId)).toBe(true);

    const detail = await ops.auth(t.http.get(`/v1/ops/cases/${caseId}`)).expect(200);
    expect(detail.body.data.allowed_events.sort()).toEqual(['close_lost', 'mark_duplicate', 'qualify', 'reject']);
    expect(detail.body.data.seller_phone).toMatch(/^\+91\d{10}$/);
    const v1 = detail.body.data.version;

    const q = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/qualify`)).send({ version: v1 }).expect(200);
    expect(q.body.data.status).toBe('qualifying');
    const stale = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/reject`)).send({ version: v1, reason: 'Not a car' }).expect(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/reject`)).send({ version: q.body.data.version, reason: 'Out of service area' }).expect(200);
    const again = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/qualify`)).send({ version: q.body.data.version + 1 }).expect(409);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');

    const after = await ops.auth(t.http.get(`/v1/ops/cases/${caseId}`)).expect(200);
    expect(after.body.data.history.map((h: { to_status: string }) => h.to_status)).toEqual(['new', 'qualifying', 'rejected']);
    expect(after.body.data.allowed_events).toEqual([]);
    const tasks = await migratorQuery<{ status: string }>(`select status from ops.ops_tasks where entity_id = $1`, [caseId]);
    expect(tasks.every((x) => x.status === 'done')).toBe(true);

    // The car can now be submitted again: a new case on the same vehicle row.
    const reg = (await migratorQuery<{ r: string }>(
      `select v.registration_normalized as r from acquisition.acquisition_cases c join vehicle.vehicles v on v.id = c.vehicle_id where c.id = $1`,
      [caseId],
    ))[0]!.r;
    const resubmit = await seller.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send(sell(reg)).expect(201);
    expect(resubmit.body.data.outcome).toBe('created');
    expect(resubmit.body.data.case_id).not.toBe(caseId);
  });

  it('city-scoped ops only see their own city', async () => {
    const [blr] = await migratorQuery<{ id: string }>(`select id from vehicle.cities where slug = 'bengaluru'`);
    const [hyd] = await migratorQuery<{ id: string }>(`select id from vehicle.cities where slug = 'hyderabad'`);
    const seller = await login(t, randomPhone());
    const c = await seller.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send(sell(randomRegistration())).expect(201);
    const hydOps = await loginStaff(t, 'ops', { type: 'city', id: hyd!.id });
    const blrOps = await loginStaff(t, 'ops', { type: 'city', id: blr!.id });
    const hydList = await hydOps.auth(t.http.get('/v1/ops/cases?limit=100')).expect(200);
    expect(hydList.body.data.some((x: { id: string }) => x.id === c.body.data.case_id)).toBe(false);
    await hydOps.auth(t.http.get(`/v1/ops/cases/${c.body.data.case_id}`)).expect(404);
    await blrOps.auth(t.http.get(`/v1/ops/cases/${c.body.data.case_id}`)).expect(200);
  });

  it('paginates with a cursor', async () => {
    const ops = await loginStaff(t, 'ops');
    const p1 = await ops.auth(t.http.get('/v1/ops/cases?limit=2')).expect(200);
    expect(p1.body.data).toHaveLength(2);
    expect(p1.body.page.has_more).toBe(true);
    const p2 = await ops.auth(t.http.get(`/v1/ops/cases?limit=2&cursor=${p1.body.page.next_cursor}`)).expect(200);
    const ids1 = p1.body.data.map((x: { id: string }) => x.id);
    for (const x of p2.body.data) expect(ids1).not.toContain(x.id);
    await ops.auth(t.http.get('/v1/ops/cases?cursor=not-a-cursor')).expect(422);
  });

  // Works through the shared queue left by every earlier test file, so it slows as the suite grows: longer limit.
  it('outbox dispatch notifies the seller exactly once, even if dispatched twice', async () => {
    const seller = await login(t, randomPhone());
    const c = await seller.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send(sell(randomRegistration())).expect(201);
    const outbox = t.app.get(OutboxService);
    const notify = t.app.get(NotifyService);
    while ((await outbox.dispatchBatch(t.db)) > 0) {
      /* drain */
    }
    // Simulate re-delivery of the same event.
    await migratorQuery(`update platform.outbox_events set dispatched_at = null where aggregate_id = $1`, [c.body.data.case_id]);
    await outbox.dispatchBatch(t.db);
    // Drain the whole queue (as the worker does): other test files leave queued notifications behind.
    while ((await notify.deliverQueued(100)) > 0) {
      /* drain */
    }
    const notes = await migratorQuery<{ status: string; template_code: string }>(
      `select status, template_code from notify.notifications where dedupe_key = $1`,
      [`case.created:${c.body.data.case_id}:seller`],
    );
    expect(notes).toEqual([{ status: 'sent', template_code: 'sell_request_received' }]);
  }, 120_000);
});
