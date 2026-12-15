/**
 * Phase 5 domain rules: dealers, sealed-bid auctions, results and commission.
 * docs/architecture/03-lifecycle-and-routing.md §5 and §9; decisions D3/D4 defaults in ADR 0005.
 */
import { defineMachine } from './state-machine';

// ------------------------------------------------------------------ policy (D4 defaults)
export const AUCTION_POLICY = {
  /**
   * Refundable security deposit for dealers who apply through the back office / old web form.
   * Dealers who join through Trust Drive Partners use the API setting DEALER_DEPOSIT_PAISE (default Rs 10,000).
   */
  dealerDepositPaise: 25_000_00,
  /** The deposit for dealers who join through Trust Partners (default of the API setting DEALER_DEPOSIT_PAISE). */
  partnersDepositPaise: 10_000_00,
  /** Charged from the deposit when a winner does not confirm / complete. */
  defaultPenaltyPaise: 10_000_00,
  /** Strikes after which a dealer is suspended automatically. */
  maxStrikes: 3,
  /** Auction length bounds (hours) and the seller's decision window after it ends. */
  minDurationHours: 1,
  maxDurationHours: 72,
  sellerDecisionHours: 24,
  /** Winner must confirm within this many hours of the award. */
  confirmHours: 24,
  /** Bids are whole thousands of rupees. */
  bidStepPaise: 1_000_00,

  // ---------------------------------------------------------------- v2 (ADR 0017)
  /** Live (open ascending) auctions: length in minutes, chosen by ops within these bounds. */
  live: {
    defaultDurationMinutes: 30,
    minDurationMinutes: 10,
    maxDurationMinutes: 120,
    /** A valid bid this close to the end extends it… */
    antiSnipeWindowSeconds: 120,
    /** …to now + this many seconds… */
    extensionSeconds: 120,
    /** …at most this many times… */
    maxExtensions: 10,
    /** …and never past end_at + this hard-stop margin. */
    hardStopMinutes: 20,
    /** Cars in a run end this far apart so dealers can follow them one by one. */
    runStaggerSeconds: 120,
  },
  /**
   * Minimum raise over the current highest bid in a live auction, by the current price. `belowPaise: null` is the
   * top band. Snapshotted on each auction at creation (auction.auctions.increment_ladder).
   */
  incrementLadder: [
    { belowPaise: 2_00_000_00, stepPaise: 1_000_00 },
    { belowPaise: 5_00_000_00, stepPaise: 2_000_00 },
    { belowPaise: 10_00_000_00, stepPaise: 5_000_00 },
    { belowPaise: null, stepPaise: 10_000_00 },
  ] as IncrementBand[],
  /** Buying limit = deposit held × this (₹25,000 × 40 = ₹10 L), unless a dealer has an override. */
  buyingLimitMultiplier: 40,
  /** Manual + auto bids per dealer per minute (per auction stream is not limited separately). */
  bidRateLimitPerMinute: 30,
  /** Below-reserve negotiation: a dealer answers a counter-price within this, the whole negotiation within that. */
  counterOfferHours: 2,
  negotiationHours: 24,
  /** How many of the top bidders ops may negotiate with, in order. */
  negotiationMaxDealers: 3,
  /** After the dealer confirms: physical pre-delivery inspection within this, then payment within that. */
  pdiHours: 24,
  paymentHours: 48,
  /** No sale → relaunch: at most this many attempts in a chain; the suggested start drops by this (basis points). */
  maxAuctionAttempts: 3,
  relaunchDropBps: 500,
  /** "Deposit low" alert when the buying power left falls below this share of the limit (basis points). */
  depositLowBps: 2_000,
};

export interface IncrementBand {
  belowPaise: number | null;
  stepPaise: number;
}

// ------------------------------------------------------------------ state machines
/**
 * onboarding: signed up on the web, completing the app steps (free trial running); applied: submitted for review.
 * Dealers who applied before the app flow start at 'applied' (initial state kept for them).
 */
export const DEALER_STATES = ['onboarding', 'applied', 'active', 'suspended', 'rejected'] as const;
export type DealerStatus = (typeof DEALER_STATES)[number];
export const dealerMachine = defineMachine<DealerStatus, 'submit' | 'activate' | 'reject' | 'suspend' | 'reinstate'>({
  name: 'dealer',
  initial: 'applied',
  states: DEALER_STATES,
  terminal: ['rejected'],
  transitions: [
    { from: 'onboarding', event: 'submit', to: 'applied' },
    { from: 'onboarding', event: 'reject', to: 'rejected', permission: 'dealer.manage' },
    { from: 'applied', event: 'activate', to: 'active', permission: 'dealer.manage' },
    { from: 'applied', event: 'reject', to: 'rejected', permission: 'dealer.manage' },
    { from: 'active', event: 'suspend', to: 'suspended' },
    { from: 'suspended', event: 'reinstate', to: 'active', permission: 'dealer.manage' },
  ],
});

