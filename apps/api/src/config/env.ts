import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AUCTION_POLICY } from '@trust-drive/domain';
import { z } from 'zod';

/** Loads the repository-root .env (once). Real environment variables always win. */
export function loadRootEnv(): void {
  const candidates = [resolve(__dirname, '../../../../.env'), resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')];
  const found = candidates.find((p) => existsSync(p));
  if (found) loadDotenv({ path: found, override: false, quiet: true } as never);
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().url(),
  /** Deprecated single website address; read only when WEB_ORIGINS is not set. */
  WEB_ORIGIN: z.string().url().optional(),
  /** Every website that may call the API from a browser (CORS), comma-separated: TrustDrive, Partners, Admin. */
  WEB_ORIGINS: z.string().optional(),
  /** Each application's public address, for links in messages and redirects between the sites. */
  TRUSTDRIVE_URL: z.string().url().default('http://localhost:3000'),
  PARTNERS_URL: z.string().url().default('http://localhost:3001'),
  ADMIN_URL: z.string().url().default('http://localhost:3002'),
  PUBLIC_API_BASE_URL: z.string().url().default('http://localhost:4000'),
  OTP_HMAC_SECRET: z.string().min(16),
  MFA_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64'),
  OTP_DEV_ECHO: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  /** Per-IP hourly OTP cap (docs/architecture/06-security.md §5). Raised only in automated tests. */
  OTP_MAX_PER_IP_PER_HOUR: z.coerce.number().int().min(1).default(20),
  SMS_DRIVER: z.enum(['console', 'msg91']).default('console'),
  MSG91_AUTH_KEY: z.string().optional(),
  MSG91_OTP_TEMPLATE_ID: z.string().optional(),
  /** Approved (DLT) SMS templates on MSG91, as JSON: message code to template id; `default` covers the rest. */
  MSG91_SMS_TEMPLATES: z.string().optional(),
  /** console: written to the log in development, off in production. */
  WHATSAPP_DRIVER: z.enum(['console', 'msg91']).default('console'),
  MSG91_WHATSAPP_NUMBER: z.string().optional(),
  MSG91_WHATSAPP_TEMPLATE: z.string().optional(),
  MSG91_WHATSAPP_NAMESPACE: z.string().optional(),
  /** Alerts on dealers' phones. console: written to the log in development, off in production. fcm: Firebase. */
  PUSH_DRIVER: z.enum(['console', 'fcm']).default('console'),
  /** The Firebase service account JSON file, as base64. */
  FCM_SERVICE_ACCOUNT: z.string().optional(),
  /** simulated: local test payments (refused in production). razorpay: real gateway (test or live keys). */
  PAYMENT_PROVIDER: z.enum(['simulated', 'razorpay']).default('simulated'),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  /** Security deposit a new dealer pays to bid (paise). ₹10,000 by default. */
  DEALER_DEPOSIT_PAISE: z.coerce.number().int().min(0).max(10_00_000_00).default(AUCTION_POLICY.partnersDepositPaise),
  /**
   * How dealers sign the agreement. phone_otp: a one-time code to their registered number (launch).
   * simulated: test Aadhaar eSign, OTP 123456 (refused in production). none: signing is off.
   */
  ESIGN_PROVIDER: z.enum(['phone_otp', 'simulated', 'none']).default('phone_otp'),
  /** Where the web sign-up page points dealers to get the Trust Drive Partners app (QR code). */
  DEALER_APP_URL: z.string().url().default('https://expo.dev/@trustdrive/partners'),
  /** simulated: a fake register for development; none: lookups off until a licensed provider is chosen (decision D8). */
  REGISTRATION_LOOKUP_PROVIDER: z.enum(['simulated', 'none']).default('simulated'),
  /** simulated: local test payouts (refused in production). razorpayx: RazorpayX Payouts API (test or live keys). */
  PAYOUT_PROVIDER: z.enum(['simulated', 'razorpayx']).default('simulated'),
  RAZORPAYX_KEY_ID: z.string().optional(),
  RAZORPAYX_KEY_SECRET: z.string().optional(),
  RAZORPAYX_WEBHOOK_SECRET: z.string().optional(),
  /** The RazorpayX current account money is paid from. */
  RAZORPAYX_ACCOUNT_NUMBER: z.string().optional(),
  /** AES-256 key (32 bytes, base64) for payee bank account numbers. Falls back to MFA_ENCRYPTION_KEY outside production. */
  BANK_ACCOUNT_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64')
    .optional(),
  /** Base URL for published (public bucket) photos, e.g. the CDN in front of R2. Defaults to the local dev route. */
  PUBLIC_MEDIA_BASE_URL: z.string().url().optional(),
  /** json: one JSON object per log line (default in production); pretty: Nest's coloured console. */
  LOG_FORMAT: z.enum(['json', 'pretty']).optional(),
  /** Bearer token for GET /metrics. Required in production; when unset elsewhere the endpoint is open. */
  METRICS_TOKEN: z.string().min(24).optional(),
  /** Swagger UI at /docs and OpenAPI JSON at /docs-json. Default: on in development, off in test and production. */
  API_DOCS_ENABLED: z.enum(['true', 'false']).optional(),
  /**
   * A company run by one back-office person: the admin may approve their own work (offers, document checks,
   * expenses, payouts) instead of needing a second person. Off by default (the two-person rule applies).
   */
  SINGLE_OPERATOR_MODE: z.enum(['true', 'false']).default('false'),
  /**
   * Route 4, the fixed-price dealer trade marketplace. Off by default: dealers buy only by winning an auction
   * (ADR 0017). When off, the route is never eligible, its endpoints answer 404 and no trade listing can be made.
   */
  TRADE_MARKETPLACE_ENABLED: z.enum(['true', 'false']).default('false'),
  /**
   * DEVELOPMENT ONLY. Staff (admin, finance, pricing) normally need an authenticator code after the phone OTP. With this on
   * they do not. The phone OTP login stays. The API refuses to start in production with it on.
   */
  AUTH_MFA_DISABLED: z.enum(['true', 'false']).default('false'),
  /** Requests per minute per client IP across the API (in-memory, per instance). */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).default(600),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('.storage'),
  STORAGE_SIGNING_SECRET: z.string().min(16),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_BUCKET_PRIVATE: z.string().default('td-private'),
  S3_BUCKET_PUBLIC: z.string().default('td-public'),
});

