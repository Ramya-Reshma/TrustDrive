import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, grantRole, login, migratorQuery, randomPhone, shareMfa, totpNow, type Session, type TestApp } from './helpers';

/** Money and access changes need a fresh authenticator code, even in a session that already passed MFA. */
describe('step-up for sensitive actions', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => {
    await t.close();
  });

  async function enrolled(role: string): Promise<{ s: Session; secret: string }> {
    const phone = randomPhone();
    await grantRole({ phone }, role);
    const s = await login(t, phone);
    const e = await s.as('admin')(t.http.post('/v1/auth/mfa/enroll')).expect(200);
    const secret = e.body.data.secret_base32 as string;
    await s.as('admin')(t.http.post('/v1/auth/mfa/verify')).send({ code: totpNow(secret) }).expect(200);
    await shareMfa(s);
    return { s, secret };
  }

  const id = randomUUID();
  const PROTECTED: [role: string, path: string][] = [
    ['finance', `/v1/ops/finance/payouts/${id}/approve`],
    ['finance', `/v1/ops/finance/payouts/${id}/send`],
    ['finance', `/v1/ops/finance/payouts/${id}/bank-account`],
    ['finance', `/v1/ops/finance/payouts/${id}/mark-paid`],
    ['finance', `/v1/ops/finance/bank-accounts/${id}/accept-name`],
    ['finance', `/v1/ops/finance/journal-entries/${id}/reverse`],
    ['finance', `/v1/ops/deposit-refunds/${id}/decide`],
    ['admin', `/v1/ops/staff/${id}/roles`],
    ['qc_lead', `/v1/ops/staff-devices/${id}/approve`],
  ];

  it('every protected action is refused without a fresh code, and reaches the action with one', async () => {
    const people = new Map<string, { s: Session; secret: string }>();
    for (const [role, path] of PROTECTED) {
      if (!people.has(role)) people.set(role, await enrolled(role));
      const { s } = people.get(role)!;
      const res = await s.auth(t.http.post(path)).send({});
      expect([path, res.status, res.body.error?.code]).toEqual([path, 403, 'STEP_UP_REQUIRED']);
    }
    for (const { s, secret } of people.values()) {
      await s.as('admin')(t.http.post('/v1/auth/mfa/step-up')).send({ code: totpNow(secret, 1) }).expect(200);
    }
    for (const [role, path] of PROTECTED) {
      const res = await people.get(role)!.s.auth(t.http.post(path)).send({});
      expect([path, res.body.error?.code]).not.toEqual([path, 'STEP_UP_REQUIRED']);
    }
  });

  it('a wrong or reused code does not count, and the step-up runs out after five minutes', async () => {
    const { s, secret } = await enrolled('finance');
    const path = `/v1/ops/finance/payouts/${id}/approve`;
    await s.as('admin')(t.http.post('/v1/auth/mfa/step-up')).send({ code: '000000' }).expect(422);
    const code = totpNow(secret, 1);
    await s.as('admin')(t.http.post('/v1/auth/mfa/step-up')).send({ code }).expect(200);
    await s.as('admin')(t.http.post('/v1/auth/mfa/step-up')).send({ code }).expect(422);
    expect((await s.auth(t.http.post(path)).send({})).body.error.code).not.toBe('STEP_UP_REQUIRED');
    await migratorQuery(`update identity.sessions set step_up_at = now() - interval '6 minutes' where user_id = $1 and step_up_at is not null`, [s.userId]);
    expect((await s.auth(t.http.post(path)).send({})).body.error.code).toBe('STEP_UP_REQUIRED');
  });

  it('cannot be used before an authenticator is set up', async () => {
    const phone = randomPhone();
    await grantRole({ phone }, 'qc_lead');
    const s = await login(t, phone);
    const res = await s.as('admin')(t.http.post('/v1/auth/mfa/step-up')).send({ code: '123456' }).expect(403);
    expect(res.body.error.code).toBe('MFA_REQUIRED');
  });
});