export const AUCTION_STATES = ['draft', 'scheduled', 'live', 'closed', 'awaiting_seller', 'negotiation', 'awarded', 'completed', 'no_sale', 'cancelled'] as const;
export type AuctionStatus = (typeof AUCTION_STATES)[number];
export type AuctionEvent =
  | 'schedule'
  | 'go_live'
  | 'close'
  | 'present'
  | 'no_bids'
  | 'award'
  | 'seller_reject'
  | 'decision_expired'
  | 'complete'
  | 'winner_defaulted'
  | 'cancel'
  | 'below_reserve'
  | 'negotiation_failed'
  | 'deal_cancelled'
  | 'negotiation_resume';
export const auctionMachine = defineMachine<AuctionStatus, AuctionEvent>({
  name: 'auction',
  initial: 'draft',
  states: AUCTION_STATES,
  terminal: ['completed', 'no_sale', 'cancelled'],
  transitions: [
    { from: 'draft', event: 'schedule', to: 'scheduled', permission: 'auction.manage' },
    { from: 'scheduled', event: 'go_live', to: 'live' },
    { from: ['scheduled', 'live'], event: 'close', to: 'closed' },
    { from: 'closed', event: 'present', to: 'awaiting_seller' },
    { from: 'closed', event: 'no_bids', to: 'no_sale' },
    { from: 'awaiting_seller', event: 'award', to: 'awarded' },
    { from: 'awaiting_seller', event: 'seller_reject', to: 'no_sale' },
    { from: 'awaiting_seller', event: 'decision_expired', to: 'no_sale' },
    { from: 'awarded', event: 'complete', to: 'completed', permission: 'auction.manage' },
    // Winner defaulted: the next bidder is presented to the seller, or the auction ends without a sale.
    { from: 'awarded', event: 'winner_defaulted', to: 'awaiting_seller' },
    { from: 'awarded', event: 'no_bids', to: 'no_sale' },
    // v2: the top bid is below the seller's reserve → negotiation (ADR 0017). Ops can put the top bid to the seller,
    // a negotiated price can be awarded (after a second staff approval), or the negotiation fails.
    { from: 'closed', event: 'below_reserve', to: 'negotiation' },
    { from: 'negotiation', event: 'present', to: 'awaiting_seller', permission: 'auction.negotiate' },
    // The seller declined, did not answer or accepted below the reserve: back to the negotiation desk.
    { from: 'awaiting_seller', event: 'negotiation_resume', to: 'negotiation' },
    { from: 'negotiation', event: 'award', to: 'awarded' },
    { from: 'negotiation', event: 'negotiation_failed', to: 'no_sale' },
    // A mismatch claim upheld at pre-delivery inspection cancels the deal without penalty.
    { from: 'awarded', event: 'deal_cancelled', to: 'no_sale' },
    { from: ['draft', 'scheduled', 'live'], event: 'cancel', to: 'cancelled', permission: 'auction.manage' },
  ],
});

// ------------------------------------------------------------------ bidding
export interface BidCheck {
  now: Date;
  startAt: Date;
  endAt: Date;
  status: string;
  startPricePaise: number;
  minIncrementPaise: number;
  /** This dealer's current bid, if any. */
  ownPreviousPaise: number | null;
  amountPaise: number;
}

/** Returns a reason string if the bid is not acceptable, else null. Time is the database clock. */
export function bidRejection(b: BidCheck): { code: 'AUCTION_NOT_LIVE' | 'BID_TOO_LOW' | 'BID_INVALID'; message: string } | null {
  if (!['scheduled', 'live'].includes(b.status) || b.now < b.startAt) return { code: 'AUCTION_NOT_LIVE', message: 'Bidding has not started' };
  if (b.now >= b.endAt) return { code: 'AUCTION_NOT_LIVE', message: 'Bidding has closed' };
  if (!Number.isSafeInteger(b.amountPaise) || b.amountPaise % AUCTION_POLICY.bidStepPaise !== 0) {
    return { code: 'BID_INVALID', message: 'Bids must be in whole thousands of rupees' };
  }
  const min = minimumBid(b.startPricePaise, b.minIncrementPaise, b.ownPreviousPaise);
  if (b.amountPaise < min) return { code: 'BID_TOO_LOW', message: `Your bid must be at least ₹${(min / 100).toLocaleString('en-IN')}` };
  return null;
}

/** First bid ≥ start price; a re-bid must beat the dealer's own previous bid by the increment. */
export function minimumBid(startPricePaise: number, minIncrementPaise: number, ownPreviousPaise: number | null): number {
  return ownPreviousPaise === null ? startPricePaise : ownPreviousPaise + minIncrementPaise;
}

