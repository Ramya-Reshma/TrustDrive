/** Saved searches and price alerts for buyers. */

export const ALERT_POLICY = {
  maxSavedSearches: 10,
  /** At most this many search/price alerts per person per day (the rest wait for tomorrow's listings). */
  maxAlertsPerDay: 5,
} as const;

export interface SearchFilters {
  city?: string;
  make?: string;
  fuel?: string;
  transmission?: 'manual' | 'automatic';
  price_min?: number;
  price_max?: number;
  year_min?: number;
  km_max?: number;
}

export interface CarFacts {
  citySlug: string;
  cityName: string;
  make: string | null;
  fuel: string | null;
  transmission: string | null;
  pricePaise: number;
  year: number | null;
  km: number | null;
}

export function matchesSearch(f: SearchFilters, car: CarFacts): boolean {
  const eq = (a: string | undefined, b: string | null) => !a || (!!b && a.toLowerCase() === b.toLowerCase());
  if (f.city && f.city.toLowerCase() !== car.citySlug.toLowerCase() && f.city.toLowerCase() !== car.cityName.toLowerCase()) return false;
  if (!eq(f.make, car.make) || !eq(f.fuel, car.fuel) || !eq(f.transmission, car.transmission)) return false;
  if (f.price_min !== undefined && car.pricePaise < f.price_min) return false;
  if (f.price_max !== undefined && car.pricePaise > f.price_max) return false;
  if (f.year_min !== undefined && (car.year === null || car.year < f.year_min)) return false;
  if (f.km_max !== undefined && (car.km === null || car.km > f.km_max)) return false;
  return true;
}

const lakh = (p: number) => {
  const l = p / 1_00_000_00;
  return `₹${l >= 10 ? Math.round(l) : Math.round(l * 10) / 10} L`;
};

/** A short name for a search when the buyer does not give one: "Hyundai · diesel · under ₹8 L · Bengaluru". */
export function describeSearch(f: SearchFilters): string {
  const parts: string[] = [];
  if (f.make) parts.push(f.make[0]!.toUpperCase() + f.make.slice(1));
  if (f.fuel) parts.push(f.fuel);
  if (f.transmission) parts.push(f.transmission);
  if (f.price_min !== undefined && f.price_max !== undefined) parts.push(`${lakh(f.price_min)}–${lakh(f.price_max)}`);
  else if (f.price_max !== undefined) parts.push(`under ${lakh(f.price_max)}`);
  else if (f.price_min !== undefined) parts.push(`over ${lakh(f.price_min)}`);
  if (f.year_min !== undefined) parts.push(`${f.year_min} or newer`);
  if (f.km_max !== undefined) parts.push(`under ${f.km_max.toLocaleString('en-IN')} km`);
  if (f.city) parts.push(f.city[0]!.toUpperCase() + f.city.slice(1));
  return parts.length ? parts.join(' · ') : 'All cars';
}

/** A price change worth telling people about: only drops. */
export function priceDrop(oldPaise: number, newPaise: number): { amount: number; share: number } | null {
  if (newPaise >= oldPaise) return null;
  return { amount: oldPaise - newPaise, share: Math.round(((oldPaise - newPaise) / oldPaise) * 1000) / 10 };
}
