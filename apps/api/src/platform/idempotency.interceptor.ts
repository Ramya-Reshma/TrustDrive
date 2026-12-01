import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import { from, Observable, of, switchMap, catchError, throwError } from 'rxjs';
import { AppError } from '../common/errors';
import type { RequestWithContext } from '../common/request-context';
import { DB, type Db } from '../db/database';

export const IDEMPOTENT = 'td:idempotent';
/** Requires an Idempotency-Key header; replays return the original response. */
export const Idempotent = () => SetMetadata(IDEMPOTENT, true);

/**
 * Implements docs/architecture/08-api-and-flows.md §1 (Idempotency):
 * - key scoped to the user (or IP for anonymous calls)
 * - same key + same request → stored response replayed
 * - same key + different request → 422 IDEMPOTENCY_MISMATCH
 * - concurrent duplicate while the first is running → 409 IDEMPOTENCY_IN_PROGRESS
 * - failures release the key so the client can retry
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DB) private readonly db: Db,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const enabled = this.reflector.getAllAndOverride<boolean>(IDEMPOTENT, [context.getHandler(), context.getClass()]);
    if (!enabled) return next.handle();

    const req = context.switchToHttp().getRequest<RequestWithContext>();
    const res = context.switchToHttp().getResponse<Response>();
    const key = req.header('idempotency-key');
    if (!key || !/^[\w.:-]{8,128}$/.test(key)) {
      return throwError(() => new AppError('IDEMPOTENCY_KEY_REQUIRED', 400, 'A valid Idempotency-Key header is required'));
    }
    const scope = req.actor ? `user:${req.actor.userId}` : `ip:${req.ip}`;
    const requestHash = createHash('sha256')
      .update(`${req.method} ${req.route?.path ?? req.path}\n${JSON.stringify(req.body ?? {})}`)
      .digest('hex');

    return from(this.claim(scope, key, requestHash)).pipe(
      switchMap((claim) => {
        if (claim.kind === 'replay') {
          res.status(claim.status);
          res.setHeader('Idempotent-Replayed', 'true');
          return of(claim.body);
        }
        return next.handle().pipe(
          switchMap((body) => from(this.complete(claim.id, res.statusCode, body)).pipe(switchMap(() => of(body)))),
          catchError((err) => from(this.release(claim.id)).pipe(switchMap(() => throwError(() => err)))),
        );
      }),
    );
  }

  private async claim(
    scope: string,
    key: string,
    requestHash: string,
  ): Promise<{ kind: 'new'; id: string } | { kind: 'replay'; status: number; body: unknown }> {
    const inserted = await this.db
      .insertInto('platform.idempotency_keys')
      .values({ scope, key, request_hash: requestHash })
      .onConflict((oc) => oc.columns(['scope', 'key']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (inserted) return { kind: 'new', id: inserted.id };

    const existing = await this.db
      .selectFrom('platform.idempotency_keys')
      .select(['request_hash', 'state', 'response_status', 'response_body'])
      .where('scope', '=', scope)
      .where('key', '=', key)
      .executeTakeFirstOrThrow();
    if (existing.request_hash !== requestHash) {
      throw new AppError('IDEMPOTENCY_MISMATCH', 422, 'Idempotency-Key was already used for a different request');
    }
    if (existing.state !== 'completed') {
      throw new AppError('IDEMPOTENCY_IN_PROGRESS', 409, 'The original request with this Idempotency-Key is still being processed');
    }
    return { kind: 'replay', status: existing.response_status ?? 200, body: existing.response_body };
  }

  private async complete(id: string, status: number, body: unknown): Promise<void> {
    await this.db
      .updateTable('platform.idempotency_keys')
      .set({ state: 'completed', response_status: status, response_body: JSON.stringify(body ?? null) })
      .where('id', '=', id)
      .execute();
  }

  private async release(id: string): Promise<void> {
    await this.db.deleteFrom('platform.idempotency_keys').where('id', '=', id).execute();
  }
}
