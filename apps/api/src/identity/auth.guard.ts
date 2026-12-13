import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { appsForPath, isAppId, sessionCookieName, type AppId, type Permission } from '@trust-drive/domain';
import { Errors } from '../common/errors';
import { ALLOW_WITHOUT_MFA, IS_PUBLIC, REQUIRE_STEP_UP, REQUIRED_PERMISSION, type RequestWithContext } from '../common/request-context';
import { AuthzService } from './authz.service';
import { SessionService } from './session.service';

/**
 * Global guard. Order: authenticate → application boundary → MFA gate → coarse permission → step-up.
 * Scope and ownership checks happen in services (they need the resource).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly authz: AuthzService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const req = context.switchToHttp().getRequest<RequestWithContext>();
    const token = this.extractToken(req);

    if (!token) {
      if (isPublic) return true;
      throw Errors.unauthenticated();
    }
    try {
      req.actor = await this.sessions.resolve(token);
    } catch (err) {
      if (isPublic) return true; // a stale cookie must not break public pages
      throw err;
    }
    if (isPublic) return true;

    const actor = req.actor;
    // Application boundary: a session works only on its own application's routes (packages/domain/src/apps.ts).
    const allowed = appsForPath(req.path);
    if (!allowed || !allowed.includes(actor.app)) throw Errors.wrongApp();
    const allowWithoutMfa = this.reflector.getAllAndOverride<boolean>(ALLOW_WITHOUT_MFA, targets);
    if (actor.mfa.required && !actor.mfa.verified && !allowWithoutMfa) throw Errors.mfaRequired();

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(REQUIRED_PERMISSION, targets);
    if (permission && !this.authz.hasAnywhere(actor, permission)) throw Errors.forbidden();
    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_STEP_UP, targets) && !actor.stepUpFresh) throw Errors.stepUpRequired();
    return true;
  }

  /**
   * Bearer token (phone apps), else the web cookie of the calling application. Each site names itself in
   * `X-TD-App` (EventSource, which cannot send headers, uses `?td_app=`); without either, a route that belongs to
   * one application reads that application's cookie, and anything else reads TrustDrive's.
   */
  private extractToken(req: RequestWithContext): string | null {
    const header = req.header('authorization');
    if (header?.startsWith('Bearer ')) return header.slice(7).trim() || null;
    const cookies = (req.cookies as Record<string, string> | undefined) ?? {};
    const named = req.header('x-td-app') ?? (typeof req.query?.td_app === 'string' ? req.query.td_app : undefined);
    let app: AppId = 'trustdrive';
    if (isAppId(named)) app = named;
    else {
      const allowed = appsForPath(req.path);
      if (allowed?.length === 1) app = allowed[0]!;
    }
    return cookies[sessionCookieName(app)] || null;
  }
}
