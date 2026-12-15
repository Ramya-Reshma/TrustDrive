import { describe, expect, it } from 'vitest';
import { placeOf } from './links';

const id = '11111111-2222-4333-8444-555555555555';

describe('placeOf', () => {
  it('finds the screen for the addresses the server writes', () => {
    expect(placeOf(`/dealer/auctions/${id}`)).toEqual({ screen: 'auction', id });
    expect(placeOf(`/dealer/won/${id}`)).toEqual({ screen: 'won', id });
    expect(placeOf(`/invoices/${id}`)).toEqual({ screen: 'invoice', id });
    expect(placeOf('/dealer/wallet')).toEqual({ screen: 'money' });
    expect(placeOf('/dealer')).toEqual({ screen: 'home' });
  });
  it('opens home for an address the app has no screen for, and nothing without one', () => {
    expect(placeOf('/account')).toEqual({ screen: 'home' });
    expect(placeOf('/dealer/auctions/../x')).toEqual({ screen: 'home' });
    expect(placeOf(null)).toBeNull();
  });
});
