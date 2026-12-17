import { incrementFor } from '@trust-drive/domain';
import { describe, expect, it } from 'vitest';
import { needsConfirm, quickBids, stepAmount } from './bids';

describe('quick bid buttons', () => {
  it('add one, two and five steps to the highest bid', () => {
    expect(quickBids(3_00_000_00, 3_05_000_00)).toEqual([
      { add: 5_000_00, paise: 3_05_000_00 },
      { add: 10_000_00, paise: 3_10_000_00 },
      { add: 25_000_00, paise: 3_25_000_00 },
    ]);
  });

  it('start at the lowest allowed bid when nobody has bid', () => {
    expect(quickBids(null, 3_00_000_00)[0]!.paise).toBe(3_00_000_00);
  });

  it('count what is added from the starting price, so the first button claims nothing extra', () => {
    const step = incrementFor(3_00_000_00);
    expect(quickBids(null, 3_00_000_00)).toEqual([
      { add: 0, paise: 3_00_000_00 },
      { add: step, paise: 3_00_000_00 + step },
      { add: 4 * step, paise: 3_00_000_00 + 4 * step },
    ]);
  });

  it('asks again only above twice the price now', () => {
    expect(needsConfirm(6_00_000_00, 3_00_000_00, 3_05_000_00)).toBe(false);
    expect(needsConfirm(6_01_000_00, 3_00_000_00, 3_05_000_00)).toBe(true);
    expect(needsConfirm(7_00_000_00, null, 3_00_000_00)).toBe(true);
  });
});

describe('the + and − buttons', () => {
  const least = 4_98_000_00;

  it('move by one price step, and come back the same way', () => {
    expect(stepAmount(4_98_000_00, 1, least)).toBe(5_00_000_00); // ₹2,000 steps below 5 lakh
    expect(stepAmount(5_00_000_00, 1, least)).toBe(5_05_000_00); // ₹5,000 steps from 5 lakh
    expect(stepAmount(5_05_000_00, -1, least)).toBe(5_00_000_00);
    expect(stepAmount(5_00_000_00, -1, least)).toBe(4_98_000_00);
  });

  it('never go below the lowest bid the server takes', () => {
    expect(stepAmount(least, -1, least)).toBe(least);
    expect(stepAmount(5_01_000_00, -1, 5_00_000_00)).toBe(5_00_000_00);
  });
});
