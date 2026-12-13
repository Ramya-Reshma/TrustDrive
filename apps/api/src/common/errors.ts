import type { ErrorCode } from '@trust-drive/contracts';

/** The only error type services should throw for expected failures. Mapped to the API error envelope. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const Errors = {
  unauthenticated: (msg = 'Sign in required') => new AppError('UNAUTHENTICATED', 401, msg),
  sessionExpired: () => new AppError('SESSION_EXPIRED', 401, 'Session expired, sign in again'),
  mfaRequired: () => new AppError('MFA_REQUIRED', 403, 'Authenticator code required for this account'),
  stepUpRequired: () => new AppError('STEP_UP_REQUIRED', 403, 'Enter your authenticator code to continue'),
  wrongApp: () => new AppError('WRONG_APP', 403, 'This sign-in belongs to another Trust Drive app. Sign in here to continue.'),
  appNotAllowed: (msg: string) => new AppError('APP_NOT_ALLOWED', 403, msg),
  forbidden: (msg = 'You do not have permission for this action') => new AppError('FORBIDDEN', 403, msg),
  // 404 is also used for resources that exist but belong to someone else, so ids are not leaked.
  notFound: (what = 'Resource') => new AppError('NOT_FOUND', 404, `${what} not found`),
  versionConflict: (current?: number) =>
    new AppError('VERSION_CONFLICT', 409, 'This record was changed by someone else. Reload and try again.', { current_version: current }),
  invalidTransition: (from: string, event: string) =>
    new AppError('INVALID_TRANSITION', 409, `Action "${event}" is not allowed in status "${from}"`, { from, event }),
  validation: (msg: string, details?: unknown) => new AppError('VALIDATION_FAILED', 422, msg, details),
  rateLimited: (retryAfterSeconds: number) =>
    new AppError('RATE_LIMITED', 429, 'Too many requests, try again later', { retry_after_seconds: retryAfterSeconds }),
};
