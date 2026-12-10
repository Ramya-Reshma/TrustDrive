import { dealerIneligibility, type DealerFacts } from '@trust-drive/domain';
import { sql } from 'kysely';
import type { DbOrTrx } from '../db/database';

/**
 * Ledger-derived dealer facts. The security deposit held is the balance of account 2400 for the
 * dealer's party; commission/vehicle money owed is the balance of 1310. No separate counters to drift.
 */
export async function dealerFacts(db: DbOrTrx, orgIds?: string[]) {
  let q = db
    .selectFrom('identity.dealer_profiles as d')
    .innerJoin('identity.parties as p', 'p.organisation_id', 'd.organisation_id')
    .select([
      'd.organisation_id',
      'd.status',
      'd.deposit_required_paise',
      'd.operating_city_ids',
      'p.id as party_id',
      sql<number>`coalesce((select sum(l.credit_paise - l.debit_paise) from finance.journal_lines l where l.party_id = p.id and l.account_code = '2400'), 0)::bigint`.as('deposit_held'),
      sql<number>`coalesce((select sum(l.debit_paise - l.credit_paise) from finance.journal_lines l where l.party_id = p.id and l.account_code = '1310'), 0)::bigint`.as('owed'),
      sql<number>`(select count(*) from auction.auction_results r where r.dealer_org_id = d.organisation_id and r.status = 'awarded')::int`.as('open_awards'),
      sql<number>`(select count(*) from finance.invoices i where i.party_id = p.id and i.status = 'issued' and i.due_at < now())::int`.as('overdue_invoices'),
    ]);
  if (orgIds) {
    if (!orgIds.length) return [];
    q = q.where('d.organisation_id', 'in', orgIds);
  }
  const rows = await q.execute();
  return rows.map((r) => {
    const facts: DealerFacts = {
      status: r.status,
      depositHeldPaise: Number(r.deposit_held),
      depositRequiredPaise: Number(r.deposit_required_paise),
      operatingCityIds: r.operating_city_ids,
      openAwards: Number(r.open_awards),
      overdueInvoices: Number(r.overdue_invoices),
    };
    return { orgId: r.organisation_id, partyId: r.party_id, owedPaise: Number(r.owed), facts };
  });
}

/** Dealers who may be invited to an auction in this city (null = pan-India), with the facts that made them eligible. */
export async function eligibleDealers(db: DbOrTrx, cityId: string | null) {
  const all = await dealerFacts(db);
  return all.filter((d) => dealerIneligibility(d.facts, cityId).length === 0);
}
