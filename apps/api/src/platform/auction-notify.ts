import { sql } from 'kysely';
import type { DbOrTrx } from '../db/database';

export const AUCTION_EVENTS_CHANNEL = 'auction_events';
export type AuctionNoticeKind = 'bid' | 'extended' | 'status';

/**
 * Publishes "something changed on this auction" through PostgreSQL NOTIFY. Call it inside the transaction that made the
 * change: NOTIFY is delivered only when that transaction commits (and never if it rolls back), and it reaches every API
 * instance listening on the channel. The payload carries no names and no amounts: each instance builds what each
 * subscriber may see itself.
 */
export async function notifyAuction(db: DbOrTrx, auctionId: string, kinds: AuctionNoticeKind[], bidIds?: string[]): Promise<void> {
  const payload = { auction_id: auctionId, kinds, ...(bidIds?.length ? { bid_ids: bidIds.slice(0, 20) } : {}) };
  await sql`select pg_notify(${AUCTION_EVENTS_CHANNEL}, ${JSON.stringify(payload)})`.execute(db);
}
