import { describe, expect, it } from 'vitest';
import { describeSearch, matchesSearch, priceDrop, type CarFacts } from './alerts';

const car: CarFacts = { citySlug: 'bengaluru', cityName: 'Bengaluru', make: 'Hyundai', fuel: 'diesel', transmission: 'manual', pricePaise: 7_50_000_00, year: 2020, km: 48_000 };

describe('saved searches and price alerts', () => {
  it('matching', () => {
    expect(matchesSearch({}, car)).toBe(true);
    expect(matchesSearch({ city: 'Bengaluru', make: 'hyundai', fuel: 'DIESEL', price_max: 8_00_000_00, year_min: 2019, km_max: 60_000 }, car)).toBe(true);
    expect(matchesSearch({ city: 'pune' }, car)).toBe(false);
    expect(matchesSearch({ price_max: 7_00_000_00 }, car)).toBe(false);
    expect(matchesSearch({ price_min: 8_00_000_00 }, car)).toBe(false);
    expect(matchesSearch({ year_min: 2021 }, car)).toBe(false);
    expect(matchesSearch({ km_max: 40_000 }, car)).toBe(false);
    expect(matchesSearch({ transmission: 'automatic' }, car)).toBe(false);
    expect(matchesSearch({ year_min: 2010 }, { ...car, year: null })).toBe(false);
  });

  it('names and price drops', () => {
    expect(describeSearch({ make: 'hyundai', fuel: 'diesel', price_max: 8_00_000_00, city: 'bengaluru' })).toBe('Hyundai · diesel · under ₹8 L · Bengaluru');
    expect(describeSearch({ price_min: 3_50_000_00, price_max: 12_00_000_00 })).toBe('₹3.5 L–₹12 L');
    expect(describeSearch({})).toBe('All cars');
    expect(priceDrop(7_50_000_00, 7_20_000_00)).toEqual({ amount: 30_000_00, share: 4 });
    expect(priceDrop(7_50_000_00, 7_60_000_00)).toBeNull();
  });
});
