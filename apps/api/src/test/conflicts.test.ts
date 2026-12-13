import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeDealer, makeInspector } from './fixtures';
import { bootApp, grantRole, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

describe('conflicts of interest', () => {
  let t: TestApp;
  let ops: Session;
  let admin: Session;
  let finance: Session;
  beforeAll(async () => {
    t = await bootApp();
    ops = await loginStaff(t, 'ops');
    admin = await loginStaff(t, 'admin');
    finance = await loginStaff(t, 'finance');
  });
  afterAll(async () => {
    await t.close();
  });

  /** An approved dealer's owner, set up through the real application flow. */
  async function dealerMember(): Promise<{ orgId: string; session: Session; phone: string }> {
    const d = await activeDealer(t, ops, finance, 'Conflict');
    const [u] = await migratorQuery<{ phone_e164: string }>(`select phone_e164 from identity.users where id = $1`, [d.session.userId]);
    return { orgId: d.orgId, session: d.session, phone: u!.phone_e164.slice(3) };
  }

  it('a dealer cannot be given a staff role or a staff profile', async () => {
    const d = await dealerMember();
    const role = await admin.auth(t.http.post(`/v1/ops/staff/${d.session.userId}/roles`)).send({ role: 'ops' }).expect(422);
    expect(role.body.error.message).toContain('dealer');
    const profile = await admin.auth(t.http.post('/v1/ops/staff')).send({ phone: d.phone, name: 'Dee', employee_code: `E-${d.phone}` }).expect(422);
    expect(profile.body.error.message).toContain('dealer');
  });

  it('a person with a staff role cannot be added to a dealer organisation', async () => {
    const d = await dealerMember();
    const phone = randomPhone();
    await grantRole({ phone }, 'qc_reviewer'); // a role only, no staff profile
    const res = await d.session.auth(t.http.post(`/v1/me/dealer/members`)).send({ phone, member_role: 'buyer' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toContain('Staff');
  });

  it('an inspector is never given their own car to inspect: not by hand, not at booking, not automatically', async () => {
    const own = await makeInspector(t);
    const created = await own.session
      .as('trustdrive')(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', randomUUID())
      .send({ registration: randomRegistration(), km_driven: 30000, city_slug: 'bengaluru' })
      .expect(201);
    const caseId = created.body.data.case_id as string;
    const q = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/qualify`)).send({ version: 1 }).expect(200);
    const visit = { case_version: q.body.data.version, scheduled_start: new Date(Date.now() + 40 * 86_400_000).toISOString(), address: '12 MG Road, Bengaluru' };

    const atBooking = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/evaluation-jobs`)).send({ ...visit, assignee_id: own.session.userId }).expect(422);
    expect(atBooking.body.error.message).toContain('seller');

    const job = (await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/evaluation-jobs`)).send(visit).expect(201)).body.data;
    await ops.auth(t.http.post(`/v1/ops/inspection-jobs/${job.id}/assign`)).send({ version: job.version, inspector_id: own.session.userId }).expect(422);

    const auto = (await ops.auth(t.http.post(`/v1/ops/inspection-jobs/${job.id}/auto-assign`)).expect(200)).body.data;
    expect(auto.assigned_to?.id).not.toBe(own.session.userId);
    const verdict = auto.candidates.find((c: { id: string }) => c.id === own.session.userId);
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons).toContain('Is the seller of this car');
  });
});
