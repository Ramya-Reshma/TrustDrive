import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { maskPhone } from '@trust-drive/domain';
import { sql } from 'kysely';
import { DB, type Db, type DbOrTrx } from '../db/database';

export interface NotificationRequest {
  /** Prevents duplicates when an outbox event is re-delivered, e.g. `case.created:<caseId>:seller`. */
  dedupeKey: string;
  templateCode: string;
  channel: 'sms' | 'whatsapp' | 'push' | 'email';
  recipientUserId: string | null;
  to: string;
  payload: Record<string, unknown>;
}

export interface MessageChannel {
  send(n: { channel: string; to: string; templateCode: string; payload: Record<string, unknown> }): Promise<{ providerMessageId: string }>;
}
export const MESSAGE_CHANNEL = Symbol('MESSAGE_CHANNEL');

/** Development channel: logs messages. Real WhatsApp/SMS/push adapters plug in behind the same port. */
export class ConsoleChannel implements MessageChannel {
  private readonly logger = new Logger('Notify(console)');
  async send(n: { channel: string; to: string; templateCode: string; payload: Record<string, unknown> }) {
    this.logger.log(`[${n.channel}] ${n.templateCode} → ${maskPhone(n.to)} ${JSON.stringify(n.payload)}`);
    return { providerMessageId: `console-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
  }
}

/**
 * Two steps: `enqueue` writes a notification row (idempotent via dedupe_key, usually inside the
 * caller's transaction); `deliver` sends queued rows (worker, with retries).
 */
@Injectable()
export class NotifyService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MESSAGE_CHANNEL) private readonly channel: MessageChannel,
  ) {}

  async enqueue(db: DbOrTrx, n: NotificationRequest): Promise<void> {
    await db
      .insertInto('notify.notifications')
      .values({
        dedupe_key: n.dedupeKey,
        template_code: n.templateCode,
        channel: n.channel,
        recipient_user_id: n.recipientUserId,
        to_address: n.to,
        payload: JSON.stringify(n.payload),
      })
      .onConflict((oc) => oc.column('dedupe_key').doNothing())
      .execute();
  }

  /** Sends up to `limit` queued notifications. Returns how many were attempted. */
  async deliverQueued(limit = 20, maxAttempts = 5): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const rows = await sql<{ id: string; channel: string; to_address: string; template_code: string; payload: Record<string, unknown>; attempts: number }>`
        select id, channel, to_address, template_code, payload, attempts from notify.notifications
        where status = 'queued' and attempts < ${maxAttempts}
        order by created_at limit ${limit} for update skip locked`.execute(trx);
      for (const n of rows.rows) {
        try {
          const { providerMessageId } = await this.channel.send({ channel: n.channel, to: n.to_address, templateCode: n.template_code, payload: n.payload });
          await trx
            .updateTable('notify.notifications')
            .set({ status: 'sent', provider_message_id: providerMessageId, sent_at: sql`now()`, attempts: n.attempts + 1 })
            .where('id', '=', n.id)
            .execute();
        } catch (err) {
          const attempts = n.attempts + 1;
          await trx
            .updateTable('notify.notifications')
            .set({ attempts, last_error: (err as Error).message.slice(0, 1000), status: attempts >= maxAttempts ? 'failed' : 'queued' })
            .where('id', '=', n.id)
            .execute();
        }
      }
      return rows.rows.length;
    });
  }
}

@Global()
@Module({
  providers: [{ provide: MESSAGE_CHANNEL, useFactory: () => new ConsoleChannel() }, NotifyService],
  exports: [NotifyService, MESSAGE_CHANNEL],
})
export class NotifyModule {}
