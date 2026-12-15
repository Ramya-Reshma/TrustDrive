import { Logger } from '@nestjs/common';
import { maskPhone } from '@trust-drive/domain';
import { createSign } from 'node:crypto';
import type { AppConfig } from '../config/env';

export interface OutgoingMessage {
  channel: string;
  to: string;
  templateCode: string;
  payload: Record<string, unknown>;
}
export interface MessageChannel {
  send(n: OutgoingMessage): Promise<{ providerMessageId: string }>;
  /** False when this kind of message is not set up: nothing is queued for it. */
  ready?(channel: string): boolean;
}
export const MESSAGE_CHANNEL = Symbol('MESSAGE_CHANNEL');

/** This message can never arrive (no approved template, the app was removed): trying again does not help. */
export class Undeliverable extends Error {}
/** The push service says the app is no longer on that phone. */
export class DeadPushToken extends Undeliverable {}

const TIMEOUT_MS = 10_000;
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** Development channel: logs messages instead of sending them. */
export class ConsoleChannel implements MessageChannel {
  private readonly logger = new Logger('Notify(console)');
  async send(n: OutgoingMessage) {
    this.logger.log(`[${n.channel}] ${n.templateCode} → ${n.channel === 'push' ? `${n.to.slice(0, 8)}…` : maskPhone(n.to)} ${JSON.stringify(n.payload)}`);
    return { providerMessageId: `console-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
  }
}

/** Each kind of message has its own provider; one that is not set up is left out. */
export class ChannelRouter implements MessageChannel {
  constructor(private readonly by: Partial<Record<string, MessageChannel>>) {}
  ready(channel: string): boolean {
    return !!this.by[channel];
  }
  send(n: OutgoingMessage) {
    const c = this.by[n.channel];
    if (!c) throw new Undeliverable(`${n.channel} is not set up`);
    return c.send(n);
  }
}

/**
 * SMS through MSG91's Flow API. India's DLT rules need every text approved beforehand, so each kind of message names its
 * MSG91 template (`default` covers the rest). VAR1 is the headline and VAR2 the sentence below it.
 * Check the request shape against MSG91's current documentation before go-live.
 */
export class Msg91SmsChannel implements MessageChannel {
  constructor(
    private readonly authKey: string,
    private readonly templates: Record<string, string>,
    private readonly http: typeof fetch = fetch,
  ) {}
  async send(n: OutgoingMessage) {
    const template = this.templates[n.templateCode] ?? this.templates.default;
    if (!template) throw new Undeliverable(`No approved SMS template for ${n.templateCode}`);
    const res = await this.http('https://control.msg91.com/api/v5/flow', {
      method: 'POST',
      headers: { authkey: this.authKey, 'content-type': 'application/json' },
      body: JSON.stringify({ template_id: template, short_url: '0', recipients: [{ mobiles: n.to.replace('+', ''), VAR1: text(n.payload.title), VAR2: text(n.payload.body) }] }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { type?: string; message?: string } | null;
    // MSG91 can answer 200 with type "error".
    if (!res.ok || body?.type === 'error') throw new Error(`MSG91 SMS: ${res.status} ${body?.message ?? ''}`.trim());
    return { providerMessageId: body?.message ?? '' };
  }
}

/** WhatsApp through MSG91, with one approved template of two parts: the headline and the sentence. */
export class Msg91WhatsAppChannel implements MessageChannel {
  constructor(
    private readonly cfg: { authKey: string; number: string; template: string; namespace: string },
    private readonly http: typeof fetch = fetch,
  ) {}
  async send(n: OutgoingMessage) {
    const value = (v: unknown) => ({ type: 'text', value: text(v) });
    const res = await this.http('https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/', {
      method: 'POST',
      headers: { authkey: this.cfg.authKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        integrated_number: this.cfg.number,
        content_type: 'template',
        payload: {
          messaging_product: 'whatsapp',
          type: 'template',
          template: {
            name: this.cfg.template,
            language: { code: 'en', policy: 'deterministic' },
            namespace: this.cfg.namespace,
            to_and_components: [{ to: [n.to.replace('+', '')], components: { body_1: value(n.payload.title), body_2: value(n.payload.body) } }],
          },
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { hasError?: boolean; request_id?: string; errors?: unknown } | null;
    if (!res.ok || body?.hasError) throw new Error(`MSG91 WhatsApp: ${res.status}`);
    return { providerMessageId: body?.request_id ?? '' };
  }
}

export interface FcmAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

/** Reads the Firebase service account file, given as base64 so that it fits in one line of the settings. */
export function parseFcmAccount(base64: string): FcmAccount {
  let a: Partial<FcmAccount>;
  try {
    a = JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as Partial<FcmAccount>;
  } catch {
    throw new Error('FCM_SERVICE_ACCOUNT must be the base64 of the Firebase service account JSON file');
  }
  if (!a.project_id || !a.client_email || !a.private_key) throw new Error('FCM_SERVICE_ACCOUNT has no project_id, client_email or private_key');
  return { project_id: a.project_id, client_email: a.client_email, private_key: a.private_key };
}

/** Alerts on Android phones through Firebase Cloud Messaging (HTTP v1). */
export class FcmChannel implements MessageChannel {
  private token: { value: string; until: number } | null = null;
  constructor(
    private readonly account: FcmAccount,
    private readonly http: typeof fetch = fetch,
  ) {}

  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value;
    const now = Math.floor(Date.now() / 1000);
    const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: this.account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
    const assertion = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(this.account.private_key, 'base64url')}`;
    const res = await this.http('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Firebase sign-in: ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 };
    return body.access_token;
  }

  async send(n: OutgoingMessage) {
    const link = text(n.payload.link);
    const res = await this.http(`https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token: n.to,
          notification: { title: text(n.payload.title), body: text(n.payload.body) },
          // `body` is where expo-notifications looks for the data of an alert that was tapped.
          data: { link, body: JSON.stringify({ link }) },
          android: { priority: 'HIGH', ttl: `${Number(n.payload.life_seconds) || 86_400}s`, notification: { channel_id: 'alerts', sound: 'default' } },
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return { providerMessageId: ((await res.json()) as { name: string }).name };
    const error = ((await res.json().catch(() => null)) as { error?: { message?: string; details?: { errorCode?: string }[] } } | null)?.error;
    const code = error?.details?.find((d) => d.errorCode)?.errorCode;
    if (code === 'UNREGISTERED' || res.status === 404) throw new DeadPushToken('The app is no longer on this phone');
    if (res.status === 401) this.token = null;
    throw new Error(`Firebase: ${res.status} ${code ?? error?.message ?? ''}`.trim());
  }
}

/** The providers chosen in the settings. In production a kind that is not set up is off, not just written to the log. */
export function createMessageChannel(cfg: AppConfig): MessageChannel {
  const fallback = cfg.isProduction ? undefined : new ConsoleChannel();
  return new ChannelRouter({
    sms: cfg.SMS_DRIVER === 'msg91' ? new Msg91SmsChannel(cfg.MSG91_AUTH_KEY!, cfg.smsTemplates) : fallback,
    whatsapp: cfg.WHATSAPP_DRIVER === 'msg91' ? new Msg91WhatsAppChannel({ authKey: cfg.MSG91_AUTH_KEY!, number: cfg.MSG91_WHATSAPP_NUMBER!, template: cfg.MSG91_WHATSAPP_TEMPLATE!, namespace: cfg.MSG91_WHATSAPP_NAMESPACE! }) : fallback,
    push: cfg.PUSH_DRIVER === 'fcm' ? new FcmChannel(parseFcmAccount(cfg.FCM_SERVICE_ACCOUNT!)) : fallback,
    email: fallback,
  });
}
