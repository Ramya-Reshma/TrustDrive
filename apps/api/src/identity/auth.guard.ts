import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Permission } from '@trust-drive/domain';
import { Errors } from '../common/errors';
import { ALLOW_WITHOUT_MFA, IS_PUBLIC, REQUIRED_PERMISSION, type RequestWithContext } from '../common/request-context';
import { AuthzService } from './authz.service';
import { SESSION_COOKIE, SessionService } from './session.service';

/**
 * Global guard. Order: authenticate → MFA gate → coarse permission.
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
    const allowWithoutMfa = this.reflector.getAllAndOverride<boolean>(ALLOW_WITHOUT_MFA, targets);
    if (actor.mfa.required && !actor.mfa.verified && !allowWithoutMfa) throw Errors.mfaRequired();

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(REQUIRED_PERMISSION, targets);
    if (permission && !this.authz.hasAnywhere(actor, permission)) throw Errors.forbidden();
    return true;
  }

  private extractToken(req: RequestWithContext): string | null {
    const header = req.header('authorization');
    if (header?.startsWith('Bearer ')) return header.slice(7).trim() || null;
    const cookie = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    return cookie || null;
  }
}
