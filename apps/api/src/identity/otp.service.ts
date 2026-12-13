import { Inject, Injectable } from '@nestjs/common';
import type { OtpRequestResult } from '@trust-drive/contracts';
import { normalizeIndianMobile, APP_ADMISSION, type AppId } from '@trust-drive/domain';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { DB, type Db } from '../db/database';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { AuditService } from '../platform/audit.service';
import { generateOtp, hmacHex, safeEqualHex } from './crypto';
import { SessionService } from './session.service';
import { SMS_SENDER, type SmsSender } from './sms';

/** Limits from docs/architecture/06-security.md §5. */
export const OTP_RULES = {
  ttlSeconds: 300,
  resendCooldownSeconds: 30,
  maxPerPhonePerHour: 5,
  maxPerPhonePerDay: 10,
  maxAttempts: 5,
};

@Injectable()
export class OtpService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  private hash(challengeId: string, code: string): string {
    return hmacHex(this.cfg.OTP_HMAC_SECRET, `${challengeId}:${code}`);
  }

  async request(phoneRaw: string, meta: RequestMeta): Promise<OtpRequestResult> {
    const phone = normalizeIndianMobile(phoneRaw);
    if (!phone) throw Errors.validation('Enter a valid 10-digit Indian mobile number');

    // Rate limits. Responses never reveal whether an account exists for the number.
    const stats = await sql<{ last_at: Date | null; hour: number; day: number; ip_hour: number }>`
      select
        (select max(created_at) from identity.otp_challenges where phone_e164 = ${phone}) as last_at,
        (select count(*)::int from identity.otp_challenges where phone_e164 = ${phone} and created_at > now() - interval '1 hour') as hour,
        (select count(*)::int from identity.otp_challenges where phone_e164 = ${phone} and created_at > now() - interval '1 day') as day,
        (select count(*)::int from identity.otp_challenges where ip = ${meta.ip}::inet and created_at > now() - interval '1 hour') as ip_hour
    `.execute(this.db);
    const s = stats.rows[0]!;
    if (s.last_at) {
      const since = (Date.now() - new Date(s.last_at).getTime()) / 1000;
      if (since < OTP_RULES.resendCooldownSeconds) throw Errors.rateLimited(Math.ceil(OTP_RULES.resendCooldownSeconds - since));
    }
    if (s.hour >= OTP_RULES.maxPerPhonePerHour || s.ip_hour >= this.cfg.OTP_MAX_PER_IP_PER_HOUR) throw Errors.rateLimited(3600);
    if (s.day >= OTP_RULES.maxPerPhonePerDay) throw Errors.rateLimited(24 * 3600);

    const id = randomUUID();
    const code = generateOtp();
    const expiresAt = new Date(Date.now() + OTP_RULES.ttlSeconds * 1000);
    await this.db
      .insertInto('identity.otp_challenges')
      .values({ id, phone_e164: phone, purpose: 'login', code_hash: this.hash(id, code), ip: meta.ip, expires_at: expiresAt, max_attempts: OTP_RULES.maxAttempts })
      .execute();
    await this.sms.sendOtp(phone, code);

    return {
      challenge_id: id,
      expires_at: expiresAt.toISOString(),
      resend_after_seconds: OTP_RULES.resendCooldownSeconds,
      ...(this.cfg.otpDevEcho ? { dev_code: code } : {}),
    };
  }

  /**
   * Step-up confirmation for a sensitive action (e.g. `offer.accept:<id>`): a fresh OTP to the
   * signed-in user's own phone, bound to that user and that action. docs/architecture/06-security.md §5.
   */
  async requestAction(userId: string, action: string, meta: RequestMeta): Promise<OtpRequestResult> {
    const user = await this.db.selectFrom('identity.users').select('phone_e164').where('id', '=', userId).executeTakeFirstOrThrow();
    // Own cooldown and hourly cap, separate from login codes (a seller who just signed in can confirm straight away).
    const recent = await this.db
      .selectFrom('identity.otp_challenges')
      .select('created_at')
      .where('user_id', '=', userId)
      .where('purpose', '=', 'confirm_action')
      .where('created_at', '>', new Date(Date.now() - 3600_000))
      .orderBy('created_at', 'desc')
      .execute();
    if (recent[0]) {
      const since = (Date.now() - recent[0].created_at.getTime()) / 1000;
      if (since < OTP_RULES.resendCooldownSeconds) throw Errors.rateLimited(Math.ceil(OTP_RULES.resendCooldownSeconds - since));
    }
    if (recent.length >= OTP_RULES.maxPerPhonePerHour) throw Errors.rateLimited(3600);
    const id = randomUUID();
    const code = generateOtp();
    const expiresAt = new Date(Date.now() + OTP_RULES.ttlSeconds * 1000);
    await this.db
      .insertInto('identity.otp_challenges')
      .values({
        id,
        phone_e164: user.phone_e164,
        purpose: 'confirm_action',
        user_id: userId,
        action,
        code_hash: this.hash(id, code),
        ip: meta.ip,
        expires_at: expiresAt,
        max_attempts: OTP_RULES.maxAttempts,
      })
      .execute();
    await this.sms.sendOtp(user.phone_e164, code);
    return {
      challenge_id: id,
      expires_at: expiresAt.toISOString(),
      resend_after_seconds: OTP_RULES.resendCooldownSeconds,
      ...(this.cfg.otpDevEcho ? { dev_code: code } : {}),
    };
  }

  /** Consumes a step-up code. Throws unless it belongs to this user and exactly this action. */
  async verifyAction(userId: string, action: string, challengeId: string, code: string): Promise<void> {
    const outcome = await this.db.transaction().execute(async (trx) => {
      const ch = await trx.selectFrom('identity.otp_challenges').selectAll().where('id', '=', challengeId).forUpdate().executeTakeFirst();
      if (!ch || ch.purpose !== 'confirm_action' || ch.user_id !== userId || ch.action !== action || ch.consumed_at) {
        return new AppError('OTP_INVALID', 422, 'This confirmation code is not valid. Request a new one.');
      }
      if (ch.expires_at.getTime() <= Date.now()) return new AppError('OTP_EXPIRED', 422, 'This code has expired. Request a new one.');
      if (ch.attempts >= ch.max_attempts) return new AppError('OTP_TOO_MANY_ATTEMPTS', 429, 'Too many wrong attempts. Request a new code.');
      if (!safeEqualHex(ch.code_hash, this.hash(ch.id, code))) {
        await trx.updateTable('identity.otp_challenges').set({ attempts: ch.attempts + 1 }).where('id', '=', ch.id).execute();
        return new AppError('OTP_INVALID', 422, 'Incorrect code', { attempts_left: ch.max_attempts - ch.attempts - 1 });
      }
      await trx.updateTable('identity.otp_challenges').set({ consumed_at: sql`now()` }).where('id', '=', ch.id).execute();
      return null;
    });
    if (outcome) throw outcome;
  }

  /**
   * Verifies the code and creates a session. Failed attempts are committed before the error is
   * thrown, so the attempt counter cannot be bypassed by rollback.
   */
  async verify(args: {
    challengeId: string;
    code: string;
    client: 'web' | 'mobile';
    app: AppId;
    deviceId?: string;
    meta: RequestMeta;
  }): Promise<{ userId: string; token: string; expiresAt: Date }> {
    const outcome = await this.db.transaction().execute(async (trx) => {
      const ch = await trx
        .selectFrom('identity.otp_challenges')
        .selectAll()
        .where('id', '=', args.challengeId)
        .forUpdate()
        .executeTakeFirst();
      if (!ch || ch.consumed_at || ch.purpose !== 'login') return { error: new AppError('OTP_INVALID', 422, 'This code is not valid. Request a new one.') };
      if (ch.expires_at.getTime() <= Date.now()) return { error: new AppError('OTP_EXPIRED', 422, 'This code has expired. Request a new one.') };
      if (ch.attempts >= ch.max_attempts) {
        return { error: new AppError('OTP_TOO_MANY_ATTEMPTS', 429, 'Too many wrong attempts. Request a new code.') };
      }
      if (!safeEqualHex(ch.code_hash, this.hash(ch.id, args.code))) {
        await trx.updateTable('identity.otp_challenges').set({ attempts: ch.attempts + 1 }).where('id', '=', ch.id).execute();
        const left = ch.max_attempts - ch.attempts - 1;
        return { error: new AppError('OTP_INVALID', 422, 'Incorrect code', { attempts_left: left }) };
      }
      await trx.updateTable('identity.otp_challenges').set({ consumed_at: sql`now()` }).where('id', '=', ch.id).execute();

      // Upsert the user by phone; first login creates the account, its party and the customer role.
      const user = await trx
        .insertInto('identity.users')
        .values({ phone_e164: ch.phone_e164, phone_verified_at: sql`now()`, last_login_at: sql`now()` })
        .onConflict((oc) =>
          oc.column('phone_e164').doUpdateSet({ last_login_at: sql`now()`, phone_verified_at: sql`coalesce(identity.users.phone_verified_at, now())` }),
        )
        .returning(['id', 'status'])
        .executeTakeFirstOrThrow();
      if (user.status !== 'active') return { error: Errors.forbidden('This account is not active. Contact support.') };

      await trx
        .insertInto('identity.parties')
        .values({ type: 'person', user_id: user.id })
        .onConflict((oc) => oc.column('user_id').doNothing())
        .execute();
      await sql`
        insert into identity.role_assignments (user_id, role_id, scope_type)
        select ${user.id}, r.id, 'global' from identity.roles r
        where r.code = 'customer'
          and not exists (select 1 from identity.role_assignments ra
                          where ra.user_id = ${user.id} and ra.role_id = r.id and ra.revoked_at is null)`.execute(trx);

      // Admin and Inspector admit only their own staff (APP_ADMISSION). Checked before any session exists.
      const admitted = APP_ADMISSION[args.app];
      if (admitted) {
        const roles = await this.sessions.rolesOf(trx, user.id);
        if (!roles.some((r) => admitted.includes(r.role))) {
          return { error: Errors.appNotAllowed(args.app === 'admin' ? 'This app is for Trust Drive staff only.' : 'This app is for Trust Drive inspectors only.') };
        }
      }

      const session = await this.sessions.create(trx, {
        userId: user.id,
        client: args.client,
        app: args.app,
        deviceId: args.deviceId,
        ip: args.meta.ip,
        userAgent: args.meta.userAgent,
      });
      await this.audit.record(trx, {
        actorUserId: user.id,
        action: 'auth.login',
        entityType: 'session',
        entityId: session.sessionId,
        after: { client: args.client, app: args.app },
        meta: args.meta,
      });
      return { ok: { userId: user.id, token: session.token, expiresAt: session.expiresAt } };
    });
    if ('error' in outcome && outcome.error) throw outcome.error;
    return (outcome as { ok: { userId: string; token: string; expiresAt: Date } }).ok;
  }
}
