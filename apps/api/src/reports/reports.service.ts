import { Inject, Injectable } from '@nestjs/common';
import type { DealerPerformanceRow, ReportSummary, StockAgeingRow, TrialBalanceRow, VehicleMarginRow } from '@trust-drive/contracts';
import { sql } from 'kysely';
import { Errors } from '../common/errors';
import { DB, type Db } from '../db/database';
import { dealerFacts } from '../dealer/eligibility';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';

const IST = '+05:30';
/** [from 00:00 IST, to + 1 day 00:00 IST) */
function range(from: string, to: string) {
  const start = new Date(`${from}T00:00:00${IST}`);
  const end = new Date(new Date(`${to}T00:00:00${IST}`).getTime() + 86_400_000);
  return { start, end };
}
const n = (v: unknown) => Number(v ?? 0);

/**
 * Management reporting (roadmap Phase 7 "insight"). Everything is computed from operational tables and the
 * ledger at query time, so numbers always agree with the books. Money figures come from journal lines only.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
  ) {}

  private require(actor: Actor) {
    if (!this.authz.hasAnywhere(actor, 'reports.read')) throw Errors.forbidden();
  }

  async summary(actor: Actor, from: string, to: string): Promise<ReportSummary> {
    this.require(actor);
    const { start, end } = range(from, to);
    const [funnel, routes, income, costs, retail, auctionSales, tradeSales, ownerSales, auctions, stock] = await Promise.all([
      sql<{ leads: number; inspected: number; valued: number; routed: number; completed: number }>`
        select
          (select count(*) from acquisition.acquisition_cases where created_at >= ${start} and created_at < ${end})::int as leads,
          (select count(distinct case_id) from inspection.inspection_reports where case_id is not null and generated_at >= ${start} and generated_at < ${end})::int as inspected,
          (select count(distinct case_id) from acquisition.valuations where created_at >= ${start} and created_at < ${end})::int as valued,
          (select count(*) from acquisition.route_decisions where decided_at >= ${start} and decided_at < ${end})::int as routed,
          (select count(*) from acquisition.acquisition_cases where status = 'completed' and closed_at >= ${start} and closed_at < ${end})::int as completed`.execute(this.db),
      sql<{ route: string; decided: number; succeeded: number; failed: number }>`
        select route,
               count(*) filter (where decided_at >= ${start} and decided_at < ${end})::int as decided,
               count(*) filter (where status = 'succeeded' and ended_at >= ${start} and ended_at < ${end})::int as succeeded,
               count(*) filter (where status in ('failed', 'withdrawn') and ended_at >= ${start} and ended_at < ${end})::int as failed
        from acquisition.route_decisions group by route order by route`.execute(this.db),
      sql<{ code: string; name: string; amount: string }>`
        select a.code, a.name, sum(l.credit_paise - l.debit_paise)::text as amount
        from finance.journal_lines l
        join finance.journal_entries e on e.id = l.entry_id
        join finance.ledger_accounts a on a.code = l.account_code
        where a.type = 'income' and e.fiscal_date between ${from}::date and ${to}::date
        group by a.code, a.name order by a.code`.execute(this.db),
      sql<{ cogs: string; direct: string }>`
        select coalesce(sum(case when l.account_code = '5100' then l.debit_paise - l.credit_paise end), 0)::text as cogs,
               coalesce(sum(case when l.account_code <> '5100' then l.debit_paise - l.credit_paise end), 0)::text as direct
        from finance.journal_lines l
        join finance.journal_entries e on e.id = l.entry_id
        join finance.ledger_accounts a on a.code = l.account_code
        where a.type = 'expense' and e.fiscal_date between ${from}::date and ${to}::date`.execute(this.db),
      sql<{ cars: number; value: string }>`
        select count(*)::int as cars, coalesce(sum(agreed_price_paise), 0)::text as value
        from commerce.sale_orders where status = 'delivered' and delivered_at >= ${start} and delivered_at < ${end}`.execute(this.db),
      sql<{ cars: number; value: string }>`
        select count(*)::int as cars, coalesce(sum(amount_paise), 0)::text as value
        from auction.auction_results where status = 'completed' and completed_at >= ${start} and completed_at < ${end}`.execute(this.db),
      sql<{ cars: number; value: string }>`
        select count(*)::int as cars, coalesce(sum(price_paise), 0)::text as value
        from listing.trade_purchases where status = 'completed' and completed_at >= ${start} and completed_at < ${end}`.execute(this.db),
      sql<{ cars: number; value: string }>`
        select count(*)::int as cars, coalesce(sum(sale_price_paise), 0)::text as value
        from listing.owner_sales where created_at >= ${start} and created_at < ${end}`.execute(this.db),
      sql<{ ended: number; sold: number; no_sale: number; avg_bidders: string }>`
        select count(*)::int as ended,
               count(*) filter (where a.status in ('awarded', 'completed'))::int as sold,
               count(*) filter (where a.status = 'no_sale')::int as no_sale,
               coalesce(avg((select count(distinct b.dealer_org_id) from auction.bids b where b.auction_id = a.id)), 0)::text as avg_bidders
        from auction.auctions a
        where a.end_at >= ${start} and a.end_at < ${end} and a.status not in ('draft', 'cancelled', 'scheduled', 'live')`.execute(this.db),
      sql<{ status: string; units: number }>`
        select status, count(*)::int as units from inventory.inventory_units group by status order by status`.execute(this.db),
    ]);
    const incomeRows = income.rows.map((r) => ({ code: r.code, name: r.name, amount_paise: n(r.amount) }));
    const cogs = n(costs.rows[0]?.cogs);
    const direct = n(costs.rows[0]?.direct);
    const a = auctions.rows[0]!;
    return {
      from,
      to,
      funnel: funnel.rows[0]!,
      routes: routes.rows,
      income: incomeRows,
      cost_of_sales_paise: cogs,
      direct_costs_paise: direct,
      contribution_paise: incomeRows.reduce((s, r) => s + r.amount_paise, 0) - cogs - direct,
      sales: [
        { channel: 'Retail (our stock)', cars: retail.rows[0]!.cars, value_paise: n(retail.rows[0]!.value) },
        { channel: 'Dealer auction', cars: auctionSales.rows[0]!.cars, value_paise: n(auctionSales.rows[0]!.value) },
        { channel: 'Trade marketplace', cars: tradeSales.rows[0]!.cars, value_paise: n(tradeSales.rows[0]!.value) },
        { channel: 'Owner listing', cars: ownerSales.rows[0]!.cars, value_paise: n(ownerSales.rows[0]!.value) },
      ],
      auctions: { ended: a.ended, sold: a.sold, no_sale: a.no_sale, avg_bidders: Math.round(n(a.avg_bidders) * 10) / 10 },
      stock: stock.rows,
    };
  }

  /**
   * Predicted vs realised result per car sold in the range (risk R2: track valuation accuracy).
   * Predicted margin = valuation retail − refurb − holding − agreed purchase price (direct purchases only).
   * Realised contribution = all income − cost of sale − direct costs tagged to the car in the ledger.
   */
  async vehicleMargins(actor: Actor, from: string, to: string): Promise<VehicleMarginRow[]> {
    this.require(actor);
    const { start, end } = range(from, to);
    const rows = await sql<{
      vehicle_id: string;
      sold_via: string;
      sold_at: Date;
      registration: string | null;
      title: string;
      acquired_at: Date | null;
      predicted: string | null;
      realized: string;
    }>`
      with sold as (
        select s.vehicle_id, 'Retail' as sold_via, s.delivered_at as sold_at from commerce.sale_orders s
          where s.status = 'delivered' and s.delivered_at >= ${start} and s.delivered_at < ${end}
        union all
        select a.vehicle_id, case when a.case_id is null then 'Auction (our stock)' else 'Auction (seller car)' end, r.completed_at
          from auction.auction_results r join auction.auctions a on a.id = r.auction_id
          where r.status = 'completed' and r.completed_at >= ${start} and r.completed_at < ${end}
        union all
        select l.vehicle_id, case when l.inventory_unit_id is null then 'Trade (seller car)' else 'Trade (our stock)' end, t.completed_at
          from listing.trade_purchases t join listing.listings l on l.id = t.listing_id
          where t.status = 'completed' and t.completed_at >= ${start} and t.completed_at < ${end}
        union all
        select l.vehicle_id, 'Owner listing', o.created_at
          from listing.owner_sales o join listing.listings l on l.id = o.listing_id
          where o.created_at >= ${start} and o.created_at < ${end}
      )
      select s.vehicle_id, s.sold_via, s.sold_at, v.registration_normalized as registration,
             trim(concat_ws(' ', v.mfg_year::text, mk.name, md.name)) as title,
             (select u.acquired_at from inventory.inventory_units u where u.vehicle_id = s.vehicle_id order by u.acquired_at desc limit 1) as acquired_at,
             (select (va.retail_estimate_paise - va.refurb_estimate_paise - va.holding_cost_paise - po.agreed_price_paise)::text
                from acquisition.purchase_orders po
                join acquisition.valuations va on va.case_id = po.case_id
                where po.vehicle_id = s.vehicle_id and po.status = 'completed'
                order by va.created_at desc limit 1) as predicted,
             coalesce((select sum(case when a.type = 'income' then l.credit_paise - l.debit_paise
                                       when a.type = 'expense' then -(l.debit_paise - l.credit_paise) else 0 end)
                       from finance.journal_lines l join finance.ledger_accounts a on a.code = l.account_code
                       where l.vehicle_id = s.vehicle_id), 0)::text as realized
      from sold s
      join vehicle.vehicles v on v.id = s.vehicle_id
      left join vehicle.makes mk on mk.id = v.make_id
      left join vehicle.models md on md.id = v.model_id
      order by s.sold_at desc
      limit 300`.execute(this.db);
    return rows.rows.map((r) => {
      const predicted = r.predicted === null ? null : n(r.predicted);
      const realized = n(r.realized);
      return {
        vehicle_id: r.vehicle_id,
        registration: r.registration,
        title: r.title || 'Car',
        sold_via: r.sold_via,
        sold_at: new Date(r.sold_at).toISOString(),
        days_in_stock: r.acquired_at ? Math.max(0, Math.round((new Date(r.sold_at).getTime() - new Date(r.acquired_at).getTime()) / 86_400_000)) : null,
        predicted_margin_paise: predicted,
        realized_contribution_paise: realized,
        variance_paise: predicted === null ? null : realized - predicted,
      };
    });
  }

  /** Unsold Trust Drive stock by age: the cars tying up capital. */
  async stockAgeing(actor: Actor): Promise<StockAgeingRow[]> {
    this.require(actor);
    const rows = await sql<{ unit_id: string; unit_number: string; registration: string | null; title: string; status: string; days: number; cost: string; price: string | null }>`
      select u.id as unit_id, u.unit_number, v.registration_normalized as registration,
             trim(concat_ws(' ', v.mfg_year::text, mk.name, md.name)) as title, u.status,
             floor(extract(epoch from (now() - u.acquired_at)) / 86400)::int as days,
             coalesce((select sum(l.debit_paise - l.credit_paise) from finance.journal_lines l
                       where l.vehicle_id = u.vehicle_id and l.account_code in ('1200', '1210')), 0)::text as cost,
             (select (select p.price_paise from listing.listing_prices p where p.listing_id = li.id order by p.effective_from desc limit 1)::text
                from listing.listings li where li.vehicle_id = u.vehicle_id and li.status in ('published', 'reserved')
                order by li.created_at desc limit 1) as price
      from inventory.inventory_units u
      join vehicle.vehicles v on v.id = u.vehicle_id
      left join vehicle.makes mk on mk.id = v.make_id
      left join vehicle.models md on md.id = v.model_id
      where u.status not in ('sold', 'closed')
      order by u.acquired_at`.execute(this.db);
    return rows.rows.map((r) => ({
      unit_id: r.unit_id,
      unit_number: r.unit_number,
      registration: r.registration,
      title: r.title || 'Car',
      status: r.status,
      days: r.days,
      bucket: r.days <= 30 ? '0-30' : r.days <= 60 ? '31-60' : r.days <= 90 ? '61-90' : '90+',
      cost_paise: n(r.cost),
      listed_price_paise: r.price === null ? null : n(r.price),
    }));
  }

  async dealerPerformance(actor: Actor): Promise<DealerPerformanceRow[]> {
    this.require(actor);
    const rows = await sql<{
      organisation_id: string;
      dealer: string;
      status: string;
      strikes: number;
      invited: number;
      bid_on: number;
      won: number;
      completed: number;
      trade_bought: number;
      billed: string;
    }>`
      select o.id as organisation_id, coalesce(o.trade_name, o.legal_name) as dealer, d.status, d.strikes,
             (select count(*) from auction.auction_invitations i where i.dealer_org_id = o.id)::int as invited,
             (select count(distinct b.auction_id) from auction.bids b where b.dealer_org_id = o.id)::int as bid_on,
             (select count(*) from auction.auction_results r where r.dealer_org_id = o.id and r.status <> 'defaulted')::int as won,
             (select count(*) from auction.auction_results r where r.dealer_org_id = o.id and r.status = 'completed')::int as completed,
             (select count(*) from listing.trade_purchases t where t.dealer_org_id = o.id and t.status = 'completed')::int as trade_bought,
             coalesce((select sum(cp.commission_paise) from finance.commission_postings cp
                       join identity.parties p on p.id = cp.payer_party_id where p.organisation_id = o.id), 0)::text as billed
      from identity.organisations o
      join identity.dealer_profiles d on d.organisation_id = o.id
      order by dealer`.execute(this.db);
    const facts = await dealerFacts(this.db);
    return rows.rows.map((r) => ({
      organisation_id: r.organisation_id,
      dealer: r.dealer,
      status: r.status,
      invited: r.invited,
      bid_on: r.bid_on,
      won: r.won,
      completed: r.completed,
      trade_bought: r.trade_bought,
      strikes: r.strikes,
      fees_billed_paise: n(r.billed),
      owed_paise: facts.find((f) => f.orgId === r.organisation_id)?.owedPaise ?? 0,
    }));
  }

  // ---------------------------------------------------------------- accounting export (for the CA)
  async trialBalance(actor: Actor, asOf: string): Promise<{ rows: TrialBalanceRow[]; total_debit_paise: number; total_credit_paise: number }> {
    if (!this.authz.hasAnywhere(actor, 'finance.ledger.read')) throw Errors.forbidden();
    const r = await sql<{ code: string; name: string; type: string; normal_side: string; debit: string; credit: string }>`
      select a.code, a.name, a.type, a.normal_side,
             coalesce(sum(l.debit_paise), 0)::text as debit, coalesce(sum(l.credit_paise), 0)::text as credit
      from finance.ledger_accounts a
      left join finance.journal_lines l on l.account_code = a.code
        and l.entry_id in (select e.id from finance.journal_entries e where e.fiscal_date <= ${asOf}::date)
      group by a.code, a.name, a.type, a.normal_side
      having coalesce(sum(l.debit_paise), 0) <> 0 or coalesce(sum(l.credit_paise), 0) <> 0
      order by a.code`.execute(this.db);
    const rows = r.rows.map((x) => {
      const d = n(x.debit);
      const c = n(x.credit);
      return { code: x.code, name: x.name, type: x.type, debit_paise: d, credit_paise: c, balance_paise: x.normal_side === 'debit' ? d - c : c - d };
    });
    return { rows, total_debit_paise: rows.reduce((s, x) => s + x.debit_paise, 0), total_credit_paise: rows.reduce((s, x) => s + x.credit_paise, 0) };
  }

  async trialBalanceCsv(actor: Actor, asOf: string): Promise<string> {
    const tb = await this.trialBalance(actor, asOf);
    const lines = [['Account code', 'Account', 'Type', 'Debit (INR)', 'Credit (INR)', 'Balance (INR)']];
    for (const r of tb.rows) lines.push([r.code, r.name, r.type, rupees(r.debit_paise), rupees(r.credit_paise), rupees(r.balance_paise)]);
    lines.push(['', 'Total', '', rupees(tb.total_debit_paise), rupees(tb.total_credit_paise), '']);
    return toCsv(lines);
  }

  async journalCsv(actor: Actor, from: string, to: string): Promise<string> {
    if (!this.authz.hasAnywhere(actor, 'finance.ledger.read')) throw Errors.forbidden();
    const r = await sql<{
      entry_number: string;
      fiscal_date: string;
      entry_type: string;
      description: string;
      account_code: string;
      account: string;
      debit: string;
      credit: string;
      party: string | null;
      registration: string | null;
      memo: string | null;
      reverses: string | null;
    }>`
      select e.entry_number, to_char(e.fiscal_date, 'YYYY-MM-DD') as fiscal_date, e.entry_type, e.description, l.account_code, a.name as account,
             l.debit_paise::text as debit, l.credit_paise::text as credit,
             coalesce(p.display_name, o.trade_name, o.legal_name) as party, v.registration_normalized as registration, l.memo,
             (select r.entry_number from finance.journal_entries r where r.id = e.reverses_entry_id) as reverses
      from finance.journal_lines l
      join finance.journal_entries e on e.id = l.entry_id
      join finance.ledger_accounts a on a.code = l.account_code
      left join identity.parties p on p.id = l.party_id
      left join identity.organisations o on o.id = p.organisation_id
      left join vehicle.vehicles v on v.id = l.vehicle_id
      where e.fiscal_date between ${from}::date and ${to}::date
      order by e.fiscal_date, e.entry_number, l.debit_paise desc`.execute(this.db);
    const lines = [['Date', 'Entry', 'Type', 'Narration', 'Account code', 'Account', 'Debit (INR)', 'Credit (INR)', 'Party', 'Vehicle', 'Memo', 'Reverses']];
    for (const x of r.rows) {
      lines.push([
        x.fiscal_date,
        x.entry_number,
        x.entry_type,
        x.description,
        x.account_code,
        x.account,
        rupees(n(x.debit)),
        rupees(n(x.credit)),
        x.party ?? '',
        x.registration ?? '',
        x.memo ?? '',
        x.reverses ?? '',
      ]);
    }
    return toCsv(lines);
  }
}

function rupees(paise: number): string {
  return (paise / 100).toFixed(2);
}

/** RFC 4180 CSV; cells starting with = + - @ are prefixed so spreadsheets don't run them as formulas. */
export function toCsv(rows: string[][]): string {
  const cell = (v: string) => {
    let s = v;
    if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
