/**
 * Dealer auction v2 pure rules (ADR 0017): increment ladder, minimum next bid, proxy (auto) bidding, anti-sniping,
 * buying power, relaunch price and the dealer redaction function. No I/O; the API calls these inside the bid
 * transaction with the database clock.
 */
import { AUCTION_POLICY, type IncrementBand } from './auction';

export type AuctionFormat = 'live' | 'sealed';

// ------------------------------------------------------------------ increments
/** Minimum raise over `amountPaise` (the current highest bid) from the ladder. */
export function incrementFor(amountPaise: number, ladder: readonly IncrementBand[] = AUCTION_POLICY.incrementLadder): number {
  for (const band of ladder) {
    if (band.belowPaise === null || amountPaise < band.belowPaise) return band.stepPaise;
  }
  throw new Error('Increment ladder has no top band');
}

/** Live auction: the first bid must reach the start price; after that, the current highest + one increment. */
export function minimumNextBid(startPricePaise: number, currentHighPaise: number | null, ladder: readonly IncrementBand[] = AUCTION_POLICY.incrementLadder): number {
  return currentHighPaise === null ? startPricePaise : currentHighPaise + incrementFor(currentHighPaise, ladder);
}

/** Rounds down to whole thousands of rupees (the bid step). */
export function floorToBidStep(paise: number): number {
  return Math.floor(paise / AUCTION_POLICY.bidStepPaise) * AUCTION_POLICY.bidStepPaise;
}

export interface LiveBidCheck {
  now: Date;
  startAt: Date;
  endAt: Date;
  status: string;
  startPricePaise: number;
  currentHighPaise: number | null;
  ladder?: readonly IncrementBand[] | null;
  amountPaise: number;
}

/** Why a manual bid on a live auction is not acceptable (database clock), or null. */
export function liveBidRejection(b: LiveBidCheck): { code: 'AUCTION_NOT_LIVE' | 'BID_TOO_LOW' | 'BID_INVALID'; message: string } | null {
  if (!['scheduled', 'live'].includes(b.status) || b.now < b.startAt) return { code: 'AUCTION_NOT_LIVE', message: 'Bidding has not started' };
  if (b.now >= b.endAt) return { code: 'AUCTION_NOT_LIVE', message: 'Bidding has closed' };
  if (!Number.isSafeInteger(b.amountPaise) || b.amountPaise % AUCTION_POLICY.bidStepPaise !== 0) return { code: 'BID_INVALID', message: 'Bids must be in whole thousands of rupees' };
  const min = minimumNextBid(b.startPricePaise, b.currentHighPaise, b.ladder ?? AUCTION_POLICY.incrementLadder);
  if (b.amountPaise < min) return { code: 'BID_TOO_LOW', message: `Your bid must be at least ₹${(min / 100).toLocaleString('en-IN')}` };
  return null;
}

// ------------------------------------------------------------------ proxy bidding
export interface ProxyIn {
  proxyId: string;
  dealerId: string;
  /** The dealer's private maximum. */
  maxPaise: number;
  /** Creation order: lower is earlier. Decides ties between equal maximums. */
  seq: number;
  /** Buying power left for this dealer on this auction; the effective maximum is min(max, cap). */
  capPaise?: number;
}

export interface ResolveInput {
  startPricePaise: number;
  /** Current highest bid before this resolution. */
  current: { dealerId: string; amountPaise: number } | null;
  /** Active proxies (at most one per dealer). */
  proxies: ProxyIn[];
  /** A manual bid being placed now (already validated: ≥ minimum next bid, bidder not already highest). */
  manual?: { dealerId: string; amountPaise: number };
  ladder?: readonly IncrementBand[];
}

export interface GeneratedBid {
  dealerId: string;
  amountPaise: number;
  source: 'manual' | 'auto';
  proxyId: string | null;
}

export interface ResolveResult {
  /** Bids to insert, in this order (losers' final auto-bids first, the leader's bid last). */
  bids: GeneratedBid[];
  leader: { dealerId: string; amountPaise: number } | null;
  /** Proxies that can no longer lead (their effective maximum is below the price, or lost a tie). */
  exhaustedProxyIds: string[];
}

/**
 * Resolves a manual bid (if any) against every active proxy, as an open ascending auction would if each auto-bidder
 * raised one increment at a time:
 *  - the highest effective maximum wins; on equal maximums the earlier proxy wins;
 *  - the price becomes the runner-up's ceiling + one increment, capped at the winner's maximum, and never below the
 *    minimum next bid;
 *  - each beaten auto-bidder is recorded at their maximum (when it is below the final price), so the history shows
 *    real bids; a maximum equal to the final price lost a tie and is not recorded as a separate bid.
 */
