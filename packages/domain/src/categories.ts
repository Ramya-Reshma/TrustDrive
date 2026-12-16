/**
 * Vehicle categories (docs/architecture/12-vehicle-categories.md). Only `passenger` exists at launch; a new category
 * adds a database row, its attribute definitions, an inspection template and a policy here.
 */
import { AUCTION_POLICY } from './auction';
import { COMMERCE_POLICY } from './commerce';

export interface CategoryPolicy {
  auction: typeof AUCTION_POLICY;
  reservationDepositPaise: number;
}

const POLICIES: Record<string, CategoryPolicy> = {
  passenger: { auction: AUCTION_POLICY, reservationDepositPaise: COMMERCE_POLICY.reservationDepositPaise },
};

/** The rules for a vehicle's category. A category without rules is a programming error, never a silent default. */
export function categoryPolicy(code: string): CategoryPolicy {
  const p = POLICIES[code];
  if (!p) throw new Error(`No rules for vehicle category "${code}"`);
  return p;
}

export interface AttributeDefinition {
  code: string;
  type: 'number' | 'choice' | 'boolean' | 'text';
  required: boolean;
  min?: number | null;
  max?: number | null;
  options?: readonly string[] | null;
}

/** What is wrong with a vehicle's `specs` under its category's definitions (empty = valid). Unknown attributes are refused. */
export function specIssues(definitions: readonly AttributeDefinition[], specs: Record<string, unknown>): string[] {
  const known = new Set(definitions.map((d) => d.code));
  const issues = Object.keys(specs).filter((k) => !known.has(k)).map((k) => `${k}: not an attribute of this category`);
  for (const d of definitions) {
    const v = specs[d.code];
    if (v === undefined) {
      if (d.required) issues.push(`${d.code}: required`);
    } else if (!fits(d, v)) issues.push(`${d.code}: not a valid value`);
  }
  return issues;
}

function fits(d: AttributeDefinition, v: unknown): boolean {
  if (d.type === 'number') return typeof v === 'number' && Number.isFinite(v) && (d.min == null || v >= d.min) && (d.max == null || v <= d.max);
  if (d.type === 'boolean') return typeof v === 'boolean';
  if (typeof v !== 'string') return false;
  if (d.type === 'choice') return !!d.options?.includes(v);
  return v.trim().length >= 1 && v.length <= 200;
}

// ---------------------------------------------------------------- search filters (data per category)
export interface SearchFilterConfig {
  category: string;
  fuels: { value: string; label: string }[];
  transmissions: { value: 'manual' | 'automatic'; label: string }[];
  /** Budget caps in paise; the first entry means no cap. */
  budgets: { value: string; label: string }[];
  sorts: { value: 'newest' | 'price_asc' | 'price_desc' | 'km_asc' | 'year_desc'; label: string }[];
}

const SEARCH: Record<string, SearchFilterConfig> = {
  passenger: {
    category: 'passenger',
    fuels: [
      { value: 'petrol', label: 'Petrol' },
      { value: 'diesel', label: 'Diesel' },
      { value: 'cng', label: 'CNG' },
      { value: 'electric', label: 'Electric' },
    ],
    transmissions: [
      { value: 'manual', label: 'Manual' },
      { value: 'automatic', label: 'Automatic' },
    ],
    budgets: [
      { value: '', label: 'Any budget' },
      { value: '50000000', label: 'Under ₹5 lakh' },
      { value: '80000000', label: 'Under ₹8 lakh' },
      { value: '120000000', label: 'Under ₹12 lakh' },
      { value: '200000000', label: 'Under ₹20 lakh' },
    ],
    sorts: [
      { value: 'newest', label: 'Newest first' },
      { value: 'price_asc', label: 'Price: low to high' },
      { value: 'price_desc', label: 'Price: high to low' },
      { value: 'km_asc', label: 'Lowest km' },
      { value: 'year_desc', label: 'Newest model year' },
    ],
  },
};

/** The search filters a category offers. Add a category by adding an entry; the customer site reads this, not its own list. */
export function searchFilterConfig(code = 'passenger'): SearchFilterConfig {
  const c = SEARCH[code];
  if (!c) throw new Error(`No search filters for vehicle category "${code}"`);
  return c;
}
