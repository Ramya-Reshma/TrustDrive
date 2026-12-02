/** Phase 3 contracts: vehicle details, valuation, routing, offers, purchase orders, inventory, finance. */
import { z } from 'zod';

const uuid = z.string().uuid();
const paise = z.number().int().min(1).max(100_00_00_000_00);
const version = z.number().int().min(1);
const otpConfirmation = { challenge_id: uuid, code: z.string().regex(/^\d{6}$/) };

// ---------------------------------------------------------------- vehicle details
export const updateVehicleBody = z
  .object({
    version,
    make_id: uuid.optional(),
    model_id: uuid.optional(),
    mfg_year: z.number().int().min(1980).max(2100).optional(),
    fuel: z.enum(['petrol', 'diesel', 'cng', 'electric', 'hybrid', 'lpg']).optional(),
    transmission: z.enum(['manual', 'automatic']).optional(),
    color: z.string().trim().max(40).optional(),
    vin: z.string().trim().max(30).optional(),
  })
  .strict();

export interface VehicleView {
  id: string;
  registration: string | null;
  vin: string | null;
  make_id: string | null;
  make: string | null;
  model_id: string | null;
  model: string | null;
  mfg_year: number | null;
  fuel: string | null;
  transmission: string | null;
  color: string | null;
  identity_status: string;
  version: number;
}

