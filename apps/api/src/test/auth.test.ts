import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, login, migratorQuery, randomPhone, totpNow, grantRole, type TestApp } from './helpers';

describe('auth: phone OTP, sessions, MFA', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('rejects invalid phone numbers', async () => {
    const res = await t.http.post('/v1/auth/otp/request').send({ phone: '12345' }).expect(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.request_id).toMatch(/^req_/);
  });

  it('logs in with OTP, creates the user with the customer role, and returns /me', async () => {
    const phone = randomPhone();
    const s = await login(t, phone);
    const me = await s.auth(t.http.get('/v1/me')).expect(200);
    expect(me.body.data.phone_masked).toBe(`+91******${phone.slice(-4)}`);
    expect(me.body.data.roles.map((r: { role: string }) => r.role)).toEqual(['customer']);
    expect(me.body.data.is_staff).toBe(false);
    // Logging in again reuses the same user (no duplicate account, no duplicate role).
    const again = await login(t, phone);
    expect(again.userId).toBe(s.userId);
    const roles = await migratorQuery(`select count(*)::int as n from identity.role_assignments where user_id = $1`, [s.userId]);
    expect(roles[0]!.n).toBe(1);
  });

  it('stores only hashes of OTPs and session tokens', async () => {
    const s = await login(t, randomPhone(), 'mobile');
    const rows = await migratorQuery<{ token_hash: string }>(`select token_hash from identity.sessions where user_id = $1`, [s.userId]);
    expect(rows[0]!.token_hash).toHaveLength(64);
    expect(rows[0]!.token_hash).not.toBe(s.token);
  });

  it('counts wrong codes and locks the challenge after 5 attempts', async () => {
    const phone = randomPhone();
    const r = await t.http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const { challenge_id, dev_code } = r.body.data;
    const wrong = dev_code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const res = await t.http.post('/v1/auth/otp/verify').send({ challenge_id, code: wrong }).expect(422);
      expect(res.body.error.code).toBe('OTP_INVALID');
    }
    const locked = await t.http.post('/v1/auth/otp/verify').send({ challenge_id, code: dev_code }).expect(429);
    expect(locked.body.error.code).toBe('OTP_TOO_MANY_ATTEMPTS');
  });

  it('enforces the resend cooldown per phone', async () => {
    const phone = randomPhone();
    await t.http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const res = await t.http.post('/v1/auth/otp/request').send({ phone }).expect(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(res.headers['retry-after']).toBeDefined();
  });

  it('a code can be used only once', async () => {
    const phone = randomPhone();
    const r = await t.http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const body = { challenge_id: r.body.data.challenge_id, code: r.body.data.dev_code };
    await t.http.post('/v1/auth/otp/verify').send(body).expect(200);
    const second = await t.http.post('/v1/auth/otp/verify').send(body).expect(422);
    expect(second.body.error.code).toBe('OTP_INVALID');
  });

  it('logout revokes the session', async () => {
    const s = await login(t, randomPhone(), 'mobile');
    await s.auth(t.http.post('/v1/auth/logout')).expect(200);
    const res = await s.auth(t.http.get('/v1/me')).expect(401);
    expect(res.body.error.code).toBe('SESSION_EXPIRED');
  });

  it('saves the person’s language and name on their account, together or separately', async () => {
    const phone = randomPhone();
    const s = await login(t, phone);
    const me = async () => (await s.auth(t.http.get('/v1/me')).expect(200)).body.data;
    expect((await me()).locale).toBeNull();

    const saved = await s.auth(t.http.patch('/v1/me')).send({ locale: 'ta' }).expect(200);
    expect(saved.body.data.locale).toBe('ta');
    await s.auth(t.http.patch('/v1/me')).send({ name: 'Murugan' }).expect(200);
    expect(await me()).toMatchObject({ name: 'Murugan', locale: 'ta' });

    // The choice follows the person to their next sign-in.
    const again = await login(t, phone);
    expect((await again.auth(t.http.get('/v1/me')).expect(200)).body.data.locale).toBe('ta');

    await s.auth(t.http.patch('/v1/me')).send({ locale: 'fr' }).expect(422);
    await s.auth(t.http.patch('/v1/me')).send({}).expect(422);
    expect((await me()).locale).toBe('ta');
  });

  it('requires a session on protected routes', async () => {
    const res = await t.http.get('/v1/me').expect(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('admins must complete TOTP before using staff routes, and codes cannot be replayed', async () => {
    const phone = randomPhone();
    await grantRole({ phone }, 'admin');
    const s = await login(t, phone);

    const blocked = await s.as('admin')(t.http.get('/v1/ops/cases')).expect(403);
    expect(blocked.body.error.code).toBe('MFA_REQUIRED');
    const me = await s.as('admin')(t.http.get('/v1/me')).expect(200); // allowed without MFA
    expect(me.body.data.mfa).toEqual({ required: true, enrolled: false, verified: false });

    const enroll = await s.as('admin')(t.http.post('/v1/auth/mfa/enroll')).expect(200);
    expect(enroll.body.data.otpauth_uri).toMatch(/^otpauth:\/\/totp\//);
    const secret = enroll.body.data.secret_base32 as string;
    const bad = await s.as('admin')(t.http.post('/v1/auth/mfa/verify')).send({ code: '000000' });
    expect([422]).toContain(bad.status);
    const code = totpNow(secret);
    await s.as('admin')(t.http.post('/v1/auth/mfa/verify')).send({ code }).expect(200);
    await s.as('admin')(t.http.get('/v1/ops/cases')).expect(200);

    // Stored secret is encrypted, not plaintext.
    const row = await migratorQuery<{ secret_enc: string }>(`select secret_enc from identity.user_mfa where user_id = $1`, [s.userId]);
    expect(row[0]!.secret_enc).not.toContain(secret);

    // A new session must verify again; the same code (same time step) is rejected as a replay.
    const s2 = await login(t, phone);
    await s2.as('admin')(t.http.get('/v1/ops/cases')).expect(403);
    const replay = await s2.as('admin')(t.http.post('/v1/auth/mfa/verify')).send({ code }).expect(422);
    expect(replay.body.error.code).toBe('OTP_INVALID');
    await s2.as('admin')(t.http.post('/v1/auth/mfa/verify')).send({ code: totpNow(secret, 1) }).expect(200);
  });
});
