import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AppConfig } from '../config/env';

/**
 * Payment gateway port (docs/architecture/07-finance.md §3). The ledger never trusts the browser:
 * money is recorded only after a server-side signature check or a signed webhook, and a
 * reconciliation job asks the gateway directly for anything still open.
 */
export interface PaymentProvider {
  readonly name: 'razorpay' | 'simulated';
  /** Public key for the browser checkout widget (Razorpay only). */
  readonly publicKeyId?: string;
  createOrder(amountPaise: number, receipt: string, notes: Record<string, string>): Promise<{ orderId: string }>;
  /** Checkout callback signature: HMAC(order_id|payment_id). */
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean;
  /** Webhook signature: HMAC(raw body). */
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
  /** Captured payments for an order (reconciliation). */
  capturedPayments(orderId: string): Promise<{ paymentId: string; amountPaise: number }[]>;
  refund(paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<{ refundId: string }>;
}
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

function hmacEquals(secret: string, data: string | Buffer, signature: string): boolean {
  const expected = createHmac('sha256', secret).update(data).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export class RazorpayProvider implements PaymentProvider {
  readonly name = 'razorpay' as const;
  readonly publicKeyId: string;
  private readonly auth: string;
  constructor(
    keyId: string,
    private readonly keySecret: string,
    private readonly webhookSecret: string,
    private readonly baseUrl = 'https://api.razorpay.com/v1',
  ) {
    this.publicKeyId = keyId;
    this.auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { authorization: this.auth, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: { description?: string } };
    if (!res.ok) throw new Error(`Razorpay ${method} ${path} failed (${res.status}): ${json.error?.description ?? 'unknown error'}`);
    return json;
  }

  async createOrder(amountPaise: number, receipt: string, notes: Record<string, string>) {
    const o = await this.call<{ id: string }>('POST', '/orders', { amount: amountPaise, currency: 'INR', receipt, notes, payment_capture: 1 });
    return { orderId: o.id };
  }

  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
    return hmacEquals(this.keySecret, `${orderId}|${paymentId}`, signature);
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string) {
    return hmacEquals(this.webhookSecret, rawBody, signature);
  }

  async capturedPayments(orderId: string) {
    const r = await this.call<{ items: { id: string; status: string; amount: number }[] }>('GET', `/orders/${encodeURIComponent(orderId)}/payments`);
    return r.items.filter((p) => p.status === 'captured').map((p) => ({ paymentId: p.id, amountPaise: p.amount }));
  }

  async refund(paymentId: string, amountPaise: number, notes: Record<string, string>) {
    const r = await this.call<{ id: string }>('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountPaise, notes });
    return { refundId: r.id };
  }
}

/**
 * Development/test gateway. Orders are recorded in memory; "paying" happens through a dev-only
 * endpoint that signs the result exactly like Razorpay Checkout would, so the same verification
 * path runs. Refused in production by config validation.
 */
export class SimulatedProvider implements PaymentProvider {
  readonly name = 'simulated' as const;
  private readonly captured = new Map<string, { paymentId: string; amountPaise: number }>();
  constructor(private readonly secret: string) {}

  async createOrder(_amountPaise: number, _receipt: string) {
    return { orderId: `sim_order_${randomBytes(8).toString('hex')}` };
  }

  /** What a successful checkout would hand back to the browser. */
  pay(orderId: string, amountPaise: number) {
    const paymentId = `sim_pay_${randomBytes(8).toString('hex')}`;
    this.captured.set(orderId, { paymentId, amountPaise });
    return { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: this.sign(`${orderId}|${paymentId}`) };
  }

  sign(data: string | Buffer) {
    return createHmac('sha256', this.secret).update(data).digest('hex');
  }

  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
    return hmacEquals(this.secret, `${orderId}|${paymentId}`, signature);
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string) {
    return hmacEquals(this.secret, rawBody, signature);
  }

  async capturedPayments(orderId: string) {
    const p = this.captured.get(orderId);
    return p ? [p] : [];
  }

  async refund(paymentId: string) {
    return { refundId: `sim_rfnd_${paymentId.slice(-8)}_${randomBytes(4).toString('hex')}` };
  }
}

export function createPaymentProvider(cfg: AppConfig): PaymentProvider {
  if (cfg.PAYMENT_PROVIDER === 'razorpay') {
    return new RazorpayProvider(cfg.RAZORPAY_KEY_ID!, cfg.RAZORPAY_KEY_SECRET!, cfg.RAZORPAY_WEBHOOK_SECRET!);
  }
  return new SimulatedProvider(`${cfg.OTP_HMAC_SECRET}:simulated-payments`);
}
