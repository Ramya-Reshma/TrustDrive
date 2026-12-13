import { createParamDecorator, ExecutionContext, Injectable, NestMiddleware, SetMetadata } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { Actor } from '../identity/actor';

export interface RequestWithContext extends Request {
  requestId: string;
  actor?: Actor;
}

/** Accepts a sane X-Request-Id from the client or generates one; echoes it on the response. */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header('x-request-id');
    const id = incoming && /^[\w.-]{8,100}$/.test(incoming) ? incoming : `req_${randomUUID()}`;
    (req as RequestWithContext).requestId = id;
    res.setHeader('X-Request-Id', id);
    next();
  }
}

/** Audit context passed into services (who, from where). */
export interface RequestMeta {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta => {
  const req = ctx.switchToHttp().getRequest<RequestWithContext>();
  return { requestId: req.requestId, ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null };
});

/** The authenticated actor (guaranteed present on non-public routes). */
export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const req = ctx.switchToHttp().getRequest<RequestWithContext>();
  return req.actor as Actor;
});

export const IS_PUBLIC = 'td:isPublic';
/** Route needs no session. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ALLOW_WITHOUT_MFA = 'td:allowWithoutMfa';
/** Route is reachable by accounts that still owe a TOTP code (login/MFA/me/logout only). */
export const AllowWithoutMfa = () => SetMetadata(ALLOW_WITHOUT_MFA, true);

export const REQUIRE_STEP_UP = 'td:requireStepUp';
/** Money and access changes: needs an authenticator code entered in the last few minutes (POST /auth/mfa/step-up). */
export const RequireStepUp = () => SetMetadata(REQUIRE_STEP_UP, true);

export const REQUIRED_PERMISSION = 'td:requiredPermission';
/** Coarse permission check in the guard; services still do scope/resource checks. */
export const RequirePermission = (permission: string) => SetMetadata(REQUIRED_PERMISSION, permission);
