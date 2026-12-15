import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readConfig } from '../config/env';
import { ChannelRouter, createMessageChannel, DeadPushToken, FcmChannel, MESSAGE_CHANNEL, Msg91SmsChannel, Msg91WhatsAppChannel, parseFcmAccount, Undeliverable, type MessageChannel, type OutgoingMessage } from '../notify/channels';
import { NotifyService } from '../notify/notify.module';
import { activeDealer, certifiedStockCar, drainOutbox, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);
const phoneToken = () => `test-token-${randomUUID()}`;

describe('alerts on the phone', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let x: ActiveDealer;
  let y: ActiveDealer;

  beforeAll(async () => {
    t = await bootApp();
    const [o, q, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
    [ops, qc] = [o, q];
    x = await activeDealer(t, ops, finance, 'Xavier Push');
    y = await activeDealer(t, ops, finance, 'Yamuna Push');
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 200 where organisation_id = any($1::uuid[])`, [[x.orgId, y.orgId]]);
    // Messages left by other tests are not this test's business.
    await migratorQuery(`update notify.notifications set status = 'failed' where status = 'queued'`);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await t.close();
  });

  const register = (s: Session, token: string) => s.auth(t.http.put('/v1/me/devices')).send({ push_token: token, platform: 'android' });
  const bid = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.post(`/v1/dealer/auctions/${id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount }).expect(201);

  async function liveAuction() {
    const car = await certifiedStockCar(t, ops, qc);
    const a = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, start_price_paise: L(3), start_at: new Date().toISOString(), format: 'live', duration_minutes: 30 }).expect(201);
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/schedule`)).send({ version: a.body.data.version }).expect(200);
    const [v] = await migratorQuery<{ reg: string }>(`select registration_normalized as reg from vehicle.vehicles where id = $1`, [car.vehicleId]);
    return { id: a.body.data.id as string, reg: v!.reg };
  }
  /** Does what the worker does, and gives back the alerts that went out. */
  async function deliver(fail?: Error): Promise<OutgoingMessage[]> {
    const sent: OutgoingMessage[] = [];
    vi.spyOn(t.app.get<MessageChannel>(MESSAGE_CHANNEL), 'send').mockImplementation(async (n) => {
      if (n.channel === 'push') {
        sent.push(n);
        if (fail) throw fail;
      }
      return { providerMessageId: randomUUID() };
    });
    await drainOutbox(t);
    while ((await t.app.get(NotifyService).deliverQueued(100)) > 0) {
      /* drain */
    }
    return sent;
  }

  it('tells the outbid dealer once, in their language, without private details, and nobody else', async () => {
    const [tx, ty] = [phoneToken(), phoneToken()];
    await register(x.session, tx).expect(200);
    await register(y.session, ty).expect(200);
    await x.session.auth(t.http.patch('/v1/me')).send({ locale: 'ta' }).expect(200);
    const a = await liveAuction();
    await bid(x, a.id, L(3.4));
    await deliver();
    await bid(y, a.id, L(3.5));

    const sent = await deliver();
    expect(sent.map((s) => s.to)).toEqual([tx]);
    expect(sent[0]!.payload).toMatchObject({ link: `/dealer/auctions/${a.id}`, life_seconds: 900 });
    expect(String(sent[0]!.payload.title)).toMatch(/[஀-௿]/);
    const words = JSON.stringify([sent[0]!.payload.title, sent[0]!.payload.body]);
    expect(words).not.toContain(a.reg);
    expect(words).not.toMatch(/₹/);
    expect(await deliver()).toEqual([]);
  });

  it('a phone belongs to the person signed in on it; signing out stops its alerts', async () => {
    const shared = phoneToken();
    await register(x.session, shared).expect(200);
    await register(y.session, shared).expect(200);
    expect(await migratorQuery(`select user_id from identity.user_devices where push_token = $1`, [shared])).toEqual([{ user_id: y.session.userId }]);

    await y.session.as('partners')(t.http.post('/v1/auth/logout')).expect(200);
    expect(await migratorQuery(`select 1 from identity.user_devices where push_token = $1`, [shared])).toEqual([]);
  });

  it('an alert already waiting is not sent once the person has signed out, or staff ended the session', async () => {
    const token = phoneToken();
    await register(x.session, token).expect(200);
    const [d] = await migratorQuery<{ id: string; session_id: string }>(`select id, session_id from identity.user_devices where push_token = $1`, [token]);
    await t.app.get(NotifyService).enqueue(t.db, { dedupeKey: `test:${token}`, templateCode: 'auction.outbid', channel: 'push', recipientUserId: x.session.userId, to: d!.id, payload: { title: 'a', body: 'b', link: null } });
    await migratorQuery(`update identity.sessions set revoked_at = now() where id = $1`, [d!.session_id]);
    const sent = await deliver();
    await migratorQuery(`update identity.sessions set revoked_at = null where id = $1`, [d!.session_id]);
    expect(sent).toEqual([]);
    expect(await migratorQuery(`select status, attempts from notify.notifications where dedupe_key = $1`, [`test:${token}`])).toEqual([{ status: 'failed', attempts: 1 }]);
  });

  it('forgets a phone the app was removed from, and does not try again', async () => {
    const token = phoneToken();
    await register(x.session, token).expect(200);
    const [d] = await migratorQuery<{ id: string }>(`select id from identity.user_devices where push_token = $1`, [token]);
    await t.app.get(NotifyService).enqueue(t.db, { dedupeKey: `test:${token}`, templateCode: 'auction.outbid', channel: 'push', recipientUserId: x.session.userId, to: d!.id, payload: { title: 'a', body: 'b', link: null } });
    expect(await deliver(new DeadPushToken('gone'))).toHaveLength(1);
    expect(await migratorQuery(`select 1 from identity.user_devices where push_token = $1`, [token])).toEqual([]);
  });

  it('only the Partners app registers a phone', async () => {
    await x.session.as('trustdrive')(t.http.put('/v1/me/devices')).send({ push_token: phoneToken(), platform: 'android' }).expect(403);
    await register(x.session, 'short').expect(422);
  });
});

describe('message providers', () => {
  const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
  const answer = (...replies: { status: number; body: unknown }[]) =>
    (async (url: string | URL, init: RequestInit) => {
      calls.push({ url: String(url), body: String(init.body), headers: init.headers as Record<string, string> });
      const r = replies.length > 1 ? replies.shift()! : replies[0]!;
      return new Response(JSON.stringify(r.body), { status: r.status });
    }) as unknown as typeof fetch;
  const message = { to: '+919876543210', templateCode: 'auction.awarded', payload: { title: 'You won', body: 'Open it', link: '/x', life_seconds: 60 } };
  const account = { project_id: 'demo', client_email: 'a@demo.test', private_key: generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey };
  const signedIn = { status: 200, body: { access_token: 'tok', expires_in: 3600 } };
  afterEach(() => void (calls.length = 0));

  it('Firebase: signs in once, sends the words and the link, and recognises a removed app', async () => {
    const fcm = new FcmChannel(account, answer(signedIn, { status: 200, body: { name: 'projects/demo/messages/1' } }, { status: 200, body: { name: 'm2' } }, { status: 404, body: { error: { details: [{ errorCode: 'UNREGISTERED' }] } } }));
    const push = { ...message, channel: 'push', to: 'phone-token' };
    expect(await fcm.send(push)).toEqual({ providerMessageId: 'projects/demo/messages/1' });
    await fcm.send(push);
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
    const body = JSON.parse(calls[1]!.body);
    expect(body.message).toMatchObject({ token: 'phone-token', notification: { title: 'You won' }, data: { link: '/x' }, android: { ttl: '60s' } });
    await expect(fcm.send(push)).rejects.toBeInstanceOf(DeadPushToken);
  });

  it('MSG91 SMS: uses the approved template, and gives up at once without one', async () => {
    const sms = new Msg91SmsChannel('key', { 'auction.awarded': 'tpl-1' }, answer({ status: 200, body: { type: 'success', message: 'req-1' } }));
    expect(await sms.send({ ...message, channel: 'sms' })).toEqual({ providerMessageId: 'req-1' });
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ template_id: 'tpl-1', recipients: [{ mobiles: '919876543210', VAR1: 'You won', VAR2: 'Open it' }] });
    await expect(sms.send({ ...message, channel: 'sms', templateCode: 'other' })).rejects.toBeInstanceOf(Undeliverable);
    // MSG91 reports some errors with status 200.
    await expect(new Msg91SmsChannel('key', { default: 'x' }, answer({ status: 200, body: { type: 'error', message: 'bad' } })).send({ ...message, channel: 'sms' })).rejects.toThrow('bad');
  });

  it('MSG91 WhatsApp: fills the two parts of the template', async () => {
    const wa = new Msg91WhatsAppChannel({ authKey: 'k', number: '91800', template: 'alert', namespace: 'ns' }, answer({ status: 200, body: { request_id: 'w1' } }));
    expect(await wa.send({ ...message, channel: 'whatsapp' })).toEqual({ providerMessageId: 'w1' });
    expect(JSON.parse(calls[0]!.body).payload.template.to_and_components[0]).toMatchObject({ to: ['919876543210'], components: { body_1: { value: 'You won' }, body_2: { value: 'Open it' } } });
  });

  it('settings: a kind that is not set up is off in production; wrong settings stop the start', () => {
    const dev = readConfig({ ...process.env });
    expect((createMessageChannel(dev) as ChannelRouter).ready('push')).toBe(true);
    expect((createMessageChannel({ ...dev, isProduction: true }) as ChannelRouter).ready('push')).toBe(false);
    expect(() => readConfig({ ...process.env, PUSH_DRIVER: 'fcm', FCM_SERVICE_ACCOUNT: '' })).toThrow(/FCM_SERVICE_ACCOUNT/);
    expect(() => readConfig({ ...process.env, WHATSAPP_DRIVER: 'msg91' })).toThrow(/MSG91/);
    expect(() => readConfig({ ...process.env, MSG91_SMS_TEMPLATES: 'nope' })).toThrow(/MSG91_SMS_TEMPLATES/);
    expect(parseFcmAccount(Buffer.from(JSON.stringify(account)).toString('base64'))).toEqual(account);
    expect(() => parseFcmAccount('rubbish')).toThrow(/FCM_SERVICE_ACCOUNT/);
  });
});
