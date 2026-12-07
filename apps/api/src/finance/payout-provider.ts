import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AppConfig } from '../config/env';

/**
 * Payout provider port (RazorpayX Payouts). Money leaves only through `createPayout`, always with an
 * idempotency key, and is recorded as paid only from a signed webhook or a direct status fetch.
 */
export type ProviderPayoutStatus = 'queued' | 'pending' | 'processing' | 'processed' | 'failed' | 'reversed' | 'cancelled' | 'rejected';
export interface ProviderPayout {
  id: string;
  status: ProviderPayoutStatus;
  utr: string | null;
  feesPaise: number | null;
  failureReason: string | null;
}
export interface ValidationResult {
  /** pending: the bank has not answered yet (poll `fetchValidation`). */
  state: 'pending' | 'completed' | 'failed';
  valid: boolean;
  registeredName: string | null;
  reason: string | null;
}

export interface PayoutProvider {
  readonly name: 'razorpayx' | 'simulated';
  /** Registers the payee and account, then starts a ₹1 penny-drop validation. */
  addAccount(a: { holderName: string; ifsc: string; accountNumber: string; reference: string; type: 'customer' | 'vendor' }): Promise<{
    contactId: string;
    fundAccountId: string;
    validationId: string;
    result: ValidationResult;
  }>;
  fetchValidation(validationId: string): Promise<ValidationResult>;
  createPayout(p: { fundAccountId: string; amountPaise: number; mode: 'IMPS' | 'RTGS'; purpose: 'payout' | 'vendor bill'; reference: string; narration: string; idempotencyKey: string }): Promise<ProviderPayout>;
  fetchPayout(id: string): Promise<ProviderPayout>;
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
}
export const PAYOUT_PROVIDER = Symbol('PAYOUT_PROVIDER');

