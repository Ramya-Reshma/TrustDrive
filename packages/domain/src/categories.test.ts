import { describe, expect, it } from 'vitest';
import { AUCTION_POLICY } from './auction';
import { categoryPolicy, specIssues, type AttributeDefinition } from './categories';
import { COMMERCE_POLICY } from './commerce';

describe('vehicle categories', () => {
  it('passenger keeps exactly today’s auction and reservation rules; an unknown category is an error', () => {
    const p = categoryPolicy('passenger');
    expect(p.auction).toBe(AUCTION_POLICY);
    expect(p.reservationDepositPaise).toBe(COMMERCE_POLICY.reservationDepositPaise);
    expect(() => categoryPolicy('truck')).toThrow('truck');
  });

  it('builds the spec check from the definitions', () => {
    const defs: AttributeDefinition[] = [
      { code: 'body_type', type: 'choice', options: ['suv', 'sedan'], required: true },
      { code: 'seats', type: 'number', min: 1, max: 12, required: false },
      { code: 'sunroof', type: 'boolean', required: false },
      { code: 'note', type: 'text', required: false },
    ];
    expect(specIssues(defs, { body_type: 'suv', seats: 5, sunroof: true, note: 'x' })).toEqual([]);
    expect(specIssues(defs, { body_type: 'suv' })).toEqual([]);
    for (const bad of [{}, { body_type: 'tipper' }, { body_type: 'suv', seats: 40 }, { body_type: 'suv', payload_kg: 900 }]) expect(specIssues(defs, bad)).not.toEqual([]);
  });
});