export type AppConfig = z.infer<typeof schema> & { otpDevEcho: boolean; isProduction: boolean; webOrigins: string[]; apiDocsEnabled: boolean; singleOperator: boolean; tradeMarketplace: boolean; authMfaDisabled: boolean; smsTemplates: Record<string, string> };

export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const cfg = parsed.data;
  const isProduction = cfg.NODE_ENV === 'production';
  const webOrigins = parseOrigins(cfg.WEB_ORIGINS ?? cfg.WEB_ORIGIN ?? [cfg.TRUSTDRIVE_URL, cfg.PARTNERS_URL, cfg.ADMIN_URL].join(','));
  if (isProduction && cfg.AUTH_MFA_DISABLED === 'true') throw new Error('AUTH_MFA_DISABLED=true is not allowed in production');
  if (isProduction && cfg.STORAGE_DRIVER === 'local') throw new Error('STORAGE_DRIVER=local is not allowed in production');
  if (isProduction && cfg.SMS_DRIVER === 'console') throw new Error('SMS_DRIVER=console is not allowed in production');
  if (isProduction && cfg.PAYMENT_PROVIDER === 'simulated') throw new Error('PAYMENT_PROVIDER=simulated is not allowed in production');
  if (isProduction && cfg.REGISTRATION_LOOKUP_PROVIDER === 'simulated') throw new Error('REGISTRATION_LOOKUP_PROVIDER=simulated is not allowed in production');
  if (isProduction && cfg.ESIGN_PROVIDER === 'simulated') throw new Error('ESIGN_PROVIDER=simulated is not allowed in production');
  if (isProduction && cfg.PAYOUT_PROVIDER === 'simulated') throw new Error('PAYOUT_PROVIDER=simulated is not allowed in production');
  if (isProduction) {
    const problems: string[] = [];
    if (cfg.OTP_HMAC_SECRET.length < 32) problems.push('OTP_HMAC_SECRET must be at least 32 characters');
    if (cfg.STORAGE_SIGNING_SECRET.length < 32) problems.push('STORAGE_SIGNING_SECRET must be at least 32 characters');
    if (!cfg.METRICS_TOKEN) problems.push('METRICS_TOKEN is required');
    for (const o of webOrigins) if (!o.startsWith('https://')) problems.push(`WEB_ORIGINS must be https (${o})`);
    for (const k of ['TRUSTDRIVE_URL', 'PARTNERS_URL', 'ADMIN_URL'] as const) if (!cfg[k].startsWith('https://')) problems.push(`${k} must be https`);
    if (!cfg.PUBLIC_API_BASE_URL.startsWith('https://')) problems.push('PUBLIC_API_BASE_URL must be https');
    if (cfg.OTP_DEV_ECHO) problems.push('OTP_DEV_ECHO must be off');
    if (!cfg.BANK_ACCOUNT_KEY) problems.push('BANK_ACCOUNT_KEY is required');
    else if (cfg.BANK_ACCOUNT_KEY === cfg.MFA_ENCRYPTION_KEY) problems.push('BANK_ACCOUNT_KEY must differ from MFA_ENCRYPTION_KEY');
    if (problems.length) throw new Error(`Unsafe production configuration: ${problems.join('; ')}`);
  }
  if (cfg.PAYMENT_PROVIDER === 'razorpay' && (!cfg.RAZORPAY_KEY_ID || !cfg.RAZORPAY_KEY_SECRET || !cfg.RAZORPAY_WEBHOOK_SECRET)) {
    throw new Error('RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET are required for PAYMENT_PROVIDER=razorpay');
  }
  if (cfg.PAYOUT_PROVIDER === 'razorpayx' && (!cfg.RAZORPAYX_KEY_ID || !cfg.RAZORPAYX_KEY_SECRET || !cfg.RAZORPAYX_WEBHOOK_SECRET || !cfg.RAZORPAYX_ACCOUNT_NUMBER)) {
    throw new Error('RAZORPAYX_KEY_ID, RAZORPAYX_KEY_SECRET, RAZORPAYX_WEBHOOK_SECRET and RAZORPAYX_ACCOUNT_NUMBER are required for PAYOUT_PROVIDER=razorpayx');
  }
  if (cfg.WHATSAPP_DRIVER === 'msg91' && (!cfg.MSG91_AUTH_KEY || !cfg.MSG91_WHATSAPP_NUMBER || !cfg.MSG91_WHATSAPP_TEMPLATE || !cfg.MSG91_WHATSAPP_NAMESPACE)) {
    throw new Error('MSG91_AUTH_KEY, MSG91_WHATSAPP_NUMBER, MSG91_WHATSAPP_TEMPLATE and MSG91_WHATSAPP_NAMESPACE are required for WHATSAPP_DRIVER=msg91');
  }
  if (cfg.PUSH_DRIVER === 'fcm' && !cfg.FCM_SERVICE_ACCOUNT) throw new Error('FCM_SERVICE_ACCOUNT is required for PUSH_DRIVER=fcm');
  const smsTemplates = parseSmsTemplates(cfg.MSG91_SMS_TEMPLATES);
  const apiDocsEnabled = cfg.API_DOCS_ENABLED ? cfg.API_DOCS_ENABLED === 'true' : cfg.NODE_ENV === 'development';
  return { ...cfg, LOG_FORMAT: cfg.LOG_FORMAT ?? (isProduction ? 'json' : 'pretty'), otpDevEcho: !isProduction && cfg.OTP_DEV_ECHO === true, isProduction, webOrigins, apiDocsEnabled, singleOperator: cfg.SINGLE_OPERATOR_MODE === 'true', tradeMarketplace: cfg.TRADE_MARKETPLACE_ENABLED === 'true', authMfaDisabled: cfg.AUTH_MFA_DISABLED === 'true', smsTemplates };
}

function parseSmsTemplates(raw: string | undefined): Record<string, string> {
  if (!raw?.trim()) return {};
  try {
    return z.record(z.string(), z.string().min(1)).parse(JSON.parse(raw));
  } catch {
    throw new Error('Invalid configuration: MSG91_SMS_TEMPLATES must be JSON such as {"default":"<template id>"}');
  }
}

/** Comma-separated origins → unique, trimmed list without trailing slashes; each must be a URL. */
export function parseOrigins(raw: string): string[] {
  const list = [...new Set(raw.split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean))];
  for (const o of list) if (!/^https?:\/\/[^/]+$/.test(o)) throw new Error(`Invalid configuration: WEB_ORIGINS entry "${o}" must be a scheme and host only`);
  if (!list.length) throw new Error('Invalid configuration: WEB_ORIGINS is empty');
  return list;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