function hmacEquals(secret: string, data: string | Buffer, signature: string): boolean {
  const expected = createHmac('sha256', secret).update(data).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

interface RzpPayout {
  id: string;
  status: ProviderPayoutStatus;
  utr: string | null;
  fees: number | null;
  tax: number | null;
  status_details?: { description?: string | null; reason?: string | null } | null;
  failure_reason?: string | null;
}
const toPayout = (p: RzpPayout): ProviderPayout => ({
  id: p.id,
  status: p.status,
  utr: p.utr ?? null,
  feesPaise: p.fees === null || p.fees === undefined ? null : p.fees,
  failureReason: p.status_details?.description ?? p.failure_reason ?? null,
});
interface RzpValidation {
  id: string;
  status: 'created' | 'completed' | 'failed';
  results?: { account_status?: 'active' | 'invalid' | null; registered_name?: string | null } | null;
  status_details?: { description?: string | null } | null;
}
const toValidation = (v: RzpValidation): ValidationResult => {
  if (v.status === 'created') return { state: 'pending', valid: false, registeredName: null, reason: null };
  if (v.status === 'failed') return { state: 'failed', valid: false, registeredName: null, reason: v.status_details?.description ?? 'Validation failed' };
  const active = v.results?.account_status === 'active';
  return { state: 'completed', valid: active, registeredName: v.results?.registered_name ?? null, reason: active ? null : 'The bank says this account is not valid' };
};

export class RazorpayXProvider implements PayoutProvider {
  readonly name = 'razorpayx' as const;
  private readonly auth: string;
  constructor(
    keyId: string,
    keySecret: string,
    private readonly webhookSecret: string,
    private readonly accountNumber: string,
    private readonly baseUrl = 'https://api.razorpay.com/v1',
  ) {
    this.auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { authorization: this.auth, 'content-type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: { description?: string } };
    if (!res.ok) throw new Error(`RazorpayX ${method} ${path} failed (${res.status}): ${json.error?.description ?? 'unknown error'}`);
    return json;
  }

  async addAccount(a: { holderName: string; ifsc: string; accountNumber: string; reference: string; type: 'customer' | 'vendor' }) {
    const contact = await this.call<{ id: string }>('POST', '/contacts', { name: a.holderName, type: a.type, reference_id: a.reference });
    const fund = await this.call<{ id: string }>('POST', '/fund_accounts', {
      contact_id: contact.id,
      account_type: 'bank_account',
      bank_account: { name: a.holderName, ifsc: a.ifsc, account_number: a.accountNumber },
    });
    const v = await this.call<RzpValidation>('POST', '/fund_accounts/validations', {
      account_number: this.accountNumber,
      fund_account: { id: fund.id },
      amount: 100,
      currency: 'INR',
      notes: { reference: a.reference },
    });
    return { contactId: contact.id, fundAccountId: fund.id, validationId: v.id, result: toValidation(v) };
  }

  async fetchValidation(validationId: string) {
    return toValidation(await this.call<RzpValidation>('GET', `/fund_accounts/validations/${encodeURIComponent(validationId)}`));
  }

  async createPayout(p: { fundAccountId: string; amountPaise: number; mode: 'IMPS' | 'RTGS'; purpose: 'payout' | 'vendor bill'; reference: string; narration: string; idempotencyKey: string }) {
    const r = await this.call<RzpPayout>(
      'POST',
      '/payouts',
      {
        account_number: this.accountNumber,
        fund_account_id: p.fundAccountId,
        amount: p.amountPaise,
        currency: 'INR',
        mode: p.mode,
        purpose: p.purpose,
        queue_if_low_balance: true,
        reference_id: p.reference,
        narration: p.narration,
      },
      { 'X-Payout-Idempotency': p.idempotencyKey },
    );
    return toPayout(r);
  }

  async fetchPayout(id: string) {
    return toPayout(await this.call<RzpPayout>('GET', `/payouts/${encodeURIComponent(id)}`));
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string) {
    return hmacEquals(this.webhookSecret, rawBody, signature);
  }
}

/**
 * Development/test payouts. Account numbers choose the outcome, so every path can be exercised:
 *  …0000 the bank rejects the account · …1111 the bank's name is someone else's · …5555 validation stays pending
 *  …2222 the payout fails · …3333 the payout is processed and later reversed · anything else succeeds.
 * Payouts start `processing`; they complete on the next status fetch (reconciliation) or a signed webhook
 * built with `webhook()`. Refused in production by config validation.
 *
 * The ids carry what the outcome depends on (the account's last four digits, and the holder's name for a
 * validation), so the API and the worker, which are separate processes with separate instances, agree on
 * every payout without sharing memory.
 */
export class SimulatedPayoutProvider implements PayoutProvider {
  readonly name = 'simulated' as const;
  /** Status fetches per payout, in this process (only the …3333 reversal depends on it). */
  private readonly fetches = new Map<string, number>();
  private readonly byKey = new Map<string, string>();
  constructor(private readonly secret: string) {}

  private static last4(accountNumber: string) {
    return accountNumber.slice(-4).padStart(4, '0');
  }
  /** The account's last four digits from a `sim_fa_`, `sim_fav_` or `sim_pout_` id, or null. */
  private static digitsOf(id: string): string | null {
    const m = /^sim_(?:fa|fav|pout)_(\d{4})_/.exec(id);
    return m ? m[1]! : null;
  }

  private validation(digits: string, holderName: string, pending: boolean): ValidationResult {
    if (digits === '5555' && pending) return { state: 'pending', valid: false, registeredName: null, reason: null };
    if (digits === '0000') return { state: 'completed', valid: false, registeredName: null, reason: 'The bank says this account is not valid' };
    return { state: 'completed', valid: true, registeredName: digits === '1111' ? 'SURESH BABU' : holderName.toUpperCase(), reason: null };
  }

  async addAccount(a: { holderName: string; ifsc: string; accountNumber: string }) {
    const digits = SimulatedPayoutProvider.last4(a.accountNumber);
    const fundAccountId = `sim_fa_${digits}_${randomBytes(6).toString('hex')}`;
    const validationId = `sim_fav_${digits}_${Buffer.from(a.holderName, 'utf8').toString('hex')}_${randomBytes(6).toString('hex')}`;
    return { contactId: `sim_cont_${randomBytes(6).toString('hex')}`, fundAccountId, validationId, result: this.validation(digits, a.holderName, true) };
  }

  async fetchValidation(validationId: string) {
    const m = /^sim_fav_(\d{4})_([0-9a-f]*)_[0-9a-f]+$/.exec(validationId);
    if (!m) return { state: 'failed' as const, valid: false, registeredName: null, reason: 'Unknown validation' };
    return this.validation(m[1]!, Buffer.from(m[2]!, 'hex').toString('utf8'), false);
  }

  async createPayout(p: { fundAccountId: string; amountPaise: number; idempotencyKey: string }) {
    const existing = this.byKey.get(p.idempotencyKey);
    if (existing) return this.fetchPayout(existing, false);
    const digits = SimulatedPayoutProvider.digitsOf(p.fundAccountId) ?? '0000';
    const id = `sim_pout_${digits}_${randomBytes(6).toString('hex')}`;
    this.byKey.set(p.idempotencyKey, id);
    return { id, status: 'processing' as const, utr: null, feesPaise: null, failureReason: null };
  }

  /** Final state the simulated bank reaches for this payout. */
  outcome(id: string): ProviderPayout {
    const digits = SimulatedPayoutProvider.digitsOf(id);
    if (!digits || !id.startsWith('sim_pout_')) return { id, status: 'failed', utr: null, feesPaise: null, failureReason: 'Unknown payout' };
    if (digits === '2222') return { id, status: 'failed', utr: null, feesPaise: null, failureReason: 'Beneficiary bank is not responding' };
    const utr = `SIMUTR${id.slice(-8).toUpperCase()}`;
    if (digits === '3333' && (this.fetches.get(id) ?? 0) > 1) return { id, status: 'reversed', utr, feesPaise: 590, failureReason: 'Beneficiary account closed' };
    return { id, status: 'processed', utr, feesPaise: 590, failureReason: null };
  }

  async fetchPayout(id: string, count = true) {
    if (count) this.fetches.set(id, (this.fetches.get(id) ?? 0) + 1);
    return this.outcome(id);
  }

  /** A signed webhook body for this payout's current outcome (tests and the dev tools). */
  webhook(id: string, event?: 'payout.processed' | 'payout.failed' | 'payout.reversed') {
    const o = this.outcome(id);
    const ev = event ?? (o.status === 'failed' ? 'payout.failed' : o.status === 'reversed' ? 'payout.reversed' : 'payout.processed');
    const status = ev === 'payout.processed' ? 'processed' : ev === 'payout.failed' ? 'failed' : 'reversed';
    const body = Buffer.from(
      JSON.stringify({
        entity: 'event',
        event: ev,
        created_at: Math.floor(Date.now() / 1000),
        payload: { payout: { entity: { id, status, utr: o.utr, fees: o.feesPaise, tax: 90, status_details: { description: o.failureReason } } } },
      }),
    );
    return { body, signature: createHmac('sha256', this.secret).update(body).digest('hex'), eventId: `sim_evt_${randomBytes(6).toString('hex')}` };
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string) {
    return hmacEquals(this.secret, rawBody, signature);
  }
}

export function createPayoutProvider(cfg: AppConfig): PayoutProvider {
  if (cfg.PAYOUT_PROVIDER === 'razorpayx') {
    return new RazorpayXProvider(cfg.RAZORPAYX_KEY_ID!, cfg.RAZORPAYX_KEY_SECRET!, cfg.RAZORPAYX_WEBHOOK_SECRET!, cfg.RAZORPAYX_ACCOUNT_NUMBER!);
  }
  return new SimulatedPayoutProvider(`${cfg.OTP_HMAC_SECRET}:simulated-payouts`);
}
