import type { DealerAuctionView } from '@trust-drive/contracts';
import { describe, expect, it } from 'vitest';
import { standing } from './standing';

type Car = Parameters<typeof standing>[0];
const car = (status: string, my_status: Car['my_status'], extra: Partial<Car> = {}): Car => ({ status, my_status, award: null, counter_offer: null, ...extra }) as Car;

describe('where the dealer stands', () => {
  it('says who leads while bids are being taken', () => {
    expect(standing(car('live', 'winning'), true)).toBe('winning');
    expect(standing(car('live', 'outbid'), true)).toBe('outbid');
    expect(standing(car('scheduled', 'not_bidding'), true)).toBe('notBidding');
  });

  it('keeps telling the highest bidder after bidding closes, until the seller answers', () => {
    for (const status of ['closed', 'awaiting_seller', 'negotiation']) expect(standing(car(status, 'winning'), false)).toBe('waiting');
    // The time is up but the server has not closed it yet.
    expect(standing(car('live', 'winning'), false)).toBe('waiting');
    expect(standing(car('awaiting_seller', 'outbid'), false)).toBe('notHighest');
  });

  it('says how it ended', () => {
    expect(standing(car('no_sale', 'winning'), false)).toBe('notSold');
    expect(standing(car('awarded', 'outbid'), false)).toBe('gone');
    expect(standing(car('completed', 'outbid'), false)).toBe('gone');
    expect(standing(car('cancelled', 'not_bidding'), false)).toBe('cancelled');
  });

  it('says nothing when there is nothing to add', () => {
    expect(standing(car('closed', 'not_bidding'), false)).toBeNull();
    expect(standing(car('awarded', 'winning', { award: {} as DealerAuctionView['award'] }), false)).toBeNull();
    expect(standing(car('negotiation', 'winning', { counter_offer: { counter_paise: 1, deadline: '2026-12-14T00:00:00Z' } }), false)).toBeNull();
  });
});
