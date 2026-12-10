import { sql } from 'kysely';
import type { Db } from '../db/database';
import type { AuditService } from '../platform/audit.service';
import type { OutboxService } from '../platform/outbox.service';
import type { LedgerService } from './ledger.service';

/**
 * Records a captured gateway payment for a dealer's deposit top-up exactly once (checkout callback, signed webhook or
 * reconciliation can all arrive, in any order): Dr 1100 clearing / Cr 2400 dealer deposits, in the dealer's party.
 * Returns whether this call did the capture.
 */
export async function captureDepositTopUp(
  deps: { db: Db; ledger: LedgerService; audit: AuditService; outbox: OutboxService },
  topupId: string,
  providerPaymentId: string,
  source: 'checkout' | 'webhook' | 'reconciliation',
): Promise<boolean> {
  return deps.db.transaction().execute(async (trx) => {
    const t = await trx.selectFrom('finance.deposit_topups').selectAll().where('id', '=', topupId).forUpdate().executeTakeFirst();
    if (!t || t.status === 'captured') return false;
    const party = await trx.selectFrom('identity.parties').select('id').where('organisation_id', '=', t.organisation_id).executeTakeFirstOrThrow();
    const entryId = await deps.ledger.post(trx, {
      entryType: 'dealer_deposit',
      sourceType: 'deposit_topup',
      sourceId: t.id,
      idempotencyKey: `deposit.topup:${t.id}`,
      description: `${t.topup_number}: dealer deposit top-up via ${t.provider}`,
      postedBy: null,
      lines: [
        { account: '1100', debit: Number(t.amount_paise), partyId: party.id, memo: `Gateway payment ${providerPaymentId}` },
        { account: '2400', credit: Number(t.amount_paise), partyId: party.id },
      ],
    });
    await trx
      .updateTable('finance.deposit_topups')
      .set({ status: 'captured', provider_payment_id: providerPaymentId, captured_at: sql<Date>`now()`, journal_entry_id: entryId, version: sql`version + 1` })
      .where('id', '=', t.id)
      .execute();
    await deps.outbox.add(trx, { aggregateType: 'dealer', aggregateId: t.organisation_id, eventType: 'dealer.deposit_topped_up', payload: { organisation_id: t.organisation_id, topup_id: t.id, amount_paise: Number(t.amount_paise) } });
    await deps.audit.record(trx, { actorUserId: null, actorType: source === 'webhook' ? 'webhook' : 'system', action: 'dealer.deposit_topped_up', entityType: 'dealer', entityId: t.organisation_id, after: { topup_id: t.id, amount_paise: Number(t.amount_paise), source } });
    return true;
  });
}