export function resolveProxyBids(input: ResolveInput): ResolveResult {
  const ladder = input.ladder ?? AUCTION_POLICY.incrementLadder;
  const bids: GeneratedBid[] = [];
  const byDealer = new Map(input.proxies.map((p) => [p.dealerId, p]));
  const effMax = (p: ProxyIn) => floorToBidStep(Math.min(p.maxPaise, p.capPaise ?? Number.MAX_SAFE_INTEGER));

  let price: number | null = input.current?.amountPaise ?? null;
  let leader: string | null = input.current?.dealerId ?? null;
  if (input.manual) {
    bids.push({ dealerId: input.manual.dealerId, amountPaise: input.manual.amountPaise, source: 'manual', proxyId: null });
    price = input.manual.amountPaise;
    leader = input.manual.dealerId;
  }
  const minNext = minimumNextBid(input.startPricePaise, price, ladder);

  // Contenders: the current leader (ceiling = their price or their own maximum) and every other proxy that can
  // still reach the minimum next bid.
  type Contender = { dealerId: string; ceiling: number; seq: number; proxyId: string | null; isLeader: boolean };
  const contenders: Contender[] = [];
  if (leader !== null && price !== null) {
    const own = byDealer.get(leader);
    const ownMax = own ? effMax(own) : 0;
    // A bid already placed is earlier than any proxy response: seq -Infinity when the ceiling is the placed bid.
    contenders.push({ dealerId: leader, ceiling: Math.max(price, ownMax), seq: own && ownMax > price ? own.seq : -Infinity, proxyId: own?.proxyId ?? null, isLeader: true });
  }
  const exhausted: string[] = [];
  for (const p of input.proxies) {
    if (p.dealerId === leader) continue;
    if (effMax(p) >= minNext) contenders.push({ dealerId: p.dealerId, ceiling: effMax(p), seq: p.seq, proxyId: p.proxyId, isLeader: false });
    else exhausted.push(p.proxyId);
  }
  const challengers = contenders.filter((c) => !c.isLeader);
  if (!challengers.length) {
    return { bids, leader: leader !== null && price !== null ? { dealerId: leader, amountPaise: price } : null, exhaustedProxyIds: exhausted };
  }

  const ranked = [...contenders].sort((a, b) => b.ceiling - a.ceiling || a.seq - b.seq);
  const winner = ranked[0]!;
  const runnerUp = ranked[1] ?? null;
  let final: number;
  if (runnerUp === null) {
    final = winner.isLeader ? price! : minNext;
  } else {
    const challenge = runnerUp.ceiling === winner.ceiling ? winner.ceiling : Math.min(winner.ceiling, runnerUp.ceiling + incrementFor(runnerUp.ceiling, ladder));
    final = winner.isLeader ? Math.max(price!, challenge) : Math.max(minNext, challenge);
  }

  // Losers' final auto-bids, lowest first (as they would have dropped out).
  const losers = ranked.slice(1).filter((c) => c.proxyId !== null && c.ceiling < final && (!c.isLeader || c.ceiling > price!));
  for (const c of losers.sort((a, b) => a.ceiling - b.ceiling || a.seq - b.seq)) {
    bids.push({ dealerId: c.dealerId, amountPaise: c.ceiling, source: 'auto', proxyId: c.proxyId });
  }
  for (const c of ranked.slice(1)) if (c.proxyId !== null) exhausted.push(c.proxyId);
  if (!(winner.isLeader && final === price)) {
    bids.push({ dealerId: winner.dealerId, amountPaise: final, source: 'auto', proxyId: winner.proxyId });
  }
  return { bids, leader: { dealerId: winner.dealerId, amountPaise: final }, exhaustedProxyIds: [...new Set(exhausted)] };
}

// ------------------------------------------------------------------ anti-sniping
export interface SnipeInput {
  /** Database clock at the moment the bid was accepted. */
  now: Date;
  endAt: Date;
  hardEndAt: Date;
  extensionCount: number;
  maxExtensions?: number;
  windowSeconds?: number;
  extensionSeconds?: number;
}

/** A valid bid in the last window extends the end to now + extension, at most N times, never past the hard stop. */
export function applyAntiSniping(s: SnipeInput): { endAt: Date; extensionCount: number; extended: boolean } {
  const max = s.maxExtensions ?? AUCTION_POLICY.live.maxExtensions;
  const window = (s.windowSeconds ?? AUCTION_POLICY.live.antiSnipeWindowSeconds) * 1000;
  const ext = (s.extensionSeconds ?? AUCTION_POLICY.live.extensionSeconds) * 1000;
  const unchanged = { endAt: s.endAt, extensionCount: s.extensionCount, extended: false };
  if (s.now >= s.endAt || s.extensionCount >= max) return unchanged;
  if (s.endAt.getTime() - s.now.getTime() > window) return unchanged;
  const target = Math.min(s.now.getTime() + ext, s.hardEndAt.getTime());
  if (target <= s.endAt.getTime()) return unchanged;
  return { endAt: new Date(target), extensionCount: s.extensionCount + 1, extended: true };
}

