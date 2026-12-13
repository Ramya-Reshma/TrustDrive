import type { INestApplication } from '@nestjs/common';
import { Agent } from 'node:http';
import * as OTPAuth from 'otpauth';
import pg from 'pg';
import request from 'supertest';
import { createHash, randomBytes } from 'node:crypto';
import { APPS, appsForPath, sessionCookieName, type AppId } from '@trust-drive/domain';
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
  /** Cookie of the TrustDrive session (web logins). */
  cookie?: string;
  /** Bearer token of the main session (mobile logins). */
  token?: string;
  /** Per-application sessions of this person: `auth` picks the one the request's route belongs to. */
  tokens: Record<AppId, string>;
  /** Sets the credentials of the right application's session for the request's path. */
  auth: (r: request.Test) => request.Test;
  /** Same, but always with the given application's session (to test the boundary itself). */
  as: (app: AppId) => (r: request.Test) => request.Test;
}

/** The application a test request should use: the first the route allows, in the client's order of preference. */
const ORDER: Record<'web' | 'mobile', AppId[]> = { web: ['trustdrive', 'partners', 'admin', 'inspector'], mobile: ['inspector', 'trustdrive', 'partners', 'admin'] };
function appForUrl(url: string, client: 'web' | 'mobile'): AppId {
  const allowed = appsForPath(new URL(url, 'http://x').pathname);
  return ORDER[client].find((a) => !allowed || allowed.includes(a))!;
}

/** Simulates the 30 s resend cooldown passing (tests that log the same phone in twice). */
export async function passOtpCooldown(phone: string): Promise<void> {
  await migratorQuery(`update identity.otp_challenges set created_at = created_at - interval '1 minute' where phone_e164 = $1`, [`+91${phone}`]);
}

/**
 * Full OTP login using the dev echo, for TrustDrive (anyone may sign in there). Each test person usually acts in
 * several applications (a dealer in Partners and in their inbox, staff in Admin and the inspector app), so the same
 * person's sessions for the other applications are added directly in the database, as the sign-in of those apps
 * would. `auth` then uses the session of the application the request's route belongs to.
 */
export async function login(t: TestApp, phone: string, client: 'web' | 'mobile' = 'web'): Promise<Session> {
  await passOtpCooldown(phone);
  const req = await t.http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const { challenge_id, dev_code } = req.body.data;
  const verify = await t.http.post('/v1/auth/otp/verify').send({ challenge_id, code: dev_code, client, app: 'trustdrive' }).expect(200);
  const userId = verify.body.data.user.id as string;
  let main: string;
  let cookie: string | undefined;
  if (client === 'mobile') main = verify.body.data.token as string;
  else {
    const setCookie = verify.headers['set-cookie'] as unknown as string[];
    cookie = setCookie.find((c) => c.startsWith(`${sessionCookieName('trustdrive')}=`))!.split(';')[0]!;
    main = cookie.slice(cookie.indexOf('=') + 1);
  }
  const tokens = { trustdrive: main } as Record<AppId, string>;
  for (const app of APPS) {
    if (app === 'trustdrive') continue;
    const token = randomBytes(32).toString('base64url');
    await migratorQuery(
      `insert into identity.sessions (user_id, token_hash, client, app, expires_at, idle_timeout_s)
       select user_id, $2, client, $3, expires_at, idle_timeout_s from identity.sessions
       where user_id = $1 and token_hash = $4`,
      [userId, createHash('sha256').update(token).digest('hex'), app, createHash('sha256').update(main).digest('hex')],
    );
    tokens[app] = token;
  }
  const as = (app: AppId) => (r: request.Test) =>
    client === 'mobile' ? r.set('Authorization', `Bearer ${tokens[app]}`) : r.set('Cookie', `${sessionCookieName(app)}=${tokens[app]}`).set('X-TD-App', app);
  return { userId, cookie, token: client === 'mobile' ? main : undefined, tokens, as, auth: (r) => as(appForUrl(r.url, client))(r) };
}

/** After an authenticator check on one session, marks this person's other application sessions as checked too. */
export async function shareMfa(s: Session): Promise<void> {
  await migratorQuery(
    `update identity.sessions set mfa_verified_at = (select max(mfa_verified_at) from identity.sessions where user_id = $1 and revoked_at is null)
     where user_id = $1 and revoked_at is null`,
    [s.userId],
  );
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
    await shareMfa(s);
  }
  // Other tests exercise the protected actions themselves; step-up.test.ts covers the fresh-code check.
  await migratorQuery(`update identity.sessions set step_up_at = now() + interval '1 day' where user_id = $1`, [s.userId]);
  return s;
}
