import type { DealerAuctionEvent, DealerAuctionView } from '@trust-drive/contracts';
import { describe, expect, it } from 'vitest';
import { withAnswer, withBid, withMoreTime } from './live-price';

const L = 1_00_000_00; // one lakh rupees in paise
const time = (seconds: number) => new Date(Date.parse('2026-12-17T10:00:00Z') + seconds * 1000).toISOString();

const car = (over: Partial<DealerAuctionView> = {}) =>
  ({ id: 'a1', current_bid_paise: 6.28 * L, bid_count: 14, bidder_count: 5, my_bid_paise: 6.28 * L, my_status: 'winning', my_rank: 'highest', my_max_paise: null, min_next_bid_paise: 6.33 * L, end_at: time(60), extension_count: 0, watching: false, server_time: time(0), ...over }) as DealerAuctionView;
const bid = (seconds: number, over: object = {}) =>
  ({ type: 'bid_placed', auction_id: 'a1', current_bid_paise: 6.33 * L, bid_count: 15, bidder_count: 5, my_status: 'outbid', min_next_bid_paise: 6.38 * L, end_at: time(130), server_time: time(seconds), ...over }) as Extract<DealerAuctionEvent, { type: 'bid_placed' }>;

describe('the live price', () => {
  it('follows a bid by another dealer', () => {
    expect(withBid(car(), bid(5))).toMatchObject({ current_bid_paise: 6.33 * L, bid_count: 15, my_status: 'outbid', my_rank: 'not_highest', min_next_bid_paise: 6.38 * L, end_at: time(130) });
    expect(withBid(car({ my_bid_paise: null, my_status: 'not_bidding', my_rank: null }), bid(5, { my_status: 'not_bidding' })).my_rank).toBeNull();
  });

  it('ignores a message that is older than what is on the screen, or about another car', () => {
    const now = car({ server_time: time(10) });
    expect(withBid(now, bid(5))).toBe(now);
    expect(withBid(now, bid(15, { auction_id: 'a2' }))).toBe(now);
  });

  it('does not let a slow answer bring the old price back, but keeps what else it says', () => {
    const shown = withBid(car(), bid(5));
    // Read before that bid, and it arrives after it: the auto-bid in it is news, the price is not.
    const late = withAnswer(shown, car({ server_time: time(4), my_max_paise: 7 * L, watching: true }));
    expect(late).toMatchObject({ current_bid_paise: 6.33 * L, my_status: 'outbid', min_next_bid_paise: 6.38 * L, end_at: time(130), server_time: time(5), my_max_paise: 7 * L, watching: true });
  });

  it('takes a newer answer as it is', () => {
    const next = car({ server_time: time(6), current_bid_paise: 6.4 * L });
    expect(withAnswer(withBid(car(), bid(5)), next)).toBe(next);
    expect(withAnswer(null, next)).toBe(next);
  });

  it('adds time after a late bid', () => {
    const more = { type: 'extended', auction_id: 'a1', end_at: time(180), extension_count: 1, server_time: time(5) } as const;
    expect(withMoreTime(withBid(car(), bid(5)), more)).toMatchObject({ end_at: time(180), extension_count: 1, current_bid_paise: 6.33 * L });
    const now = car({ server_time: time(10) });
    expect(withMoreTime(now, more)).toBe(now);
  });
});
