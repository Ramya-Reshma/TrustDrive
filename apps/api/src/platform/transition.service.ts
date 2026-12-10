import { Injectable } from '@nestjs/common';
import { findTransition, type StateMachine } from '@trust-drive/domain';
import { sql } from 'kysely';
import type { Trx } from '../db/database';
import { Errors } from '../common/errors';
import { notifyAuction } from './auction-notify';

export interface TransitionRequest<S extends string, E extends string> {
  machine: StateMachine<S, E>;
  /** Schema-qualified table, e.g. ['acquisition', 'acquisition_cases']. Must have id, status, version. */
  table: [schema: string, table: string];
  id: string;
  event: E;
  actorUserId: string | null;
  /** Optimistic concurrency: fail with 409 if the row's version differs. */
  expectedVersion?: number;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  /** Extra column assignments applied in the same UPDATE (trusted, code-defined values only). */
  set?: Record<string, unknown>;
}

export interface TransitionResult<S extends string> {
  from: S;
  to: S;
  version: number;
}

/**
 * The single path for status changes: lock row → validate event against the machine →
 * check version → update status/version (+extra columns) → record status_transitions.
 * Must run inside a transaction; callers add outbox events/audit in the same transaction.
 */
@Injectable()
export class TransitionService {
  async apply<S extends string, E extends string>(trx: Trx, req: TransitionRequest<S, E>): Promise<TransitionResult<S>> {
    const [schema, table] = req.table;
    const tableRef = sql.id(schema, table);
    const locked = await sql<{ status: S; version: number }>`
      select status, version from ${tableRef} where id = ${req.id} for update`.execute(trx);
    const row = locked.rows[0];
    if (!row) throw Errors.notFound(req.machine.name);
    if (req.expectedVersion !== undefined && row.version !== req.expectedVersion) throw Errors.versionConflict(row.version);

    const t = findTransition(req.machine, row.status, req.event);
    if (!t) throw Errors.invalidTransition(row.status, req.event);

    const assignments = [sql`status = ${t.to}`, sql`version = version + 1`];
    for (const [col, value] of Object.entries(req.set ?? {})) {
      assignments.push(sql`${sql.id(col)} = ${value}`);
    }
    const updated = await sql<{ version: number }>`
      update ${tableRef} set ${sql.join(assignments, sql`, `)} where id = ${req.id} returning version`.execute(trx);

    await trx
      .insertInto('platform.status_transitions')
      .values({
        entity_type: req.machine.name,
        entity_id: req.id,
        from_status: row.status,
        to_status: t.to,
        event: req.event,
        actor_user_id: req.actorUserId,
        reason: req.reason ?? null,
        metadata: req.metadata ? JSON.stringify(req.metadata) : null,
        // Wall-clock time, not the transaction's start: several changes in one transaction (approve, then publish)
        // keep their order in the history.
        occurred_at: sql<Date>`clock_timestamp()`,
      })
      .execute();

    // Every auction status change reaches live viewers (SSE) once this transaction commits.
    if (req.machine.name === 'auction') await notifyAuction(trx, req.id, ['status']);

    return { from: row.status, to: t.to, version: updated.rows[0]!.version };
  }

  /** Records the creation of an aggregate in its initial state (from_status = null). */
  async recordInitial(trx: Trx, entityType: string, id: string, status: string, actorUserId: string | null): Promise<void> {
    await trx
      .insertInto('platform.status_transitions')
      .values({ entity_type: entityType, entity_id: id, from_status: null, to_status: status, event: 'create', actor_user_id: actorUserId, reason: null, metadata: null, occurred_at: sql<Date>`clock_timestamp()` })
      .execute();
  }
}
