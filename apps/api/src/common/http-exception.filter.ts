import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { InvalidTransitionError } from '@trust-drive/domain';
import type { ApiError, ErrorCode } from '@trust-drive/contracts';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from './errors';

/** Structural check: schemas may come from another copy of zod (e.g. the contracts package), so instanceof is unreliable. */
function isZodError(e: unknown): e is ZodError {
  return e instanceof ZodError || ((e as { name?: string })?.name === 'ZodError' && Array.isArray((e as { issues?: unknown }).issues));
}

/** Maps every error to the standard envelope: { error: { code, message, details, request_id } }. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const requestId = (req as Request & { requestId?: string }).requestId;

    let status = 500;
    let code: ErrorCode = 'INTERNAL';
    let message = 'Something went wrong';
    let details: unknown;

    if (exception instanceof AppError) {
      ({ status, code, message, details } = exception);
      if (exception.code === 'RATE_LIMITED') {
        const retry = (exception.details as { retry_after_seconds?: number })?.retry_after_seconds;
        if (retry) res.setHeader('Retry-After', String(retry));
      }
    } else if (isZodError(exception)) {
      status = 422;
      code = 'VALIDATION_FAILED';
      message = 'Request validation failed';
      details = exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    } else if (exception instanceof InvalidTransitionError) {
      status = 409;
      code = 'INVALID_TRANSITION';
      message = exception.message;
      details = { from: exception.from, event: exception.event };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHENTICATED' : status === 403 ? 'FORBIDDEN' : 'MALFORMED_REQUEST';
      message = status === 404 ? 'Route not found' : exception.message;
    }

    if (status >= 500) {
      this.logger.error(`${req.method} ${req.url} → ${status} [${requestId}]`, exception instanceof Error ? exception.stack : String(exception));
    }

    const body: ApiError = { error: { code, message, ...(details !== undefined ? { details } : {}), request_id: requestId } };
    res.status(status).json(body);
  }
}
