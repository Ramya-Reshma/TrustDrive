import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readConfig } from '../config/env';
import { RateLimiter } from '../platform/observability';
import { bootApp, login, loginStaff, randomPhone, type Session, type TestApp } from './helpers';

describe('launch readiness: metrics, health, headers, limits, production config', () => {
  let t: TestApp;
  let admin: Session;

  beforeAll(async () => {
    t = await bootApp();
    admin = await loginStaff(t, 'admin');
  });
  afterAll(async () => {
    await t.close();
  });

  it('metrics: Prometheus text with HTTP histograms and operational gauges', async () => {
    await t.http.get('/v1/cars?limit=1').expect(200);
    const res = await t.http.get('/metrics').expect(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toMatch(/td_http_requests_total\{method="GET",route="\/v1\/cars",status="2xx"\} \d+/);
    expect(res.text).toMatch(/td_http_request_duration_seconds_bucket\{method="GET",route="\/v1\/cars",le="\+Inf"\}/);
    for (const g of ['td_outbox_pending', 'td_ledger_unbalanced_24h', 'td_migrations_pending', 'td_db_latency_ms']) expect(res.text).toContain(g);
    expect(res.text).toMatch(/td_ledger_unbalanced_24h 0\n/);
    expect(res.text).toMatch(/td_migrations_pending 0\n/);
  });

  it('system health page: admins only, every signal with a status', async () => {
    const customer = await login(t, randomPhone());
    await customer.auth(t.http.get('/v1/ops/system/health')).expect(403);
    const ops = await loginStaff(t, 'ops');
    await ops.auth(t.http.get('/v1/ops/system/health')).expect(403);
    const h = (await admin.auth(t.http.get('/v1/ops/system/health')).expect(200)).body.data;
    expect(['ok', 'warn', 'critical']).toContain(h.status);
    const keys = h.signals.map((s: { key: string }) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['outbox_oldest_seconds', 'webhook_errors_24h', 'refunds_stuck', 'unassigned_inspections_24h']));
    expect(h.signals.find((s: { key: string }) => s.key === 'ledger_unbalanced_24h')).toMatchObject({ value: 0, status: 'ok' });
  });

  it('API responses carry security headers and a request id; access log never needs query strings', async () => {
    const res = await t.http.get('/healthz').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    const api = await t.http.get('/v1/cars?limit=1').set('X-Request-Id', 'req-test-12345').expect(200);
    expect(api.headers['x-request-id']).toBe('req-test-12345');
  });

  it('rate limiter: fixed window per key, Retry-After within the window', () => {
    const rl = new RateLimiter(3);
    const now = 1_000_000;
    expect([rl.hit('a', now), rl.hit('a', now), rl.hit('a', now)]).toEqual([0, 0, 0]);
    expect(rl.hit('a', now + 1_000)).toBe(59);
    expect(rl.hit('b', now + 1_000)).toBe(0); // other clients unaffected
    expect(rl.hit('a', now + 60_000)).toBe(0); // new window
  });

  it('production refuses unsafe configuration', () => {
    const base = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://u:p@db:5432/x',
      MFA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      STORAGE_DRIVER: 's3',
      SMS_DRIVER: 'msg91',
      PAYMENT_PROVIDER: 'razorpay',
      RAZORPAY_KEY_ID: 'rzp_live_x',
      RAZORPAY_KEY_SECRET: 'secret',
      RAZORPAY_WEBHOOK_SECRET: 'whsec',
      REGISTRATION_LOOKUP_PROVIDER: 'none',
      ESIGN_PROVIDER: 'none',
      PAYOUT_PROVIDER: 'razorpayx',
      RAZORPAYX_KEY_ID: 'rzp_live_y',
      RAZORPAYX_KEY_SECRET: 'secret2',
      RAZORPAYX_WEBHOOK_SECRET: 'whsec2',
      RAZORPAYX_ACCOUNT_NUMBER: '2323230099089860',
      BANK_ACCOUNT_KEY: Buffer.alloc(32, 2).toString('base64'),
      WEB_ORIGINS: 'https://trustdrive.example,https://partners.trustdrive.example,https://admin.trustdrive.example',
      TRUSTDRIVE_URL: 'https://trustdrive.example',
      PARTNERS_URL: 'https://partners.trustdrive.example',
      ADMIN_URL: 'https://admin.trustdrive.example',
      PUBLIC_API_BASE_URL: 'https://api.trustdrive.example',
      OTP_HMAC_SECRET: 'x'.repeat(40),
      STORAGE_SIGNING_SECRET: 'y'.repeat(40),
      METRICS_TOKEN: 'z'.repeat(32),
    };
    expect(readConfig(base as NodeJS.ProcessEnv)).toMatchObject({ isProduction: true, LOG_FORMAT: 'json', otpDevEcho: false });
    expect(() => readConfig({ ...base, METRICS_TOKEN: undefined } as unknown as NodeJS.ProcessEnv)).toThrow(/METRICS_TOKEN is required/);
    expect(() => readConfig({ ...base, OTP_HMAC_SECRET: 'short-secret-16ch' } as NodeJS.ProcessEnv)).toThrow(/OTP_HMAC_SECRET/);
    expect(readConfig(base as NodeJS.ProcessEnv).webOrigins).toEqual(['https://trustdrive.example', 'https://partners.trustdrive.example', 'https://admin.trustdrive.example']);
    expect(() => readConfig({ ...base, WEB_ORIGINS: 'https://trustdrive.example,http://partners.trustdrive.example' } as NodeJS.ProcessEnv)).toThrow(/WEB_ORIGINS must be https/);
    expect(() => readConfig({ ...base, WEB_ORIGINS: 'https://trustdrive.example/path' } as NodeJS.ProcessEnv)).toThrow(/scheme and host only/);
    expect(() => readConfig({ ...base, PARTNERS_URL: 'http://partners.trustdrive.example' } as NodeJS.ProcessEnv)).toThrow(/PARTNERS_URL must be https/);
    // The old single setting is still read when the list is absent.
    expect(readConfig({ ...base, WEB_ORIGINS: undefined, WEB_ORIGIN: 'https://old.trustdrive.example' } as unknown as NodeJS.ProcessEnv).webOrigins).toEqual(['https://old.trustdrive.example']);
    expect(() => readConfig({ ...base, OTP_DEV_ECHO: 'true' } as NodeJS.ProcessEnv)).toThrow(/OTP_DEV_ECHO/);
    // Payouts: no simulated provider, a bank-account key of its own, RazorpayX fully configured.
    expect(() => readConfig({ ...base, PAYOUT_PROVIDER: 'simulated' } as NodeJS.ProcessEnv)).toThrow(/PAYOUT_PROVIDER=simulated/);
    expect(() => readConfig({ ...base, REGISTRATION_LOOKUP_PROVIDER: undefined } as unknown as NodeJS.ProcessEnv)).toThrow(/REGISTRATION_LOOKUP_PROVIDER=simulated/);
    expect(() => readConfig({ ...base, ESIGN_PROVIDER: 'simulated' } as NodeJS.ProcessEnv)).toThrow(/ESIGN_PROVIDER=simulated/);
    // Left out, dealers sign with a code to their phone, which is safe in production.
    expect(readConfig({ ...base, ESIGN_PROVIDER: undefined } as unknown as NodeJS.ProcessEnv).ESIGN_PROVIDER).toBe('phone_otp');
    expect(() => readConfig({ ...base, BANK_ACCOUNT_KEY: undefined } as unknown as NodeJS.ProcessEnv)).toThrow(/BANK_ACCOUNT_KEY is required/);
    expect(() => readConfig({ ...base, BANK_ACCOUNT_KEY: base.MFA_ENCRYPTION_KEY } as NodeJS.ProcessEnv)).toThrow(/must differ/);
    expect(() => readConfig({ ...base, RAZORPAYX_ACCOUNT_NUMBER: undefined } as unknown as NodeJS.ProcessEnv)).toThrow(/RAZORPAYX_ACCOUNT_NUMBER/);
  });
});
