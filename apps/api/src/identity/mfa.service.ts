import { Inject, Injectable } from '@nestjs/common';
import type { MfaEnrollResult } from '@trust-drive/contracts';
import * as OTPAuth from 'otpauth';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { DB, type Db, type Trx } from '../db/database';
import { AppError } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { AuditService } from '../platform/audit.service';
import type { Actor } from './actor';
import { decrypt, encrypt } from './crypto';

const PERIOD = 30;

/** TOTP second factor for privileged staff (docs/architecture/06-security.md §5). */
@Injectable()
export class MfaService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly audit: AuditService,
  ) {}

  private totp(secretBase32: string, label: string): OTPAuth.TOTP {
    return new OTPAuth.TOTP({
      issuer: 'Trust Drive',
      label,
      algorithm: 'SHA1',
      digits: 6,
      period: PERIOD,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });
  }

  /** Starts (or restarts, while unconfirmed) enrolment and returns the otpauth:// URI for the authenticator app. */
  async enroll(actor: Actor, meta: RequestMeta): Promise<MfaEnrollResult> {
    const existing = await this.db.selectFrom('identity.user_mfa').select('enrolled_at').where('user_id', '=', actor.userId).executeTakeFirst();
    if (existing?.enrolled_at) throw new AppError('VALIDATION_FAILED', 409, 'Authenticator already set up. Ask an admin to reset it.');
    const secret = new OTPAuth.Secret({ size: 20 });
    const secretEnc = encrypt(this.cfg.MFA_ENCRYPTION_KEY, secret.base32);
    await this.db
      .insertInto('identity.user_mfa')
      .values({ user_id: actor.userId, secret_enc: secretEnc })
      .onConflict((oc) => oc.column('user_id').doUpdateSet({ secret_enc: secretEnc, last_used_step: 0 }))
      .execute();
    await this.audit.record(this.db, { actorUserId: actor.userId, action: 'mfa.enroll_started', entityType: 'user', entityId: actor.userId, meta });
    return { otpauth_uri: this.totp(secret.base32, actor.phoneE164).toString(), secret_base32: secret.base32 };
  }

  /** Verifies a TOTP code (also completes enrolment) and marks the current session as MFA-verified. */
  async verify(actor: Actor, code: string, meta: RequestMeta): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { enrolledNow } = await this.consumeCode(trx, actor, code);
      await trx.updateTable('identity.sessions').set({ mfa_verified_at: sql`now()` }).where('id', '=', actor.sessionId).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: enrolledNow ? 'mfa.enrolled' : 'mfa.verified', entityType: 'user', entityId: actor.userId, meta });
    });
  }

  /** A fresh code before a money or access change. Only for an authenticator that is already set up. */
  async stepUp(actor: Actor, code: string, meta: RequestMeta): Promise<void> {
    if (!actor.mfa.enrolled) throw new AppError('MFA_REQUIRED', 403, 'Set up an authenticator first');
    await this.db.transaction().execute(async (trx) => {
      await this.consumeCode(trx, actor, code);
      await trx.updateTable('identity.sessions').set({ step_up_at: sql`now()` }).where('id', '=', actor.sessionId).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'mfa.step_up', entityType: 'user', entityId: actor.userId, meta });
    });
  }

  /** Checks the code and uses up its time step, so it cannot be entered a second time. */
  private async consumeCode(trx: Trx, actor: Actor, code: string): Promise<{ enrolledNow: boolean }> {
    const row = await trx.selectFrom('identity.user_mfa').selectAll().where('user_id', '=', actor.userId).forUpdate().executeTakeFirst();
    if (!row) throw new AppError('MFA_REQUIRED', 403, 'Set up an authenticator first');
    const totp = this.totp(decrypt(this.cfg.MFA_ENCRYPTION_KEY, row.secret_enc), actor.phoneE164);
    const delta = totp.validate({ token: code, window: 1 });
    const step = Math.floor(Date.now() / 1000 / PERIOD) + (delta ?? 0);
    // Reject invalid codes and replays of an already-used time step.
    if (delta === null || step <= row.last_used_step) throw new AppError('OTP_INVALID', 422, 'Incorrect authenticator code');
    await trx
      .updateTable('identity.user_mfa')
      .set({ last_used_step: step, enrolled_at: sql`coalesce(enrolled_at, now())` })
      .where('user_id', '=', actor.userId)
      .execute();
    return { enrolledNow: !row.enrolled_at };
  }
}
