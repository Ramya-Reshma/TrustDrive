import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, DbOrTrx } from '../db/database';

export interface DomainEvent<P = Record<string, unknown>> {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: P;
}

export interface OutboxRecord {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  attempts: number;
}

export type OutboxHandler = (event: OutboxRecord) => Promise<void>;

/**
 * Transactional outbox. `add` must be called inside the same transaction as the business change,
 * so an event exists if and only if the change committed. The worker dispatches events to handlers
 * at-least-once: handlers must be idempotent.
 */
@Injectable()
export class OutboxService {
  private readonly logger = new Logger('Outbox');
  private readonly handlers = new Map<string, OutboxHandler[]>();

  async add(trx: DbOrTrx, e: DomainEvent): Promise<void> {
    await trx
      .insertInto('platform.outbox_events')
      .values({
        aggregate_type: e.aggregateType,
        aggregate_id: e.aggregateId,
        event_type: e.eventType,
        payload: JSON.stringify(e.payload),
      })
      .execute();
  }

  on(eventType: string, handler: OutboxHandler): void {
    const list = this.handlers.get(eventType) ?? [];
    list.push(handler);
    this.handlers.set(eventType, list);
  }

  /**
   * Dispatches one batch. Rows are claimed with FOR UPDATE SKIP LOCKED so several workers can run.
   * Returns the number of events processed (successfully or not).
   */
  async dispatchBatch(db: Db, batchSize = 50): Promise<number> {
    return db.transaction().execute(async (trx) => {
      const rows = await sql<OutboxRecord>`
        select id, aggregate_type, aggregate_id, event_type, payload, attempts
        from platform.outbox_events
        where dispatched_at is null and next_attempt_at <= now()
        order by occurred_at
        limit ${batchSize}
        for update skip locked`.execute(trx);
      for (const event of rows.rows) {
        try {
          for (const handler of this.handlers.get(event.event_type) ?? []) await handler(event);
          await trx.updateTable('platform.outbox_events').set({ dispatched_at: new Date() }).where('id', '=', event.id).execute();
        } catch (err) {
          const attempts = event.attempts + 1;
          const backoffSeconds = Math.min(3600, 2 ** attempts * 5);
          this.logger.warn(`Event ${event.event_type} ${event.id} failed (attempt ${attempts}): ${(err as Error).message}`);
          await trx
            .updateTable('platform.outbox_events')
            .set({
              attempts,
              last_error: (err as Error).message.slice(0, 2000),
              next_attempt_at: sql`now() + make_interval(secs => ${backoffSeconds})`,
            })
            .where('id', '=', event.id)
            .execute();
        }
      }
      return rows.rows.length;
    });
  }
}
