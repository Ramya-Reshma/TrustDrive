import { describe, expect, it } from 'vitest';
import { addonChangeBlocker, addonIneligibility, coverEnds } from './addons';

describe('add-ons', () => {
  const now = new Date('2026-12-02');
  const warranty = { active: true, maxVehicleAgeYears: 7, maxKm: 100_000 };

  it('eligibility by age and km', () => {
    expect(addonIneligibility(warranty, { mfgYear: 2021, km: 42_000, now })).toEqual([]);
    expect(addonIneligibility(warranty, { mfgYear: 2016, km: 42_000, now })).toEqual(['Only for cars up to 7 years old']);
    expect(addonIneligibility(warranty, { mfgYear: 2021, km: 120_000, now })).toEqual(['Only for cars under 1,00,000 km']);
    expect(addonIneligibility({ active: false, maxVehicleAgeYears: null, maxKm: null }, { mfgYear: null, km: null, now })).toEqual(['No longer offered']);
    expect(addonIneligibility(warranty, { mfgYear: null, km: null, now })).toHaveLength(2);
  });

  it('cover period and change rules', () => {
    expect(coverEnds(new Date('2026-12-02T10:00:00Z'), 12).toISOString().slice(0, 10)).toBe('2027-12-01');
    expect(coverEnds(new Date('2026-01-31T00:00:00Z'), 1).toISOString().slice(0, 10)).toBe('2026-03-02');
    expect(addonChangeBlocker({ status: 'payment_pending', paidPaise: 1000, newTotalPaise: 5000 })).toBeNull();
    expect(addonChangeBlocker({ status: 'paid', paidPaise: 5000, newTotalPaise: 5000 })).toMatch(/before the sale is paid/);
    expect(addonChangeBlocker({ status: 'payment_pending', paidPaise: 6000, newTotalPaise: 5000 })).toMatch(/refund first/);
  });
});