// ---------------------------------------------------------------- valuation & routing
export const createValuationBody = z
  .object({
    retail_estimate_paise: paise,
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();

export interface ValuationView {
  id: string;
  model_version: string;
  retail_estimate_paise: number;
  refurb_estimate_paise: number;
  refurb_lines: { reason: string; paise: number }[];
  holding_cost_paise: number;
  target_margin_bps: number;
  max_purchase_paise: number;
  notes: string | null;
  created_by: string;
  created_at: string;
}

export interface RouteResultView {
  route: 'direct_purchase' | 'dealer_auction' | 'owner_listing' | 'trade_listing';
  eligible: boolean;
  failed: string[];
  margin_bps?: number;
  note?: string;
}

export interface RouteDecisionView {
  id: string;
  route: string;
  status: string;
  overridden: boolean;
  reason: string | null;
  decided_by: string;
  decided_at: string;
  ended_reason: string | null;
}

export interface RoutingView {
  case_status: string;
  case_version: number;
  valuation: ValuationView | null;
  evaluation: { id: string; rule_set_version: number; results: RouteResultView[]; recommended: string | null; created_at: string } | null;
  decision: RouteDecisionView | null;
}

export const routeDecisionBody = z
  .object({
    case_version: version,
    route: z.enum(['direct_purchase', 'dealer_auction', 'owner_listing', 'trade_listing']),
    reason: z.string().trim().max(1000).optional(),
  })
  .strict();
export const withdrawRouteBody = z.object({ reason: z.string().trim().min(3).max(1000) }).strict();

// ---------------------------------------------------------------- offers
export const createOfferBody = z
  .object({
    amount_paise: paise,
    valid_hours: z.number().int().min(1).max(168).default(48),
    conditions: z.array(z.string().trim().min(3).max(300)).max(10).default([]),
  })
  .strict();
export const offerCommandBody = z.object({ version }).strict();

export interface OfferView {
  id: string;
  offer_number: string;
  case_id: string;
  amount_paise: number;
  valid_until: string;
  status: string;
  conditions: string[];
  terms_version: string;
  seller_counter_paise: number | null;
  needs_approval: boolean;
  created_by: string;
  approved_by: string | null;
  sent_at: string | null;
  responded_at: string | null;
  version: number;
}

export interface SellerOfferView {
  id: string;
  offer_number: string;
  registration: string | null;
  amount_paise: number;
  valid_until: string;
  status: string;
  conditions: string[];
  terms_version: string;
}

export const sellerConfirmRequestBody = z.object({ action: z.enum(['accept']) }).strict();
export const sellerAcceptBody = z.object(otpConfirmation).strict();
export const sellerRejectBody = z
  .object({ reason: z.string().trim().max(500).optional(), counter_paise: paise.optional() })
  .strict();

// ---------------------------------------------------------------- purchase orders
export const PO_DOC_TYPES = ['rc', 'insurance', 'seller_id', 'form29', 'form30', 'noc'] as const;
export const updatePoBody = z
  .object({ version, loan_payoff_paise: z.number().int().min(0), lender_name: z.string().trim().max(120).optional() })
  .strict();
export const attachPoDocumentBody = z.object({ media_id: uuid }).strict();
export const verifyPoDocumentBody = z.object({ status: z.enum(['verified', 'rejected']), note: z.string().trim().max(500).optional() }).strict();
export const completePoBody = z.object({ version, handover_km: z.number().int().min(0).max(2_000_000), hub_id: uuid }).strict();
export const cancelPoBody = z.object({ version, reason: z.string().trim().min(3).max(500) }).strict();

export interface PayoutView {
  id: string;
  payout_number: string;
  purpose: string;
  payee_name: string;
  amount_paise: number;
  status: string;
  utr: string | null;
  purchase_order_id: string | null;
  expense_id: string | null;
  created_by: string | null;
  approved_by: string | null;
  paid_at: string | null;
  version: number;
  method: string;
  provider: string | null;
  attempts: number;
  failure_reason: string | null;
  sent_at: string | null;
  fees_paise: number | null;
  bank_account: BankAccountView | null;
  /** The viewer typed these bank details, so someone else must send the money. */
  bank_account_entered_by_me: boolean;
  /** Why it cannot be sent through the payout provider now (empty when it can). */
  send_blockers: string[];
}

// ---------------------------------------------------------------- payee bank accounts
export interface BankAccountView {
  id: string;
  holder_name: string;
  ifsc: string;
  /** Only the last four digits are ever shown. */
  account_masked: string;
  status: 'pending' | 'verified' | 'name_mismatch' | 'failed' | 'disabled';
  registered_name: string | null;
  name_score: number | null;
  failure_reason: string | null;
  verified_at: string | null;
  added_via: 'self' | 'staff';
  created_at: string;
  overridden: boolean;
  override_reason: string | null;
  /** Other payees with an active account on the same IFSC + number (possible fraud). */
  shared_with_other_payees: number;
}

const bankDetails = {
  holder_name: z.string().trim().min(3).max(120),
  ifsc: z.string().trim().min(11).max(11),
  account_number: z.string().trim().min(9).max(24),
  confirm_account_number: z.string().trim().min(9).max(24),
};
const sameNumber = (b: { account_number: string; confirm_account_number: string }) => b.account_number.replace(/[\s-]/g, '') === b.confirm_account_number.replace(/[\s-]/g, '');
export const addBankAccountBody = z.object(bankDetails).strict().refine(sameNumber, { message: 'The account numbers do not match', path: ['confirm_account_number'] });
export const myBankAccountBody = z
  .object({ ...bankDetails, challenge_id: z.string().uuid(), code: z.string().regex(/^\d{6}$/) })
  .strict()
  .refine(sameNumber, { message: 'The account numbers do not match', path: ['confirm_account_number'] });
export const overrideBankAccountBody = z.object({ reason: z.string().trim().min(10).max(500) }).strict();
export const sendPayoutBody = z.object({ version: z.number().int().min(1) }).strict();

export interface PurchaseOrderView {
  id: string;
  po_number: string;
  case_id: string;
  case_number: string;
  vehicle_id: string;
  registration: string | null;
  seller_name: string | null;
  agreed_price_paise: number;
  loan_payoff_paise: number;
  lender_name: string | null;
  net_to_seller_paise: number;
  status: string;
  documents: { doc_type: string; required: boolean; status: string; media_id: string | null; note: string | null }[];
  payouts: PayoutView[];
  inventory_unit_id: string | null;
  version: number;
}

// ---------------------------------------------------------------- inventory
export interface InventoryUnitView {
  id: string;
  unit_number: string;
  vehicle_id: string;
  registration: string | null;
  make_model: string | null;
  hub: string;
  status: string;
  acquired_at: string;
  cost_paise: number;
  version: number;
}
export const inventoryCommandBody = z.object({ version }).strict();

// ---------------------------------------------------------------- finance
export const EXPENSE_CATEGORIES = ['inspection', 'refurb', 'logistics', 'rto', 'marketing', 'other'] as const;
export const createExpenseBody = z
  .object({
    category: z.enum(EXPENSE_CATEGORIES),
    vehicle_id: uuid.optional(),
    vendor_name: z.string().trim().min(2).max(120),
    description: z.string().trim().min(3).max(500),
    amount_paise: paise,
    invoice_media_id: uuid.optional(),
  })
  .strict();
export const decideExpenseBody = z.object({ version, reason: z.string().trim().max(500).optional() }).strict();
export const markPaidBody = z.object({ version, utr: z.string().trim().min(6).max(40) }).strict();
export const reverseEntryBody = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

export interface ExpenseView {
  id: string;
  expense_number: string;
  category: string;
  vehicle_id: string | null;
  registration: string | null;
  vendor_name: string;
  description: string;
  amount_paise: number;
  status: string;
  created_by: string;
  approved_by: string | null;
  journal_entry_id: string | null;
  created_at: string;
  version: number;
}

export interface JournalEntryView {
  id: string;
  entry_number: string;
  fiscal_date: string;
  entry_type: string;
  source_type: string;
  source_id: string;
  description: string;
  reverses_entry_id: string | null;
  reversed_by: string | null;
  posted_at: string;
  lines: { account_code: string; account_name: string; debit_paise: number; credit_paise: number; vehicle_id: string | null; memo: string | null }[];
}

export interface VehiclePnlView {
  vehicle_id: string;
  registration: string | null;
  purchase_cost_paise: number;
  capitalised_refurb_paise: number;
  direct_expenses_paise: number;
  revenue_paise: number;
  cost_of_sale_paise: number;
  /** Revenue − cost of sale − direct expenses; meaningful once the car is sold. */
  contribution_paise: number;
  sold: boolean;
  by_account: { account_code: string; account_name: string; debit_paise: number; credit_paise: number }[];
}
