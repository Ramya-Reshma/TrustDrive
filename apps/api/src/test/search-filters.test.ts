import { describe, expect, it } from 'vitest';
import { searchFilterConfig } from '@trust-drive/domain';
import { listingSearchQuery } from '@trust-drive/contracts';

describe('search filter configuration', () => {
  it('only offers values the search API accepts', () => {
    const c = searchFilterConfig('passenger');
    for (const s of c.sorts) expect(listingSearchQuery.safeParse({ sort: s.value }).success).toBe(true);
    for (const t of c.transmissions) expect(listingSearchQuery.safeParse({ transmission: t.value }).success).toBe(true);
    for (const b of c.budgets.filter((x) => x.value)) expect(listingSearchQuery.safeParse({ price_max: b.value }).success).toBe(true);
  });
  it('refuses an unknown category instead of guessing', () => {
    expect(() => searchFilterConfig('truck')).toThrow();
  });
  it('starts the budget list with "no cap"', () => {
    expect(searchFilterConfig().budgets[0]).toEqual({ value: '', label: 'Any budget' });
  });
});
