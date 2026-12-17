import type { DealerAuctionView } from '@trust-drive/contracts';
import type { Dictionary } from './en';
import { duration } from './format';
import { standing, type Standing } from './standing';

export type Phase = 'upcoming' | 'open' | 'over';

/** Before bidding opens, while bids are taken, or after. The last second already counts as over: a tap would come too late. */
export function phaseOf(a: Pick<DealerAuctionView, 'status' | 'start_at' | 'end_at'>, now: number): Phase {
  if (a.status !== 'scheduled' && a.status !== 'live') return 'over';
  if (Date.parse(a.start_at) > now) return 'upcoming';
  return Date.parse(a.end_at) - now >= 1000 ? 'open' : 'over';
}

export type PlateWord = Standing | 'won' | 'offer';

/** The price of a car as the app shows it: on a number plate, in the colour of where this dealer stands. */
export interface PlateFace {
  /** White: nothing at stake. Yellow: the dealer is needed now. Green: ahead, or the car is theirs. */
  colour: 'white' | 'yellow' | 'green';
  paise: number;
  /** What the amount is: the starting price, the highest bid, this dealer's own secret bid, a price we ask for, or the final one. */
  amount: 'start' | 'highest' | 'mine' | 'asked' | 'won';
  /** Where the dealer stands, or null when there is nothing to say yet. */
  says: PlateWord | null;
}

export function plateOf(a: DealerAuctionView, now: number): PlateFace {
  if (a.award) return { colour: 'green', paise: a.award.amount_paise, amount: 'won', says: 'won' };
  if (a.counter_offer) return { colour: 'yellow', paise: a.counter_offer.counter_paise, amount: 'asked', says: 'offer' };

  const secret = a.format === 'sealed';
  const bid = secret ? a.my_bid_paise : a.current_bid_paise;
  const price = { paise: bid ?? a.start_price_paise, amount: bid === null ? ('start' as const) : secret ? ('mine' as const) : ('highest' as const) };
  const phase = phaseOf(a, now);
  if (phase === 'upcoming') return { colour: 'white', ...price, says: null };
  // Secret means secret: the server knows who is ahead, but the dealer hears it only when bidding is over.
  if (phase === 'open' && secret) return { colour: 'white', ...price, says: bid === null ? 'notBidding' : null };

  const says = standing(a, phase === 'open');
  return { colour: says === 'winning' || says === 'waiting' ? 'green' : says === 'outbid' ? 'yellow' : 'white', ...price, says };
}

/** The time left on a card: whole minutes, with seconds only in the last two, so that a list of cars stays calm. */
export function shortTimeLeft(ms: number, t: Dictionary): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s <= 120) return t.time.seconds(s);
  return s < 3600 ? t.time.minutes(Math.floor(s / 60)) : duration(ms, t);
}
