/**
 * Money is always an integer number of paise (1 rupee = 100 paise). Never use floats for money.
 * JavaScript numbers are exact up to 2^53, which is ~₹90 trillion: enough for any single amount.
 */
export type Paise = number;

export function assertPaise(value: number): Paise {
  if (!Number.isSafeInteger(value)) throw new Error(`Invalid paise amount: ${value}`);
  return value;
}

export function rupeesToPaise(rupees: number): Paise {
  return assertPaise(Math.round(rupees * 100));
}

/** Indian digit grouping: 1234567.89 → "₹12,34,567.89" (paise shown only when non-zero). */
export function formatINR(paise: Paise): string {
  assertPaise(paise);
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const s = String(rupees);
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${negative ? '-' : ''}₹${grouped}${rem ? `.${String(rem).padStart(2, '0')}` : ''}`;
}

/** Short form used on cards: 840000 rupees → "₹8.40 Lakh", 15000000 → "₹1.50 Crore". */
export function formatLakh(paise: Paise): string {
  const rupees = paise / 100;
  if (rupees >= 1_00_00_000) return `₹${(rupees / 1_00_00_000).toFixed(2)} Crore`;
  if (rupees >= 1_00_000) return `₹${(rupees / 1_00_000).toFixed(2)} Lakh`;
  return formatINR(paise);
}

/**
 * Monthly EMI in paise for a loan principal (paise), annual rate in basis points and tenure in months.
 * EMI = P·r·(1+r)^n / ((1+r)^n − 1), rounded to the nearest paise.
 */
export function emiPaise(principal: Paise, annualRateBps: number, months: number): Paise {
  if (months <= 0) throw new Error('months must be positive');
  if (annualRateBps === 0) return Math.round(principal / months);
  const r = annualRateBps / 10_000 / 12;
  const f = Math.pow(1 + r, months);
  return Math.round((principal * r * f) / (f - 1));
}