// ------------------------------------------------------------------ buying power
export interface BuyingPowerInput {
  depositHeldPaise: number;
  /** Dealer override, else AUCTION_POLICY.buyingLimitMultiplier. */
  multiplier?: number | null;
  /** Free trial: the limit is at least this (DEALER_TRIAL_POLICY.buyingLimitPaise while the trial runs). */
  floorPaise?: number;
  /** Sum of this dealer's leading bids on other auctions + awarded-but-unpaid cars. */
  otherExposurePaise: number;
  /** The amount this dealer would be committed to on this auction. */
  amountPaise: number;
}

/** `floorPaise`: a minimum limit, e.g. the free-trial limit for dealers still onboarding. */
export function buyingLimit(depositHeldPaise: number, multiplier?: number | null, floorPaise = 0): number {
  return Math.max(floorPaise, Math.max(0, depositHeldPaise) * (multiplier ?? AUCTION_POLICY.buyingLimitMultiplier));
}

/** The sum of leading bids and unpaid awards must stay within deposit × multiplier. */
export function buyingPowerCheck(b: BuyingPowerInput): { ok: boolean; limitPaise: number; availablePaise: number; message: string | null } {
  const limit = buyingLimit(b.depositHeldPaise, b.multiplier, b.floorPaise ?? 0);
  const available = Math.max(0, limit - b.otherExposurePaise);
  const ok = b.amountPaise <= available;
  return { ok, limitPaise: limit, availablePaise: available, message: ok ? null : 'Top up your deposit to bid more' };
}

// ------------------------------------------------------------------ relaunch
/** Suggested start price for a relaunch: the last top bid, else the previous start − 5%, in whole thousands. */
export function suggestRelaunchPrice(previousStartPaise: number, lastTopBidPaise: number | null, dropBps: number = AUCTION_POLICY.relaunchDropBps): number {
  const raw = lastTopBidPaise !== null && lastTopBidPaise > 0 ? lastTopBidPaise : Math.round((previousStartPaise * (10_000 - dropBps)) / 10_000);
  return Math.max(AUCTION_POLICY.bidStepPaise, floorToBidStep(raw));
}

/** Whether another attempt is allowed after `attemptNumber` attempts in the chain. */
export function canRelaunch(attemptNumber: number, maxAttempts: number = AUCTION_POLICY.maxAuctionAttempts): boolean {
  return attemptNumber < maxAttempts;
}

// ------------------------------------------------------------------ redaction
/** Everything the server knows about an auction at one moment (never sent as is). */
export interface AuctionFacts {
  format: AuctionFormat;
  status: string;
  startPricePaise: number;
  /** Sealed auctions: the fixed minimum raise on a dealer's own bid. */
  minIncrementPaise: number;
  ladder?: readonly IncrementBand[] | null;
  endAt: Date;
  extensionCount: number;
  /** Highest current bid. */
  top: { dealerId: string; amountPaise: number } | null;
  bidCount: number;
  bidderCount: number;
  serverTime: Date;
}

/** What one dealer may know: their own bid and maximum, the price (live only), never anyone else's identity. */
export interface DealerAuctionState {
  format: AuctionFormat;
  status: string;
  end_at: string;
  extension_count: number;
  /** Live only; null for sealed auctions (sealed means sealed). */
  current_bid_paise: number | null;
  bid_count: number | null;
  bidder_count: number | null;
  my_status: 'winning' | 'outbid' | 'not_bidding';
  my_bid_paise: number | null;
  my_max_paise: number | null;
  min_next_bid_paise: number;
  server_time: string;
}

/**
 * The single place that decides what a dealer may see of an auction. Every dealer response and stream event is
 * built from it. Output has no field that could hold another dealer's id, name or maximum.
 */
export function dealerViewOfAuction(f: AuctionFacts, me: { dealerId: string; myBidPaise: number | null; myMaxPaise: number | null }): DealerAuctionState {
  const live = f.format === 'live';
  const leading = f.top !== null && f.top.dealerId === me.dealerId;
  const my_status: DealerAuctionState['my_status'] = leading ? 'winning' : me.myBidPaise !== null || me.myMaxPaise !== null ? 'outbid' : 'not_bidding';
  const minNext = live
    ? minimumNextBid(f.startPricePaise, f.top?.amountPaise ?? null, f.ladder ?? AUCTION_POLICY.incrementLadder)
    : me.myBidPaise === null
      ? f.startPricePaise
      : me.myBidPaise + f.minIncrementPaise;
  return {
    format: f.format,
    status: f.status,
    end_at: f.endAt.toISOString(),
    extension_count: f.extensionCount,
    current_bid_paise: live ? (f.top?.amountPaise ?? null) : null,
    bid_count: live ? f.bidCount : null,
    bidder_count: live ? f.bidderCount : null,
    my_status,
    my_bid_paise: me.myBidPaise,
    my_max_paise: me.myMaxPaise,
    min_next_bid_paise: minNext,
    server_time: f.serverTime.toISOString(),
  };
}
