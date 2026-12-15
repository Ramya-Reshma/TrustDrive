/**
 * Dealer auction v2 contracts (ADR 0017): auto-bid, wallet, watchlist and alerts, negotiation, post-win, runs,
 * real-time events. Dealer-facing types have no field that could carry another dealer's identity or maximum:
 * that is how the API shape itself keeps dealers anonymous to each other.
 */
import { z } from 'zod';

const uuid = z.string().uuid();
const version = z.number().int().min(1);
const paise = z.number().int().min(1).max(100_00_00_000_00);
const isoTime = z.string().datetime({ offset: true });

// ---------------------------------------------------------------- auto-bid
export const setProxyBody = z.object({ max_paise: paise }).strict();

// ---------------------------------------------------------------- wallet
export const topUpBody = z.object({ amount_paise: z.number().int().min(1_000_00).max(50_00_000_00).multipleOf(100) }).strict();
export const confirmTopUpBody = z.object({ razorpay_payment_id: z.string().min(5).max(80), razorpay_signature: z.string().min(10).max(200) }).strict();
export const refundRequestBody = z.object({ note: z.string().trim().max(500).optional() }).strict();
export const decideRefundBody = z.object({ version, approve: z.boolean(), note: z.string().trim().max(500).optional() }).strict();

export interface WalletView {
  deposit_held_paise: number;
  deposit_required_paise: number;
  /** deposit × multiplier */
  buying_limit_paise: number;
  /** Leading bids + awarded-but-unpaid cars. */
  exposure_paise: number;
  available_paise: number;
  multiplier: number;
  open_bids: number;
  open_awards: number;
  unpaid_invoices: number;
  refund: { id: string; refund_number: string; amount_paise: number; status: string; requested_at: string } | null;
  refund_blocked_reason: string | null;
  topups: { id: string; topup_number: string; amount_paise: number; status: string; created_at: string }[];
  kam: { name: string | null; phone: string | null } | null;
}
/** One change to the security deposit, as the dealer's statement shows it. */
export interface WalletStatementView {
  balance_paise: number;
  entries: {
    id: string;
    at: string;
    kind: 'top_up' | 'bank_transfer' | 'penalty' | 'refund' | 'correction';
    /** Positive: money added to the deposit. Negative: taken out. */
    amount_paise: number;
    /** The deposit after this change. */
    balance_paise: number;
    reference: string | null;
    car: string | null;
  }[];
}
export interface TopUpOrderView {
  topup_id: string;
  provider: 'razorpay' | 'simulated';
  provider_order_id: string;
  amount_paise: number;
  key_id: string | null;
}

