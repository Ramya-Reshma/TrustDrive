/**
 * Phase 5 domain rules: dealers, sealed-bid auctions, results and commission.
 * docs/architecture/03-lifecycle-and-routing.md §5 and §9; decisions D3/D4 defaults in ADR 0005.
 */
import { defineMachine } from './state-machine';

// ------------------------------------------------------------------ policy (D4 defaults)
export const AUCTION_POLICY = {
  /** Refundable security deposit a dealer must hold before bidding. */
  dealerDepositPaise: 25_000_00,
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
};

// ------------------------------------------------------------------ state machines
export const DEALER_STATES = ['applied', 'active', 'suspended', 'rejected'] as const;
export type DealerStatus = (typeof DEALER_STATES)[number];
export const dealerMachine = defineMachine<DealerStatus, 'activate' | 'reject' | 'suspend' | 'reinstate'>({
  name: 'dealer',
  initial: 'applied',
  states: DEALER_STATES,
  terminal: ['rejected'],
  transitions: [
    { from: 'applied', event: 'activate', to: 'active', permission: 'dealer.manage' },
    { from: 'applied', event: 'reject', to: 'rejected', permission: 'dealer.manage' },
    { from: 'active', event: 'suspend', to: 'suspended' },
    { from: 'suspended', event: 'reinstate', to: 'active', permission: 'dealer.manage' },
  ],
});

export const AUCTION_STATES = ['draft', 'scheduled', 'live', 'closed', 'awaiting_seller', 'awarded', 'completed', 'no_sale', 'cancelled'] as const;
export type AuctionStatus = (typeof AUCTION_STATES)[number];
export type AuctionEvent = 'schedule' | 'go_live' | 'close' | 'present' | 'no_bids' | 'award' | 'seller_reject' | 'decision_expired' | 'complete' | 'winner_defaulted' | 'cancel';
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
}

export function dealerIneligibility(d: DealerFacts, cityId: string): string[] {
  const reasons: string[] = [];
  if (d.status !== 'active') reasons.push(`Dealer is ${d.status}`);
  if (d.depositHeldPaise < d.depositRequiredPaise) reasons.push('Security deposit below the required amount');
  if (!d.operatingCityIds.includes(cityId)) reasons.push('Does not operate in this city');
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
