import { appsForPath, sessionCookieName } from '@trust-drive/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, grantRole, login, passOtpCooldown, randomPhone, type TestApp } from './helpers';

/** Every route the API serves, as `GET /v1/ops/cases/:id`-style paths, read from the Express router. */
function routes(t: TestApp): string[] {
  const stack = (t.app.getHttpAdapter().getInstance() as { _router?: { stack: unknown[] }; router?: { stack: unknown[] } });
  const layers = (stack.router ?? stack._router)!.stack as { route?: { path: string } }[];
  return layers.filter((l) => l.route).map((l) => l.route!.path);
}

describe('application boundary (sessions belong to one app)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => t.close());

  it('every API route has an application rule', () => {
    const all = routes(t);
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter((p) => !appsForPath(p))).toEqual([]);
  });

  it('dealers sign up from the Partners application only', () => {
    expect(appsForPath('/v1/dealers/signup')).toEqual(['partners']);
  });

  it('a session works only on its own application routes', async () => {
    const dealer = await login(t, randomPhone());
    await dealer.as('trustdrive')(t.http.get('/v1/me/wishlist')).expect(200);
    const wrong = await dealer.as('partners')(t.http.get('/v1/me/wishlist')).expect(403);
    expect(wrong.body.error.code).toBe('WRONG_APP');
    expect((await dealer.as('trustdrive')(t.http.get('/v1/me/dealer')).expect(403)).body.error.code).toBe('WRONG_APP');
    await dealer.as('partners')(t.http.get('/v1/me/dealer')).expect(200);
    // Shared routes work from any app.
    for (const app of ['trustdrive', 'partners', 'admin', 'inspector'] as const) await dealer.as(app)(t.http.get('/v1/me')).expect(200);
    expect((await dealer.as('trustdrive')(t.http.get('/v1/me')).expect(200)).body.data.app).toBe('trustdrive');
  });

  it('without X-TD-App, a single-app route reads its own cookie (EventSource), others read TrustDrive', async () => {
    const s = await login(t, randomPhone());
    await t.http.get('/v1/me/dealer').set('Cookie', `${sessionCookieName('partners')}=${s.tokens.partners}`).expect(200);
    await t.http.get('/v1/me/wishlist').set('Cookie', `${sessionCookieName('partners')}=${s.tokens.partners}`).expect(401);
    await t.http.get('/v1/me').set('Cookie', `${sessionCookieName('trustdrive')}=${s.tokens.trustdrive}`).expect(200);
  });

  async function signIn(phone: string, app: string) {
    await passOtpCooldown(phone);
    const { challenge_id, dev_code } = (await t.http.post('/v1/auth/otp/request').send({ phone }).expect(200)).body.data;
    return t.http.post('/v1/auth/otp/verify').send({ challenge_id, code: dev_code, app });
  }

  it('Admin and Inspector admit only their own staff; Partners and TrustDrive admit anyone', async () => {
    const customer = randomPhone();
    expect((await signIn(customer, 'admin')).status).toBe(403);
    expect((await signIn(customer, 'admin')).body.error.code).toBe('APP_NOT_ALLOWED');
    expect((await signIn(customer, 'inspector')).status).toBe(403);
    const partners = await signIn(customer, 'partners');
    expect(partners.status).toBe(200);
    expect((partners.headers['set-cookie'] as unknown as string[]).some((c) => c.startsWith('td_s_partners='))).toBe(true);
    expect((await signIn(customer, 'trustdrive')).status).toBe(200);

    const inspector = randomPhone();
    await grantRole({ phone: inspector }, 'inspector');
    expect((await signIn(inspector, 'inspector')).status).toBe(200);
    expect((await signIn(inspector, 'admin')).status).toBe(200); // the web inspector page, until Phase 3
    const ops = randomPhone();
    await grantRole({ phone: ops }, 'ops');
    expect((await signIn(ops, 'admin')).status).toBe(200);
    expect((await signIn(ops, 'inspector')).status).toBe(403);
  });

  it('logging out clears only that application cookie', async () => {
    const s = await login(t, randomPhone());
    const res = await s.as('partners')(t.http.post('/v1/auth/logout')).expect(200);
    expect((res.headers['set-cookie'] as unknown as string[]).join(';')).toContain('td_s_partners=;');
    await s.as('partners')(t.http.get('/v1/me')).expect(401);
    await s.as('trustdrive')(t.http.get('/v1/me')).expect(200);
  });
});