// ---------------------------------------------------------------- watchlist and wanted-car alerts
export const dealerAlertBody = z
  .object({
    make_id: uuid.optional(),
    model_id: uuid.optional(),
    year_from: z.number().int().min(1990).max(2100).optional(),
    year_to: z.number().int().min(1990).max(2100).optional(),
    max_km: z.number().int().min(1).max(2_000_000).optional(),
    fuel: z.string().trim().min(2).max(30).optional(),
    budget_max_paise: paise.optional(),
    city_slug: z.string().min(2).max(60).optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Give at least one condition');
export interface DealerAlertView {
  id: string;
  make: string | null;
  model: string | null;
  year_from: number | null;
  year_to: number | null;
  max_km: number | null;
  fuel: string | null;
  budget_max_paise: number | null;
  city: string | null;
  created_at: string;
}

// ---------------------------------------------------------------- dealer feed
export const DEALER_FEED_TABS = ['live', 'upcoming', 'my_bids', 'won', 'lost', 'watching'] as const;
export const dealerFeedQuery = z
  .object({
    tab: z.enum(DEALER_FEED_TABS).default('live'),
    make: z.string().max(60).optional(),
    model: z.string().max(60).optional(),
    year_from: z.coerce.number().int().optional(),
    year_to: z.coerce.number().int().optional(),
    max_km: z.coerce.number().int().optional(),
    fuel: z.string().max(30).optional(),
    transmission: z.string().max(30).optional(),
    body_type: z.string().max(30).optional(),
    price_min: z.coerce.number().int().optional(),
    price_max: z.coerce.number().int().optional(),
    city: z.string().max(60).optional(),
    min_score: z.coerce.number().min(0).max(10).optional(),
    sort: z.enum(['ending_soonest', 'newest', 'price_low', 'price_high']).default('ending_soonest'),
  })
  .strict();

// ---------------------------------------------------------------- negotiation (staff)
export const startCounterBody = z.object({ version, rank: z.number().int().min(1).max(3), amount_paise: paise, note: z.string().trim().max(300).optional() }).strict();
export const negotiationRankBody = z.object({ version, rank: z.number().int().min(1).max(3), note: z.string().trim().max(300).optional() }).strict();
export const negotiationCommandBody = z.object({ version, note: z.string().trim().max(300).optional() }).strict();
export const dealerCounterDecisionBody = z.object({}).strict();

export interface NegotiationEventView {
  event: string;
  actor_type: 'staff' | 'seller' | 'dealer' | 'system';
  /** Staff only. */
  actor: string | null;
  dealer: string | null;
  amount_paise: number | null;
  note: string | null;
  occurred_at: string;
}
export interface NegotiationView {
  id: string;
  auction_id: string;
  auction_number: string;
  title: string;
  status: string;
  top_bid_paise: number;
  reserve_price_paise: number;
  gap_paise: number;
  deadline: string;
  offer: { rank: number; dealer: string; amount_paise: number; deadline: string | null } | null;
  proposed_by: string | null;
  /** The ranked bidders ops may talk to (staff only). */
  candidates: { rank: number; dealer: string; amount_paise: number }[];
  events: NegotiationEventView[];
  version: number;
}
/** What a dealer may know about a counter-offer to them: the price and the time, never the reserve or the seller. */
export interface DealerCounterOfferView {
  auction_id: string;
  auction_number: string;
  title: string;
  your_bid_paise: number;
  counter_paise: number;
  deadline: string;
  server_time: string;
}

// ---------------------------------------------------------------- post-win
export const pdiBody = z
  .object({ passed: z.literal(true), notes: z.string().trim().max(1000).optional() })
  .strict();
export const claimBody = z
  .object({
    items: z.array(z.object({ code: z.string().min(2).max(60), label: z.string().min(2).max(120), note: z.string().trim().max(300).optional() }).strict()).min(1).max(30),
    description: z.string().trim().min(10).max(2000),
    requested_reduction_paise: paise.optional(),
    media_ids: z.array(uuid).max(12).default([]),
  })
  .strict();
export const decideClaimBody = z
  .object({
    version,
    decision: z.enum(['reject', 'reprice', 'cancel_deal']),
    note: z.string().trim().min(3).max(1000),
    /** reprice: the new price, below the current one, in whole thousands. */
    new_price_paise: paise.optional(),
  })
  .strict()
  .refine((b) => b.decision !== 'reprice' || b.new_price_paise !== undefined, { message: 'Give the new price', path: ['new_price_paise'] });
export const recordAuctionPaymentBody = z
  .object({ version, method: z.enum(['direct_to_seller', 'bank_transfer']), reference: z.string().trim().min(6).max(60) })
  .strict();
export const scheduleDeliveryBody = z
  .object({
    version,
    mode: z.enum(['hub', 'doorstep']),
    slot_at: isoTime,
    address: z.string().trim().min(5).max(500).optional(),
    person: z.string().trim().min(2).max(120).optional(),
    phone: z.string().min(10).max(15).optional(),
  })
  .strict()
  .refine((b) => b.mode === 'hub' || !!b.address, { message: 'Doorstep delivery needs an address', path: ['address'] });
export const HANDOVER_DOCS = ['rc', 'insurance', 'keys', 'service_book', 'noc', 'form_35'] as const;
export const deliverAuctionBody = z
  .object({
    version,
    handover_km: z.number().int().min(0).max(2_000_000),
    documents: z.array(z.enum(HANDOVER_DOCS)).min(1),
    checklist: z.array(z.object({ item: z.string().min(2).max(80), ok: z.boolean(), note: z.string().max(200).optional() }).strict()).min(1).max(30),
    photo_media_ids: z.array(uuid).max(12).default([]),
  })
  .strict();

export interface PostWinView {
  id: string;
  /** The award this purchase belongs to: dealer endpoints are addressed by it. */
  result_id: string;
  auction_id: string;
  auction_number: string;
  title: string;
  /** Staff only: the dealer. */
  dealer: string | null;
  status: string;
  /** After any re-price. */
  price_paise: number;
  original_price_paise: number;
  buyer_premium_paise: number;
  /** Whose money: the dealer pays the seller (case) or TrustDrive (stock). */
  pays: 'seller' | 'trustdrive';
  confirm_deadline: string;
  pdi_deadline: string | null;
  payment_deadline: string | null;
  payment_method: string | null;
  payment_reference: string | null;
  delivery: { mode: string; slot_at: string | null; address: string | null; person: string | null; phone: string | null } | null;
  documents_handed: string[];
  delivered_at: string | null;
  claim: { id: string; status: string; description: string; requested_reduction_paise: number | null; new_price_paise: number | null; decision_note: string | null } | null;
  rto_transfer_id: string | null;
  steps: { key: 'confirm' | 'pdi' | 'payment' | 'delivery' | 'rto'; label: string; state: 'done' | 'current' | 'todo' }[];
  /** For stock deals paid to TrustDrive: where to pay. */
  can_pay_online: boolean;
  server_time: string;
  version: number;
}

// ---------------------------------------------------------------- runs
export const createRunBody = z
  .object({
    name: z.string().trim().min(3).max(120),
    city_slug: z.string().min(2).max(60).optional(),
    starts_at: isoTime,
    stagger_seconds: z.number().int().min(0).max(3600).default(120),
    duration_minutes: z.number().int().min(10).max(120).default(30),
  })
  .strict();
export const addToRunBody = z
  .object({
    case_id: uuid.optional(),
    inventory_unit_id: uuid.optional(),
    start_price_paise: paise,
    reserve_price_paise: paise.optional(),
  })
  .strict()
  .refine((b) => !!b.case_id !== !!b.inventory_unit_id, 'Give either case_id or inventory_unit_id');
export interface AuctionRunView {
  id: string;
  run_number: string;
  name: string;
  city: string | null;
  starts_at: string;
  stagger_seconds: number;
  duration_minutes: number;
  status: string;
  auctions: { id: string; auction_number: string; title: string; status: string; start_price_paise: number; end_at: string }[];
  version: number;
}

// ---------------------------------------------------------------- relaunch, KAM, integrity
export const relaunchBody = z
  .object({
    version,
    start_price_paise: paise.optional(),
    reserve_price_paise: paise.optional(),
    start_at: isoTime.optional(),
    format: z.enum(['live', 'sealed']).optional(),
    duration_minutes: z.number().int().min(10).max(120).optional(),
    duration_hours: z.number().int().min(1).max(72).optional(),
  })
  .strict();
export interface RelaunchSuggestionView {
  can_relaunch: boolean;
  attempt_number: number;
  max_attempts: number;
  suggested_start_price_paise: number;
  last_top_bid_paise: number | null;
  /** Seller cars only: the other routes to offer the seller (never a trade listing). */
  other_routes: ('direct_purchase' | 'owner_listing')[];
  reason: string | null;
}
export const assignKamBody = z.object({ kam_user_id: uuid.nullable() }).strict();
export const reviewFlagBody = z.object({ version, status: z.enum(['dismissed', 'actioned']), note: z.string().trim().max(500).optional() }).strict();
export interface AuctionIntegrityFlagView {
  id: string;
  kind: string;
  dealer: string;
  other_dealer: string | null;
  auction_number: string | null;
  details: Record<string, unknown>;
  status: string;
  created_at: string;
  note: string | null;
  version: number;
}

// ---------------------------------------------------------------- real-time events (SSE)
/** What a dealer's stream carries. Built per subscriber from dealerViewOfAuction: no other dealer's identity or maximum. */
export type DealerAuctionEvent =
  | { type: 'bid_placed'; auction_id: string; current_bid_paise: number | null; bid_count: number | null; bidder_count: number | null; my_status: 'winning' | 'outbid' | 'not_bidding'; min_next_bid_paise: number; end_at: string; server_time: string }
  | { type: 'extended'; auction_id: string; end_at: string; extension_count: number; server_time: string }
  | { type: 'closed'; auction_id: string; status: string; server_time: string }
  | { type: 'result'; auction_id: string; outcome: 'won' | 'lost' | 'no_sale' | 'pending'; server_time: string }
  | { type: 'hello'; server_time: string }
  | { type: 'ping'; server_time: string };

/** The seller sees price and count, never who. */
export type SellerAuctionEvent =
  | { type: 'bid_placed'; auction_id: string; top_bid_paise: number | null; bid_count: number; end_at: string; server_time: string }
  | { type: 'extended'; auction_id: string; end_at: string; server_time: string }
  | { type: 'closed'; auction_id: string; status: string; server_time: string }
  | { type: 'result'; auction_id: string; status: string; server_time: string }
  | { type: 'hello'; server_time: string }
  | { type: 'ping'; server_time: string };

/** Staff see everything: names, auto-bid steps, extensions. */
export type OpsAuctionEvent =
  | { type: 'bid_placed'; auction_id: string; dealer: string; amount_paise: number; source: 'manual' | 'auto'; bid_count: number; end_at: string; server_time: string }
  | { type: 'extended'; auction_id: string; end_at: string; extension_count: number; server_time: string }
  | { type: 'closed'; auction_id: string; status: string; server_time: string }
  | { type: 'result'; auction_id: string; status: string; server_time: string }
  | { type: 'hello'; server_time: string }
  | { type: 'ping'; server_time: string };

// ---------------------------------------------------------------- dealer: the car behind the auction
/** What a dealer may know about the car beyond the auction itself. No owner names, no other dealer, no prices of rivals. */
export interface DealerVehicleInfoView {
  report: {
    overall_score: number;
    odometer_km: number | null;
    sections: { code: string; label: string; score: number }[];
    red_flags: string[];
    damages: { panel: string; type: string; severity: string }[];
    tyres: { position: string; tread_mm: number | null }[];
    /** What the inspector wrote about the car, checked by the office. Only on cars an inspector added. */
    notes: string | null;
    generated_at: string;
  } | null;
  /** From the transport department's challan records (a simulated provider in development). */
  challan: { provider: string; status: 'clear' | 'pending' | 'unavailable'; count: number; total_paise: number; checked_at: string } | null;
  /** From the latest registration check, if one was made. Owner names are never included. */
  registration: {
    owner_serial: number | null;
    insurance_valid_until: string | null;
    puc_valid_until: string | null;
    fitness_valid_until: string | null;
    status: string | null;
    hypothecated: boolean;
    noc_needed: boolean;
    checked_at: string;
  } | null;
  /** Service records are not captured by TrustDrive yet. */
  service_history: { known: false; note: string };
  /**
   * The vehicle timeline: inspections, odometer readings, earlier auction attempts, ownership changes.
   * `value` is the number a line is about (score, km, attempt, change number with 0 for the first owner, owner number),
   * so a site can write the line in the reader's language; `title` and `detail` are the English wording.
   */
  history: { at: string; kind: 'inspection' | 'odometer' | 'auction' | 'ownership' | 'registration'; title: string; detail: string | null; value: number | null }[];
}

// ---------------------------------------------------------------- back office
/** A car that can be put to auction now: ready stock, or a seller's case on the dealer-auction route. */
export interface AuctionCandidateView {
  kind: 'stock' | 'case';
  id: string;
  title: string;
  registration: string | null;
  city: string;
}
/** Guidance when scheduling: the valuation, how similar cars did, and who will be invited (with the reason for each exclusion). */
export interface AuctionGuidanceView {
  title: string;
  city: string;
  valuation: { retail_estimate_paise: number | null; recommended_start_paise: number | null } | null;
  similar: { title: string; auction_number: string; start_price_paise: number; top_bid_paise: number | null; reserve_met: boolean | null; outcome: string; at: string }[];
  dealers: { id: string; name: string; eligible: boolean; reasons: string[] }[];
}
export interface DealerStatsView {
  organisation_id: string;
  deposit_held_paise: number;
  buying_limit_paise: number;
  multiplier: number;
  strikes: number;
  auctions_bid: number;
  auctions_won: number;
  win_rate_pct: number | null;
  /** Average of (their winning bid ÷ the final price), a sense of how aggressively they bid. */
  avg_bid_vs_result_pct: number | null;
  avg_hours_to_payment: number | null;
  claims: number;
  open_flags: number;
  kam: { id: string; name: string | null; phone: string | null } | null;
}
export interface KamOption {
  id: string;
  name: string | null;
  phone: string;
}
export interface AuctionReportView {
  from: string;
  to: string;
  scheduled: number;
  sold: number;
  conversion_pct: number | null;
  avg_bids_per_car: number | null;
  avg_dealers_per_auction: number | null;
  /** Average of (sale price ÷ reserve) over sales with a reserve. */
  price_vs_reserve_pct: number | null;
  re_auction_rate_pct: number | null;
  negotiation_started: number;
  negotiation_success_pct: number | null;
  avg_hours_to_payment: number | null;
  top_dealers: { dealer: string; wins: number; volume_paise: number }[];
}
