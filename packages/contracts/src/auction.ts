/** Phase 5 contracts: dealer onboarding, auctions, bids, results, dealer receipts. */
import { z } from 'zod';

const uuid = z.string().uuid();
const version = z.number().int().min(1);
const paise = z.number().int().min(1).max(100_00_00_000_00);
const isoTime = z.string().datetime({ offset: true });

export const DEALER_DOC_TYPES = ['gstin_certificate', 'pan_card', 'trade_licence', 'cancelled_cheque'] as const;
export type DealerDocType = (typeof DEALER_DOC_TYPES)[number];
/** Every document ops can verify: the web application's four, plus the app onboarding's KYC photos. */
export const DEALER_VERIFIABLE_DOC_TYPES = [...DEALER_DOC_TYPES, 'aadhaar_front', 'aadhaar_back', 'owner_selfie', 'shop_photo'] as const;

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
  /** Business address and owner's name, as the dealer gave them at sign-up. Staff only. */
  address: string | null;
  owner_name: string | null;
  members: { user_id: string; phone_masked: string; name: string | null; member_role: string }[];
  /** Dealers who joined through the Trust Drive Partners app: where the shop photo was taken, eSign and trial. */
  onboarding: {
    shop_location: { lat: number; lng: number; accuracy_m: number | null } | null;
    agreement_signed_at: string | null;
    agreement_version: string | null;
    esign_aadhaar_last4: string | null;
    submitted_at: string | null;
    trial_ends_at: string | null;
  } | null;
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
export const AUCTION_FORMATS = ['live', 'sealed'] as const;
export type AuctionFormatCode = (typeof AUCTION_FORMATS)[number];
export const incrementLadderBody = z
  .array(z.object({ belowPaise: z.number().int().min(1_000_00).nullable(), stepPaise: z.number().int().min(1_000_00).max(1_00_000_00).multipleOf(1_000_00) }).strict())
  .min(1)
  .max(8)
  .refine((l) => l[l.length - 1]!.belowPaise === null, 'The last band must have no upper limit')
  .refine((l) => l.slice(0, -1).every((b, i, a) => b.belowPaise !== null && (i === 0 || b.belowPaise > a[i - 1]!.belowPaise!)), 'Bands must rise');
export const createAuctionBody = z
  .object({
    /** Exactly one: a seller's case (Route 2) or Trust Drive stock (disposal). */
    case_id: uuid.optional(),
    inventory_unit_id: uuid.optional(),
    /** Live (everyone sees the highest bid) unless a secret 'sealed' auction is asked for. */
    format: z.enum(AUCTION_FORMATS).default('live'),
    start_price_paise: paise,
    reserve_price_paise: paise.optional(),
    /** Sealed only: a dealer's re-bid must beat their own bid by this. */
    min_increment_paise: z.number().int().min(1_000_00).max(1_00_000_00).default(2_000_00),
    start_at: isoTime,
    /** Sealed: 1–72 hours. */
    duration_hours: z.number().int().min(1).max(72).optional(),
    /** Live: 10–120 minutes (default 30). */
    duration_minutes: z.number().int().min(10).max(120).optional(),
    /** Live: overrides the default increment ladder (snapshotted on the auction). */
    increment_ladder: incrementLadderBody.optional(),
    /** Invite dealers from the car's city only (default) or from every city. */
    scope: z.enum(['city', 'pan_india']).default('city'),
  })
  .strict()
  .refine((b) => !!b.case_id !== !!b.inventory_unit_id, 'Give either case_id or inventory_unit_id')
  .refine((b) => b.format === 'live' || b.duration_hours !== undefined, { message: 'A sealed auction needs duration_hours', path: ['duration_hours'] })
  .refine((b) => b.format === 'sealed' || b.duration_hours === undefined, { message: 'A live auction is timed in minutes: use duration_minutes', path: ['duration_hours'] })
  .refine((b) => b.format === 'live' || b.duration_minutes === undefined, { message: 'duration_minutes is for live auctions', path: ['duration_minutes'] });
export const auctionCommandBody = z.object({ version, reason: z.string().trim().min(3).max(300).optional() }).strict();
export const completeAuctionBody = z
  .object({ version, handover_km: z.number().int().min(0).max(2_000_000), payment_reference: z.string().trim().min(6).max(60) })
  .strict();

export interface AuctionOpsView {
  id: string;
  auction_number: string;
  format: AuctionFormatCode;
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
  /** Live: anti-sniping never moves the end past this. */
  hard_end_at: string | null;
  extension_count: number;
  max_extensions: number;
  increment_ladder: { belowPaise: number | null; stepPaise: number }[] | null;
  scope: 'city' | 'pan_india';
  run_id: string | null;
  attempt_number: number;
  previous_auction_id: string | null;
  closed_at: string | null;
  decision_deadline: string;
  invited: number;
  /** Staff only: every bid with the dealer's name; auto-bids are marked. */
  bids: { dealer: string; amount_paise: number; placed_at: string; status: string; source: 'manual' | 'auto' }[];
  result: AuctionResultView | null;
  server_time: string;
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
  format: AuctionFormatCode;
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
  /** Live: anti-sniping extensions so far (the end_at above already includes them). */
  extension_count: number;
  /** Live only: the current highest amount, how many bids and how many dealers. Null for sealed auctions. */
  current_bid_paise: number | null;
  bid_count: number | null;
  bidder_count: number | null;
  /** Never another dealer's amount (sealed) or identity: only this dealer's bid and whether it is currently highest. */
  /** True when this dealer has the car on their watchlist. */
  watching?: boolean;
  my_bid_paise: number | null;
  my_rank: 'highest' | 'not_highest' | null;
  my_status: 'winning' | 'outbid' | 'not_bidding';
  /** This dealer's private auto-bid maximum (live), visible only to them. */
  my_max_paise: number | null;
  min_next_bid_paise: number;
  /** A price TrustDrive asks this dealer to confirm (never the reserve, never the seller). */
  counter_offer: { counter_paise: number; deadline: string } | null;
  photos: { url: string; label: string | null }[];
  report: { overall_score: number; sections: { code: string; label: string; score: number }[]; red_flags: string[] } | null;
  /** Present only to the winning dealer. */
  award: { result_id: string; amount_paise: number; buyer_premium_paise: number; confirm_deadline: string; confirmed: boolean; tracked: boolean; pickup: string } | null;
  server_time: string;
}

// ---------------------------------------------------------------- seller decision
export const auctionDecisionBody = z.object({ challenge_id: uuid, code: z.string().regex(/^\d{6}$/) }).strict();

export interface SellerAuctionView {
  id: string;
  auction_number: string;
  format: AuctionFormatCode;
  registration: string | null;
  status: string;
  end_at: string;
  decision_deadline: string;
  bids_received: number;
  /** Live auctions: bids so far, shown while bidding is open. */
  bid_count: number | null;
  /** Top bid amount only, never the dealer's identity. Live: shown while bidding is open; sealed: after it closes. */
  top_bid_paise: number | null;
  server_time: string;
  below_reserve: boolean;
  /** True while TrustDrive negotiates a better price with the bidders. */
  negotiating: boolean;
  message: string | null;
  result: { amount_paise: number; status: string } | null;
}
