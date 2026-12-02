/**
 * Payout rules: bank account checks, beneficiary name matching and when a payout may be sent.
 * Pure functions; the API supplies the facts and the provider (RazorpayX or simulated) moves the money.
 */

export const PAYOUT_POLICY = {
  /** Registered name (from the penny drop) must match the payee at least this well. */
  nameMatchMin: 0.75,
  /** A bank account a person added or changed themselves cannot receive money for this long (account takeover). */
  selfAddedCoolingHours: 24,
  /** Above this, RTGS; otherwise IMPS (instant, any time). Paise. */
  impsMaxPaise: 5_00_000_00,
  /** Automatic attempts before finance must look at a failed payout. */
  maxAttempts: 3,
} as const;

export function normalizeIfsc(input: string): string {
  return input.toUpperCase().replace(/\s/g, '');
}
export function isValidIfsc(ifsc: string): boolean {
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc);
}
export function normalizeAccountNumber(input: string): string {
  return input.replace(/[\s-]/g, '');
}
export function isValidAccountNumber(n: string): boolean {
  return /^\d{9,18}$/.test(n);
}
export const last4 = (n: string) => n.slice(-4);

const HONORIFICS = new Set(['MR', 'MRS', 'MS', 'MISS', 'DR', 'SHRI', 'SRI', 'SMT', 'KUM', 'M/S', 'MS.', 'PROF']);
const COMPANY_WORDS = new Set(['PVT', 'PRIVATE', 'LTD', 'LIMITED', 'LLP', 'CO', 'COMPANY', 'AND', '&', 'THE', 'INDIA']);

function tokens(name: string): string[] {
  return name
    .toUpperCase()
    .replace(/[^A-Z\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !HONORIFICS.has(t) && !COMPANY_WORDS.has(t));
}

/**
 * How well the bank's registered name matches the expected payee, 0..1. Order-insensitive; an initial
 * matches a full word that starts with it ("R RESHMA" ~ "RAMYA RESHMA"); honorifics and company suffixes
 * are ignored. The score is the share of the longer name's words that found a partner.
 */
export function nameMatchScore(expected: string, registered: string): number {
  const a = tokens(expected);
  const b = tokens(registered);
  if (!a.length || !b.length) return 0;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const used = new Set<number>();
  let matched = 0;
  for (const t of short) {
    let idx = long.findIndex((u, i) => !used.has(i) && u === t);
    if (idx < 0) idx = long.findIndex((u, i) => !used.has(i) && (t.length === 1 ? u.startsWith(t) : u.length === 1 && t.startsWith(u)));
    if (idx >= 0) {
      used.add(idx);
      matched += long[idx]!.length === 1 || t.length === 1 ? 0.75 : 1;
    }
  }
  return Math.round((matched / long.length) * 100) / 100;
}

export type BankAccountStatus = 'pending' | 'verified' | 'name_mismatch' | 'failed' | 'disabled';

export function verificationOutcome(expectedName: string, result: { valid: boolean; registeredName: string | null }): { status: BankAccountStatus; score: number | null } {
  if (!result.valid) return { status: 'failed', score: null };
  if (!result.registeredName) return { status: 'verified', score: null };
  const score = nameMatchScore(expectedName, result.registeredName);
  return { status: score >= PAYOUT_POLICY.nameMatchMin ? 'verified' : 'name_mismatch', score };
}

export function transferMode(amountPaise: number): 'IMPS' | 'RTGS' {
  return amountPaise <= PAYOUT_POLICY.impsMaxPaise ? 'IMPS' : 'RTGS';
}

export interface SendFacts {
  status: string;
  attempts: number;
  account: { status: BankAccountStatus; overridden: boolean; addedVia: 'self' | 'staff'; addedAt: Date; disabled: boolean } | null;
  now: Date;
}

/** Why a payout cannot be sent through the provider now (empty: it can). */
export function sendBlockers(f: SendFacts): string[] {
  const out: string[] = [];
  if (f.status !== 'approved' && f.status !== 'failed') out.push(`Payout is ${f.status.replace('_', ' ')}`);
  if (f.attempts >= PAYOUT_POLICY.maxAttempts) out.push(`Already tried ${f.attempts} times: check the account with the payee, then cancel and create a new payout`);
  if (!f.account) out.push('No bank account for this payee');
  else {
    if (f.account.disabled) out.push('The bank account was replaced or disabled');
    else if (f.account.status === 'name_mismatch' && !f.account.overridden) out.push('The bank’s name for this account does not match the payee');
    else if (f.account.status !== 'verified' && !(f.account.status === 'name_mismatch' && f.account.overridden)) out.push(`Bank account is ${f.account.status.replace('_', ' ')}`);
    const ageH = (f.now.getTime() - f.account.addedAt.getTime()) / 3_600_000;
    if (f.account.addedVia === 'self' && ageH < PAYOUT_POLICY.selfAddedCoolingHours) {
      out.push(`The payee changed their bank account ${Math.max(1, Math.round(ageH))} h ago; payouts wait ${PAYOUT_POLICY.selfAddedCoolingHours} h`);
    }
  }
  return out;
}

/** RazorpayX narration: up to 30 letters, digits and spaces. */
export function narration(text: string): string {
  return text.replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
}
