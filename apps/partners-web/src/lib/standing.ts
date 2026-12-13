import type { DealerAuctionView } from '@trust-drive/contracts';

export type Standing = 'winning' | 'outbid' | 'notBidding' | 'waiting' | 'notHighest' | 'gone' | 'notSold' | 'cancelled';

/**
 * The one line about where this dealer stands, in every state a car's auction can be in. `accepting` is true while
 * bids are still to come. Null when something else on the screen already says it: the car is theirs, or the seller is
 * asking them for a price.
 */
export function standing(a: Pick<DealerAuctionView, 'status' | 'my_status' | 'award' | 'counter_offer'>, accepting: boolean): Standing | null {
  if (a.award || a.counter_offer) return null;
  if (a.status === 'cancelled') return 'cancelled';
  if (accepting) return a.my_status === 'winning' ? 'winning' : a.my_status === 'outbid' ? 'outbid' : 'notBidding';
  if (a.my_status === 'not_bidding') return null;
  if (a.status === 'no_sale') return 'notSold';
  if (a.status === 'awarded' || a.status === 'completed') return 'gone';
  return a.my_status === 'winning' ? 'waiting' : 'notHighest';
}
