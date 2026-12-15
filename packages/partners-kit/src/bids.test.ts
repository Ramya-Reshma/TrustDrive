import { incrementFor } from '@trust-drive/domain';
import { describe, expect, it } from 'vitest';
import { needsConfirm, quickBids } from './bids';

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
