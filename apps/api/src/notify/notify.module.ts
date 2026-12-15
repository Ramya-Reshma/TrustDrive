import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { DB, type Db, type DbOrTrx } from '../db/database';
import { createMessageChannel, DeadPushToken, MESSAGE_CHANNEL, Undeliverable, type MessageChannel } from './channels';

export interface NotificationRequest {
  /** Prevents duplicates when an outbox event is re-delivered, e.g. `case.created:<caseId>:seller`. */
  dedupeKey: string;
  templateCode: string;
  channel: 'sms' | 'whatsapp' | 'push' | 'email';
  recipientUserId: string | null;
  /** A phone number or an email address; for push, the id of the phone in identity.user_devices. */
  to: string;
  payload: Record<string, unknown>;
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
    if (this.channel.ready && !this.channel.ready(n.channel)) return;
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
      const rows = await sql<{ id: string; channel: string; to_address: string; template_code: string; payload: Record<string, unknown>; attempts: number; recipient_user_id: string | null }>`
        select id, channel, to_address, template_code, payload, attempts, recipient_user_id from notify.notifications
        where status = 'queued' and attempts < ${maxAttempts}
        order by (channel = 'push') desc, created_at limit ${limit} for update skip locked`.execute(trx);
      for (const n of rows.rows) {
        try {
          const to = n.channel === 'push' ? await this.phoneOf(trx, n.to_address, n.recipient_user_id) : n.to_address;
          const { providerMessageId } = await this.channel.send({ channel: n.channel, to, templateCode: n.template_code, payload: n.payload });
          await trx
            .updateTable('notify.notifications')
            .set({ status: 'sent', provider_message_id: providerMessageId || null, sent_at: sql`now()`, attempts: n.attempts + 1 })
            .where('id', '=', n.id)
            .execute();
        } catch (err) {
          const attempts = n.attempts + 1;
          const hopeless = err instanceof Undeliverable;
          if (err instanceof DeadPushToken) await trx.deleteFrom('identity.user_devices').where('id', '=', n.to_address).execute();
          await trx
            .updateTable('notify.notifications')
            .set({ attempts, last_error: (err as Error).message.slice(0, 1000), status: hopeless || attempts >= maxAttempts ? 'failed' : 'queued' })
            .where('id', '=', n.id)
            .execute();
        }
      }
      return rows.rows.length;
    });
  }

  /** The phone is read when the alert is sent: signed out, or another person on it by then, and it gets nothing. */
  private async phoneOf(trx: DbOrTrx, deviceId: string, userId: string | null): Promise<string> {
    // Messages to inspectors are addressed to a phone number; their app has no alerts yet, it looks for new jobs itself.
    if (!userId || !/^[0-9a-f-]{36}$/i.test(deviceId)) throw new Undeliverable('No phone registered for alerts');
    const d = await signedInPhones(trx).where('d.id', '=', deviceId).where('d.user_id', '=', userId).select('d.push_token').executeTakeFirst();
    if (!d) throw new Undeliverable('Signed out on this phone');
    return d.push_token;
  }
}

/** Phones whose sign-in still holds. */
export const signedInPhones = (db: DbOrTrx) =>
  db
    .selectFrom('identity.user_devices as d')
    .innerJoin('identity.sessions as s', 's.id', 'd.session_id')
    .where('s.revoked_at', 'is', null)
    .where('s.expires_at', '>', sql<Date>`now()`)
    .where(sql<boolean>`(s.idle_timeout_s is null or s.last_seen_at + make_interval(secs => s.idle_timeout_s) > now())`);

@Global()
@Module({
  providers: [{ provide: MESSAGE_CHANNEL, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createMessageChannel(cfg) }, NotifyService],
  exports: [NotifyService, MESSAGE_CHANNEL],
})
export class NotifyModule {}