/** Ranking: highest amount, then earliest placed. */
export function rankBids<T extends { amount_paise: number; placed_at: Date | string }>(bids: T[]): T[] {
  return [...bids].sort((a, b) => b.amount_paise - a.amount_paise || new Date(a.placed_at).getTime() - new Date(b.placed_at).getTime());
}

// ------------------------------------------------------------------ dealer eligibility
export interface DealerFacts {
  status: string;
  depositHeldPaise: number;
  depositRequiredPaise: number;
  operatingCityIds: string[];
  /** Awarded but not completed purchases (exposure). */
  openAwards: number;
  /** Invoices past their due date (credit control). */
  overdueInvoices?: number;
  /** Free trial (onboarding, or submitted and under review): bidding allowed until this time, within the trial limits, without a deposit. */
  trialEndsAt?: Date | string | null;
  now?: Date;
}

/** Free trial for dealers who signed up and are completing onboarding in the app. */
export const DEALER_TRIAL_POLICY = {
  hours: 48,
  /** Leading bids and unpaid wins together, during the trial (₹5 lakh). */
  buyingLimitPaise: 5_00_000_00,
  /** At most this many won-but-unfinished cars during the trial. */
  maxOpenAwards: 1,
} as const;

export function dealerTrialActive(d: Pick<DealerFacts, 'status' | 'trialEndsAt' | 'now'>): boolean {
  return (d.status === 'onboarding' || d.status === 'applied') && !!d.trialEndsAt && new Date(d.trialEndsAt).getTime() > (d.now ?? new Date()).getTime();
}

/** `cityId` null = a pan-India auction: any operating city qualifies. */
export function dealerIneligibility(d: DealerFacts, cityId: string | null): string[] {
  const reasons: string[] = [];
  if (dealerTrialActive(d)) {
    // Free trial: no deposit yet, a small buying limit (buyingLimit) and one unfinished win at most.
    if (cityId !== null && !d.operatingCityIds.includes(cityId)) reasons.push('Does not operate in this city');
    if (d.openAwards >= DEALER_TRIAL_POLICY.maxOpenAwards) reasons.push('Free trial: finish your won car, or complete onboarding, to buy more');
    if ((d.overdueInvoices ?? 0) > 0) reasons.push('Overdue invoices: pay them to bid or buy again');
    return reasons;
  }
  if (d.status === 'onboarding') reasons.push(d.trialEndsAt ? 'Free trial ended: complete onboarding in the Trust Drive Partners app' : 'Complete onboarding in the Trust Drive Partners app, or start your free trial');
  else if (d.status === 'applied') reasons.push(d.trialEndsAt ? 'Free trial ended: your application is being reviewed' : 'Your application is being reviewed');
  else if (d.status !== 'active') reasons.push(`Dealer is ${d.status}`);
  if (d.depositHeldPaise < d.depositRequiredPaise) reasons.push('Security deposit below the required amount');
  if (cityId !== null && !d.operatingCityIds.includes(cityId)) reasons.push('Does not operate in this city');
  if (d.openAwards >= 3) reasons.push('Too many unfinished purchases');
  if ((d.overdueInvoices ?? 0) > 0) reasons.push('Overdue invoices: pay them to bid or buy again');
  return reasons;
}

// ------------------------------------------------------------------ commission
export interface CommissionRule {
  id: string;
  code: string;
  version: number;
  basis: 'slab' | 'percent' | 'flat';
  slabs: { up_to_paise: number | null; flat_paise?: number; rate_bps?: number }[] | null;
  rate_bps: number | null;
  flat_paise: number | null;
  min_paise: number | null;
  max_paise: number | null;
  gst_rate_bps: number;
}

/** Commission on a deal amount, calculated once at deal time from the snapshotted rule. Whole rupees. */
export function commissionFor(rule: CommissionRule, basePaise: number): number {
  let raw: number;
  if (rule.basis === 'flat') raw = rule.flat_paise ?? 0;
  else if (rule.basis === 'percent') raw = Math.round((basePaise * (rule.rate_bps ?? 0)) / 10_000);
  else {
    const slab = (rule.slabs ?? []).find((s) => s.up_to_paise === null || basePaise <= s.up_to_paise);
    if (!slab) throw new Error(`No commission slab for ${basePaise}`);
    raw = slab.flat_paise ?? Math.round((basePaise * (slab.rate_bps ?? 0)) / 10_000);
  }
  if (rule.min_paise !== null) raw = Math.max(raw, rule.min_paise);
  if (rule.max_paise !== null) raw = Math.min(raw, rule.max_paise);
  return Math.round(raw / 100) * 100;
}
