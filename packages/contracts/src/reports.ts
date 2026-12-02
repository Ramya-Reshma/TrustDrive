/** Phase 7 contracts: management reports, accounting export, inspector auto-assignment. */
import { z } from 'zod';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const reportRangeQuery = z
  .object({ from: isoDate, to: isoDate })
  .refine((q) => q.from <= q.to, 'from must be on or before to');
export const asOfQuery = z.object({ as_of: isoDate });

export interface ReportSummary {
  from: string;
  to: string;
  funnel: { leads: number; inspected: number; valued: number; routed: number; completed: number };
  routes: { route: string; decided: number; succeeded: number; failed: number }[];
  income: { code: string; name: string; amount_paise: number }[];
  cost_of_sales_paise: number;
  direct_costs_paise: number;
  contribution_paise: number;
  sales: { channel: string; cars: number; value_paise: number }[];
  auctions: { ended: number; sold: number; no_sale: number; avg_bidders: number };
  stock: { status: string; units: number }[];
}

export interface VehicleMarginRow {
  vehicle_id: string;
  registration: string | null;
  title: string;
  sold_via: string;
  sold_at: string;
  days_in_stock: number | null;
  predicted_margin_paise: number | null;
  realized_contribution_paise: number;
  variance_paise: number | null;
}

export interface StockAgeingRow {
  unit_id: string;
  unit_number: string;
  registration: string | null;
  title: string;
  status: string;
  days: number;
  bucket: '0-30' | '31-60' | '61-90' | '90+';
  cost_paise: number;
  listed_price_paise: number | null;
}

export interface DealerPerformanceRow {
  organisation_id: string;
  dealer: string;
  status: string;
  invited: number;
  bid_on: number;
  won: number;
  completed: number;
  trade_bought: number;
  strikes: number;
  fees_billed_paise: number;
  owed_paise: number;
}

export interface TrialBalanceRow {
  code: string;
  name: string;
  type: string;
  debit_paise: number;
  credit_paise: number;
  balance_paise: number;
}

export interface AutoAssignResult {
  job_id: string;
  job_number: string;
  assigned_to: { id: string; name: string | null } | null;
  candidates: { id: string; name: string | null; eligible: boolean; reasons: string[]; load: number }[];
}
