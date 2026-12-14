import { DEALER_TRIAL_POLICY, dealerIneligibility, dealerTrialActive, type DealerFacts } from '@trust-drive/domain';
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
      'd.buying_limit_multiplier',
      'd.trial_ends_at',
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
      trialEndsAt: r.trial_ends_at,
    };
    // Free trial: a small buying limit without a deposit (DEALER_TRIAL_POLICY).
    const trialLimitPaise = dealerTrialActive(facts) ? DEALER_TRIAL_POLICY.buyingLimitPaise : 0;
    return { orgId: r.organisation_id, partyId: r.party_id, owedPaise: Number(r.owed), multiplier: r.buying_limit_multiplier, trialLimitPaise, facts };
  });
}

/** Dealers who may be invited to an auction in this city (null = pan-India), with the facts that made them eligible. */
export async function eligibleDealers(db: DbOrTrx, cityId: string | null) {
  const all = await dealerFacts(db);
  return all.filter((d) => dealerIneligibility(d.facts, cityId).length === 0);
}

/**
 * What each dealer is already committed to, outside `excludeAuctionId`: their leading bids on open auctions (a sealed
 * bid always counts, so nothing about rivals can be inferred) plus cars they won and have not paid for yet. Derived
 * from the bids and results themselves, never from a counter.
 */
export async function dealerExposures(db: DbOrTrx, orgIds: string[], excludeAuctionId: string | null): Promise<Map<string, number>> {
  const out = new Map<string, number>(orgIds.map((id) => [id, 0]));
  if (!orgIds.length) return out;
  const res = await sql<{ org: string; n: string }>`
    select x.org, sum(x.amt)::bigint as n from (
      select b.dealer_org_id as org, b.amount_paise as amt
        from auction.bids b join auction.auctions a on a.id = b.auction_id
       where b.dealer_org_id in (${sql.join(orgIds)}) and b.status = 'active'
         and a.status in ('scheduled', 'live', 'closed', 'awaiting_seller', 'negotiation')
         and (${excludeAuctionId}::uuid is null or a.id <> ${excludeAuctionId}::uuid)
         and (a.format = 'sealed' or not exists (select 1 from auction.bids o where o.auction_id = a.id and o.status = 'active' and o.amount_paise > b.amount_paise))
      union all
      select r.dealer_org_id as org, coalesce(pw.final_price_paise, r.amount_paise) as amt
        from auction.auction_results r left join auction.post_win pw on pw.result_id = r.id
       where r.dealer_org_id in (${sql.join(orgIds)}) and r.status = 'awarded'
         and coalesce(pw.status, 'awarded') not in ('paid', 'delivered', 'completed', 'defaulted', 'cancelled')
         and (${excludeAuctionId}::uuid is null or r.auction_id <> ${excludeAuctionId}::uuid)
    ) x group by x.org`.execute(db);
  for (const r of res.rows) out.set(r.org, Number(r.n));
  return out;
}
