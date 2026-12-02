/** Phase 5 contracts: dealer onboarding, auctions, bids, results, dealer receipts. */
import { z } from 'zod';

const uuid = z.string().uuid();
const version = z.number().int().min(1);
const paise = z.number().int().min(1).max(100_00_00_000_00);
const isoTime = z.string().datetime({ offset: true });

export const DEALER_DOC_TYPES = ['gstin_certificate', 'pan_card', 'trade_licence', 'cancelled_cheque'] as const;
export type DealerDocType = (typeof DEALER_DOC_TYPES)[number];

// ---------------------------------------------------------------- dealer application (self-service)
export const dealerApplicationBody = z
  .object({
    legal_name: z.string().trim().min(3).max(200),
    trade_name: z.string().trim().min(2).max(200).optional(),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN'),
    pan_last4: z.string().trim().toUpperCase().regex(/^[0-9A-Z]{4}$/).optional(),
    city_slug: z.string().min(2).max(60),
    address: z.string().trim().min(10).max(500),
    operating_city_slugs: z.array(z.string().min(2).max(60)).min(1).max(10),
    documents: z
      .array(z.object({ doc_type: z.enum(DEALER_DOC_TYPES), media_id: uuid }).strict())
      .min(1)
      .max(4),
  })
  .strict();

export interface DealerView {
  organisation_id: string;
  legal_name: string;
  trade_name: string | null;
  gstin: string | null;
  city: string;
  operating_cities: string[];
  status: string;
  status_reason: string | null;
  strikes: number;
  deposit_required_paise: number;
  deposit_held_paise: number;
  commission_due_paise: number;
  eligible_reasons: string[];
  documents: { doc_type: string; media_id: string; status: string }[];
  members: { user_id: string; phone_masked: string; name: string | null; member_role: string }[];
  created_at: string;
  version: number;
}

// ---------------------------------------------------------------- ops: dealer admin
export const verifyDealerDocBody = z.object({ status: z.enum(['verified', 'rejected']), note: z.string().trim().max(300).optional() }).strict();
export const dealerDecisionBody = z.object({ version, reason: z.string().trim().min(3).max(300).optional() }).strict();
export const addDealerMemberBody = z.object({ phone: z.string().min(10).max(15), member_role: z.enum(['owner', 'buyer']) }).strict();
export const dealerReceiptBody = z
  .object({ purpose: z.enum(['deposit', 'commission', 'vehicle_payment']), amount_paise: paise, bank_reference: z.string().trim().min(6).max(40) })
  .strict();

// ---------------------------------------------------------------- ops: auctions
export const createAuctionBody = z
  .object({
    /** Exactly one: a seller's case (Route 2) or Trust Drive stock (disposal). */
    case_id: uuid.optional(),
    inventory_unit_id: uuid.optional(),
    start_price_paise: paise,
    reserve_price_paise: paise.optional(),
    min_increment_paise: z.number().int().min(1_000_00).max(1_00_000_00).default(2_000_00),
    start_at: isoTime,
    duration_hours: z.number().int().min(1).max(72),
  })
  .strict()
  .refine((b) => !!b.case_id !== !!b.inventory_unit_id, 'Give either case_id or inventory_unit_id');
export const auctionCommandBody = z.object({ version, reason: z.string().trim().min(3).max(300).optional() }).strict();
export const completeAuctionBody = z
  .object({ version, handover_km: z.number().int().min(0).max(2_000_000), payment_reference: z.string().trim().min(6).max(60) })
  .strict();

export interface AuctionOpsView {
  id: string;
  auction_number: string;
  status: string;
  source: 'seller_case' | 'trust_drive_stock';
  case_id: string | null;
  inventory_unit_id: string | null;
  vehicle_id: string;
  title: string;
  registration: string | null;
  city: string;
  start_price_paise: number;
  reserve_price_paise: number | null;
  min_increment_paise: number;
  start_at: string;
  end_at: string;
  decision_deadline: string;
  invited: number;
  bids: { dealer: string; amount_paise: number; placed_at: string; status: string }[];
  result: AuctionResultView | null;
  version: number;
}

export interface AuctionResultView {
  id: string;
  dealer: string;
  amount_paise: number;
  below_reserve: boolean;
  status: string;
  buyer_premium_paise: number;
  confirm_deadline: string;
  dealer_confirmed_at: string | null;
  completed_at: string | null;
}

// ---------------------------------------------------------------- dealer portal
export const placeBidBody = z.object({ amount_paise: paise }).strict();

export interface DealerAuctionView {
  id: string;
  auction_number: string;
  title: string;
  year: number | null;
  km: number | null;
  fuel: string | null;
  transmission: string | null;
  city: string;
  status: string;
  start_price_paise: number;
  min_increment_paise: number;
  start_at: string;
  end_at: string;
  /** Bids stay binding until this time (shown before bidding). */
  decision_deadline: string;
  /** Never another dealer's amount or identity: only this dealer's bid and whether it is currently highest. */
  my_bid_paise: number | null;
  my_rank: 'highest' | 'not_highest' | null;
  min_next_bid_paise: number;
  photos: { url: string; label: string | null }[];
  report: { overall_score: number; sections: { code: string; label: string; score: number }[]; red_flags: string[] } | null;
  /** Present only to the winning dealer. */
  award: { amount_paise: number; buyer_premium_paise: number; confirm_deadline: string; confirmed: boolean; pickup: string } | null;
  server_time: string;
}

// ---------------------------------------------------------------- seller decision
export const auctionDecisionBody = z.object({ challenge_id: uuid, code: z.string().regex(/^\d{6}$/) }).strict();

export interface SellerAuctionView {
  id: string;
  auction_number: string;
  registration: string | null;
  status: string;
  end_at: string;
  decision_deadline: string;
  bids_received: number;
  /** Top bid amount only, never the dealer's identity before award. */
  top_bid_paise: number | null;
  below_reserve: boolean;
  result: { amount_paise: number; status: string } | null;
}
