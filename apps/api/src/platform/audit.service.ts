import { Injectable } from '@nestjs/common';
import type { DbOrTrx } from '../db/database';
import type { RequestMeta } from '../common/request-context';

export interface AuditEntry {
  actorUserId: string | null;
  actorType?: 'user' | 'system' | 'webhook';
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  meta?: RequestMeta;
}

/** Append-only business audit trail (platform.audit_log). Always write inside the same transaction as the change. */
@Injectable()
export class AuditService {
  async record(db: DbOrTrx, e: AuditEntry): Promise<void> {
    await db
      .insertInto('platform.audit_log')
      .values({
        actor_user_id: e.actorUserId,
        actor_type: e.actorType ?? (e.actorUserId ? 'user' : 'system'),
        action: e.action,
        entity_type: e.entityType,
        entity_id: e.entityId ?? null,
        before: e.before === undefined ? null : JSON.stringify(e.before),
        after: e.after === undefined ? null : JSON.stringify(e.after),
        ip: e.meta?.ip ?? null,
        user_agent: e.meta?.userAgent?.slice(0, 500) ?? null,
        request_id: e.meta?.requestId ?? null,
      })
      .execute();
  }
}
