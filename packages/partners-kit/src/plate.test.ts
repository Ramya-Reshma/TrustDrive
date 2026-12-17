import type { DealerAuctionView } from '@trust-drive/contracts';
import { describe, expect, it } from 'vitest';
import { en } from './en';
import { phaseOf, plateOf, shortTimeLeft } from './plate';
import { ta } from './ta';

const NOW = Date.parse('2026-12-17T10:00:00Z');
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();
const L = 1_00_000_00; // one lakh rupees in paise

const car = (over: Partial<DealerAuctionView> = {}) =>
  ({
    format: 'live',
    status: 'live',
    start_price_paise: 6.2 * L,
    start_at: at(-3600),
    end_at: at(600),
    current_bid_paise: 6.28 * L,
    my_bid_paise: null,
    my_status: 'not_bidding',
    counter_offer: null,
    award: null,
    ...over,
  }) as DealerAuctionView;
const award = { amount_paise: 6.33 * L } as DealerAuctionView['award'];

describe('before, during and after bidding', () => {
  it('follows the start and end time', () => {
    expect(phaseOf(car({ status: 'scheduled', start_at: at(60) }), NOW)).toBe('upcoming');
    expect(phaseOf(car(), NOW)).toBe('open');
    // The server has not moved it to "live" yet, but bids are already taken.
    expect(phaseOf(car({ status: 'scheduled' }), NOW)).toBe('open');
    expect(phaseOf(car({ end_at: at(-1) }), NOW)).toBe('over');
  });

  it('closes in the last second, so the clock never says "0 sec left"', () => {
    expect(phaseOf(car({ end_at: at(1) }), NOW)).toBe('open');
    expect(phaseOf(car({ end_at: at(0.9) }), NOW)).toBe('over');
  });

  it('is over once the server has closed or cancelled it, whatever the times say', () => {
    for (const status of ['closed', 'awaiting_seller', 'negotiation', 'awarded', 'completed', 'no_sale', 'cancelled']) expect(phaseOf(car({ status }), NOW)).toBe('over');
  });
});

describe('the number plate', () => {
  it('is white with the starting price while nobody has bid', () => {
    expect(plateOf(car({ current_bid_paise: null }), NOW)).toEqual({ colour: 'white', paise: 6.2 * L, amount: 'start', says: 'notBidding' });
  });

  it('is white for a dealer who has not bid, yellow when somebody is higher, green when ahead', () => {
    expect(plateOf(car(), NOW)).toEqual({ colour: 'white', paise: 6.28 * L, amount: 'highest', says: 'notBidding' });
    expect(plateOf(car({ my_status: 'outbid', my_bid_paise: 6.21 * L }), NOW)).toEqual({ colour: 'yellow', paise: 6.28 * L, amount: 'highest', says: 'outbid' });
    expect(plateOf(car({ my_status: 'winning', my_bid_paise: 6.28 * L }), NOW)).toEqual({ colour: 'green', paise: 6.28 * L, amount: 'highest', says: 'winning' });
  });

  it('says nothing about the dealer before bidding opens', () => {
    expect(plateOf(car({ status: 'scheduled', start_at: at(60), current_bid_paise: null }), NOW)).toEqual({ colour: 'white', paise: 6.2 * L, amount: 'start', says: null });
  });

  it('stays green while the highest bidder waits for an answer, and turns white when the car is gone', () => {
    const over = { status: 'awaiting_seller', end_at: at(-60) };
    expect(plateOf(car({ ...over, my_status: 'winning' }), NOW)).toMatchObject({ colour: 'green', says: 'waiting' });
    expect(plateOf(car({ ...over, my_status: 'outbid' }), NOW)).toMatchObject({ colour: 'white', says: 'notHighest' });
    expect(plateOf(car({ ...over, status: 'awarded', my_status: 'outbid' }), NOW)).toMatchObject({ colour: 'white', says: 'gone' });
    expect(plateOf(car({ ...over }), NOW)).toMatchObject({ colour: 'white', says: null });
  });

  it('is yellow with the price we ask for when an answer is needed, and green with the final price when the car is won', () => {
    const over = { status: 'negotiation', end_at: at(-60), my_status: 'winning' as const };
    expect(plateOf(car({ ...over, counter_offer: { counter_paise: 6.5 * L, deadline: at(3600) } }), NOW)).toEqual({ colour: 'yellow', paise: 6.5 * L, amount: 'asked', says: 'offer' });
    expect(plateOf(car({ ...over, status: 'awarded', award }), NOW)).toEqual({ colour: 'green', paise: 6.33 * L, amount: 'won', says: 'won' });
  });

  it('never shows who is ahead in a secret auction until it is over', () => {
    const secret = { format: 'sealed' as const, current_bid_paise: null };
    expect(plateOf(car({ ...secret }), NOW)).toEqual({ colour: 'white', paise: 6.2 * L, amount: 'start', says: 'notBidding' });
    expect(plateOf(car({ ...secret, my_bid_paise: 6.4 * L, my_status: 'outbid' }), NOW)).toEqual({ colour: 'white', paise: 6.4 * L, amount: 'mine', says: null });
    expect(plateOf(car({ ...secret, my_bid_paise: 6.4 * L, my_status: 'winning' }), NOW)).toEqual({ colour: 'white', paise: 6.4 * L, amount: 'mine', says: null });
    expect(plateOf(car({ ...secret, status: 'awaiting_seller', my_bid_paise: 6.4 * L, my_status: 'winning' }), NOW)).toEqual({ colour: 'green', paise: 6.4 * L, amount: 'mine', says: 'waiting' });
  });
});

describe('the time left on a card', () => {
  it('counts seconds only in the last two minutes', () => {
    expect(shortTimeLeft(68_900, en)).toBe('68 sec');
    expect(shortTimeLeft(120_000, en)).toBe('120 sec');
    expect(shortTimeLeft(121_000, en)).toBe('2 min');
    expect(shortTimeLeft(24 * 60_000 + 59_000, en)).toBe('24 min');
    expect(shortTimeLeft(24 * 60_000, ta)).toBe('24 நிமிடம்');
  });

  it('then hours, then days', () => {
    expect(shortTimeLeft(7 * 3_600_000 + 48 * 60_000, en)).toBe('7 hr 48 min');
    expect(shortTimeLeft(72 * 3_600_000, en)).toBe('3 days');
  });
});
