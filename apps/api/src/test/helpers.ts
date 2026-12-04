import type { INestApplication } from '@nestjs/common';
import { Agent } from 'node:http';
import * as OTPAuth from 'otpauth';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../app.factory';
import { DB, type Db } from '../db/database';

export interface TestApp {
  app: INestApplication;
  http: ReturnType<typeof request>;
  db: Db;
  close: () => Promise<void>;
}

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head']);

export async function bootApp(): Promise<TestApp> {
  // Set TD_TEST_LOGS=1 to see server logs (e.g. stack traces behind a 500) while debugging a test.
  const app = await createApp(process.env.TD_TEST_LOGS ? {} : { logger: false });
  // Listen once and reuse connections. supertest's default (a new listener and socket per request)
  // exhausts Windows' ephemeral ports once the suite makes a few thousand requests (EADDRINUSE).
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };
  const keepAlive = new Agent({ keepAlive: true, maxSockets: 32 });
  const base = request(`http://127.0.0.1:${address.port}`);
  const http = new Proxy(base, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function' || !VERBS.has(String(prop))) return value;
      return (url: string) => (value as (u: string) => request.Test).call(target, url).agent(keepAlive);
    },
  });
  return {
    app,
    http,
    db: app.get<Db>(DB),
    close: async () => {
      keepAlive.destroy();
      await app.close();
    },
  };
}

const usedPhones = new Set<string>();
/** Unique valid Indian mobile per call (10 digits starting with 9). */
export function randomPhone(): string {
  for (;;) {
    const p = `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    if (!usedPhones.has(p)) {
      usedPhones.add(p);
      return p;
    }
  }
}

export function randomRegistration(): string {
  const d = (n: number) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');
  const l = () => String.fromCharCode(65 + Math.floor(Math.random() * 26));
  return `KA${d(2)}${l()}${l()}${d(4)}`;
}

export interface Session {
  userId: string;
  cookie?: string;
  token?: string;
  auth: (r: request.Test) => request.Test;
}

/** Simulates the 30 s resend cooldown passing (tests that log the same phone in twice). */
export async function passOtpCooldown(phone: string): Promise<void> {
  await migratorQuery(`update identity.otp_challenges set created_at = created_at - interval '1 minute' where phone_e164 = $1`, [`+91${phone}`]);
}

/** Full OTP login using the dev echo. */
export async function login(t: TestApp, phone: string, client: 'web' | 'mobile' = 'web'): Promise<Session> {
  await passOtpCooldown(phone);
  const req = await t.http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const { challenge_id, dev_code } = req.body.data;
  const verify = await t.http.post('/v1/auth/otp/verify').send({ challenge_id, code: dev_code, client }).expect(200);
  const userId = verify.body.data.user.id as string;
  if (client === 'mobile') {
    const token = verify.body.data.token as string;
    return { userId, token, auth: (r) => r.set('Authorization', `Bearer ${token}`) };
  }
  const setCookie = verify.headers['set-cookie'] as unknown as string[];
  const cookie = setCookie.find((c) => c.startsWith('td_session='))!.split(';')[0]!;
  return { userId, cookie, auth: (r) => r.set('Cookie', cookie) };
}

/** Grants a role directly in the database (test setup only; the API path is tested separately). */
export async function grantRole(userIdOrPhone: { userId?: string; phone?: string }, role: string, scope?: { type: string; id: string }) {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL_MIGRATOR });
  await client.connect();
  try {
    let userId = userIdOrPhone.userId;
    if (!userId) {
      const phone = `+91${userIdOrPhone.phone}`;
      const u = await client.query<{ id: string }>(
        `insert into identity.users (phone_e164) values ($1) on conflict (phone_e164) do update set phone_e164 = excluded.phone_e164 returning id`,
        [phone],
      );
      userId = u.rows[0]!.id;
      await client.query(`insert into identity.parties (type, user_id) values ('person', $1) on conflict (user_id) do nothing`, [userId]);
    }
    await client.query(
      `insert into identity.role_assignments (user_id, role_id, scope_type, scope_id)
       select $1, id, $3, $4 from identity.roles where code = $2`,
      [userId, role, scope?.type ?? 'global', scope?.id ?? null],
    );
    return userId;
  } finally {
    await client.end();
  }
}

export async function migratorQuery<T extends pg.QueryResultRow = Record<string, unknown>>(text: string, params: unknown[] = []) {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL_MIGRATOR });
  await client.connect();
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.end();
  }
}

export function totpNow(secretBase32: string, offsetSteps = 0): string {
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secretBase32), digits: 6, period: 30, algorithm: 'SHA1' });
  return totp.generate({ timestamp: Date.now() + offsetSteps * 30_000 });
}

/** Staff login that also completes MFA enrolment when the role requires it. */
export async function loginStaff(t: TestApp, role: string, scope?: { type: string; id: string }): Promise<Session> {
  const phone = randomPhone();
  await grantRole({ phone }, role, scope);
  const s = await login(t, phone);
  const me = await s.auth(t.http.get('/v1/me')).expect(200);
  if (me.body.data.mfa.required) {
    const enroll = await s.auth(t.http.post('/v1/auth/mfa/enroll')).expect(200);
    await s.auth(t.http.post('/v1/auth/mfa/verify')).send({ code: totpNow(enroll.body.data.secret_base32) }).expect(200);
  }
  return s;
}
