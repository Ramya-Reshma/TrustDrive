import { incrementFor } from '@trust-drive/domain';

/**
 * The three one-tap bids: one, two and five steps above the highest bid. With no bid yet they begin at the starting
 * price. `add` is how much each is above the price on the screen.
 */
export function quickBids(current: number | null, minNext: number): { add: number; paise: number }[] {
  const step = current !== null ? minNext - current : incrementFor(minNext);
  const price = current ?? minNext;
  const base = current ?? minNext - step;
  return [1, 2, 5].map((k) => {
    const paise = base + k * step;
    return { add: paise - price, paise };
  });
}

/** The + and − next to an amount: one price step up or down, never below the lowest bid the server takes. */
export function stepAmount(paise: number, direction: 1 | -1, least: number): number {
  // Going down uses the step just below the amount, so that − undoes what + did.
  return Math.max(least, paise + direction * incrementFor(direction === 1 ? paise : paise - 1));
}

/** A bid above twice the price now is usually a typing mistake, so it needs a second tap. */
export function needsConfirm(paise: number, current: number | null, minNext: number): boolean {
  const price = current ?? minNext;
  return price > 0 && paise > price * 2;
}
