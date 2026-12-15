import { Inject, Injectable } from '@nestjs/common';
import { MFA_REQUIRED_ROLES, STAFF_ROLES, sessionCookieName, type AppId, type Role, type ScopeType } from '@trust-drive/domain';
import type { Response } from 'express';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { DB, type Db, type DbOrTrx } from '../db/database';
import { Errors } from '../common/errors';
import type { Actor, ActorRole } from './actor';
import { generateToken, sha256Hex } from './crypto';

/** Cookie of the TrustDrive site; each application has its own (`sessionCookieName`). Kept for the API docs. */
export const SESSION_COOKIE = sessionCookieName('trustdrive');

const DAY = 24 * 3600;
/** Session lifetimes per docs/architecture/06-security.md §6. */
/** How long one authenticator code unlocks sensitive actions. */
const STEP_UP_SECONDS = 5 * 60;

function lifetimeFor(client: 'web' | 'mobile', isStaff: boolean): { ttlSeconds: number; idleSeconds: number | null } {
  if (!isStaff) return { ttlSeconds: 30 * DAY, idleSeconds: null };
  if (client === 'mobile') return { ttlSeconds: 30 * DAY, idleSeconds: 7 * DAY }; // field staff work offline, but not for a week
  return { ttlSeconds: 12 * 3600, idleSeconds: 30 * 60 }; // back-office web
}

@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  async rolesOf(db: DbOrTrx, userId: string): Promise<ActorRole[]> {
    const rows = await db
      .selectFrom('identity.role_assignments as ra')
      .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
      .select(['ra.id', 'r.code', 'ra.scope_type', 'ra.scope_id'])
      .where('ra.user_id', '=', userId)
      .where('ra.revoked_at', 'is', null)
      .execute();
    return rows.map((r) => ({ assignmentId: r.id, role: r.code as Role, scopeType: r.scope_type as ScopeType, scopeId: r.scope_id }));
  }

  async create(
    trx: DbOrTrx,
    args: { userId: string; client: 'web' | 'mobile'; app: AppId; deviceId?: string; ip: string | null; userAgent: string | null },
  ): Promise<{ token: string; expiresAt: Date; sessionId: string }> {
    const roles = await this.rolesOf(trx, args.userId);
    const isStaff = roles.some((r) => STAFF_ROLES.includes(r.role));
    const { ttlSeconds, idleSeconds } = lifetimeFor(args.client, isStaff);
    const token = generateToken();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const row = await trx
      .insertInto('identity.sessions')
      .values({
        user_id: args.userId,
        token_hash: sha256Hex(token),
        client: args.client,
        app: args.app,
        device_id: args.deviceId ?? null,
        ip: args.ip,
        user_agent: args.userAgent?.slice(0, 500) ?? null,
        expires_at: expiresAt,
        idle_timeout_s: idleSeconds,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { token, expiresAt, sessionId: row.id };
  }

  /** Resolves a bearer/cookie token into an Actor, enforcing expiry, revocation and idle timeout. */
  async resolve(token: string): Promise<Actor> {
    const row = await this.db
      .selectFrom('identity.sessions as s')
      .innerJoin('identity.users as u', 'u.id', 's.user_id')
      .leftJoin('identity.parties as p', 'p.user_id', 'u.id')
      .leftJoin('identity.user_mfa as m', 'm.user_id', 'u.id')
      .select([
        's.id as session_id',
        's.client',
        's.app',
        's.expires_at',
        's.revoked_at',
        's.last_seen_at',
        's.idle_timeout_s',
        's.mfa_verified_at',
        sql<boolean>`coalesce(s.step_up_at > now() - make_interval(secs => ${STEP_UP_SECONDS}), false)`.as('step_up_fresh'),
        'u.id as user_id',
        'u.phone_e164',
        'u.name',
        'u.locale',
        'u.status',
        'p.id as party_id',
        'm.enrolled_at as mfa_enrolled_at',
      ])
      .where('s.token_hash', '=', sha256Hex(token))
      .executeTakeFirst();
    if (!row) throw Errors.unauthenticated();
    const now = Date.now();
    if (row.revoked_at || row.expires_at.getTime() <= now || row.status !== 'active') throw Errors.sessionExpired();
    if (row.idle_timeout_s && row.last_seen_at.getTime() + row.idle_timeout_s * 1000 < now) {
      await this.revoke(row.session_id);
      throw Errors.sessionExpired();
    }
    if (now - row.last_seen_at.getTime() > 60_000) {
      await this.db.updateTable('identity.sessions').set({ last_seen_at: sql`now()` }).where('id', '=', row.session_id).execute();
    }
    const roles = await this.rolesOf(this.db, row.user_id);
    // AUTH_MFA_DISABLED is a development switch (refused in production): no authenticator code is asked for.
    const mfaRequired = !this.cfg.authMfaDisabled && roles.some((r) => MFA_REQUIRED_ROLES.includes(r.role));
    return {
      userId: row.user_id,
      partyId: row.party_id,
      sessionId: row.session_id,
      client: row.client,
      app: row.app,
      phoneE164: row.phone_e164,
      name: row.name,
      locale: row.locale,
      roles,
      isStaff: roles.some((r) => STAFF_ROLES.includes(r.role)),
      mfa: { required: mfaRequired, enrolled: !!row.mfa_enrolled_at, verified: !!row.mfa_verified_at },
      stepUpFresh: this.cfg.authMfaDisabled || row.step_up_fresh,
    };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db.updateTable('identity.sessions').set({ revoked_at: sql`now()` }).where('id', '=', sessionId).where('revoked_at', 'is', null).execute();
    await this.db.deleteFrom('identity.user_devices').where('session_id', '=', sessionId).execute(); // no alerts on a phone that signed out
  }

  async revokeAllForUser(db: DbOrTrx, userId: string): Promise<number> {
    const res = await db
      .updateTable('identity.sessions')
      .set({ revoked_at: sql`now()` })
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows);
  }

  setCookie(res: Response, app: AppId, token: string, expiresAt: Date): void {
    res.cookie(sessionCookieName(app), token, {
      httpOnly: true,
      secure: this.cfg.isProduction,
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });
  }

  clearCookie(res: Response, app: AppId): void {
    res.clearCookie(sessionCookieName(app), { path: '/' });
  }
}
