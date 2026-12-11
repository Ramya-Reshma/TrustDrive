import { afterAll, describe, expect, it } from 'vitest';
import { readConfig } from '../config/env';
import { bootApp, grantRole, login, randomPhone, type TestApp } from './helpers';

/** AUTH_MFA_DISABLED is a development switch: off by default, and never allowed in production. */
describe('AUTH_MFA_DISABLED (development switch)', () => {
  const apps: TestApp[] = [];
  afterAll(async () => {
    process.env.AUTH_MFA_DISABLED = 'false';
    for (const a of apps) await a.close();
  });

  async function adminWithoutAuthenticator(t: TestApp) {
    const phone = randomPhone();
    await grantRole({ phone }, 'admin');
    return login(t, phone); // phone OTP only: no authenticator code entered
  }

  it('off (the default): an admin who has not entered an authenticator code is turned away', async () => {
    process.env.AUTH_MFA_DISABLED = 'false';
    const t = await bootApp();
    apps.push(t);
    const s = await adminWithoutAuthenticator(t);
    const res = await s.auth(t.http.get('/v1/ops/tasks'));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('MFA_REQUIRED');
  });

  it('on: the same admin gets in with the phone OTP alone', async () => {
    process.env.AUTH_MFA_DISABLED = 'true';
    const t = await bootApp();
    apps.push(t);
    const s = await adminWithoutAuthenticator(t);
    await s.auth(t.http.get('/v1/ops/tasks')).expect(200);
    const me = (await s.auth(t.http.get('/v1/me')).expect(200)).body.data;
    expect(me.mfa.required).toBe(false);
  });

  it('production refuses to start with it on', () => {
    const base = { NODE_ENV: 'production', AUTH_MFA_DISABLED: 'true' } as NodeJS.ProcessEnv;
    expect(() => readConfig({ ...process.env, ...base })).toThrow(/AUTH_MFA_DISABLED/);
  });
});
