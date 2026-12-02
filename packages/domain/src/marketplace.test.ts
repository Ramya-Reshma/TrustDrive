import { describe, expect, it } from 'vitest';
import { commissionFor, evaluateRoutes, findTransition, listingMachine, tradePurchaseMachine, type CommissionRule, type RoutingRules } from './index';

const rules = {
  direct_purchase: { max_age_years: 10, max_km: 120000, min_overall_score: 6, require_retail_eligible: true, min_margin_bps: 800, seller_expectation_tolerance_bps: 500 },
  dealer_auction: { available: true, min_overall_score: 4, min_active_dealers: 2 },
  owner_listing: { available: true, min_overall_score: 6 },
  trade_listing: { available: true, min_active_dealers: 1 },
  valuation: { holding_cost_paise: 1500000, target_margin_bps: 1000, refurb_paise: { minor: 0, major: 0, damage_1: 0, damage_2: 0, damage_3: 0, tyre_below_4mm: 0 } },
} as RoutingRules;
const facts = {
  mfgYear: 2012,
  currentYear: 2026,
  km: 150000,
  report: { overallScore: 7, retailEligible: false, redFlags: [] as string[] },
  retailPaise: 30000000,
  refurbPaise: 0,
  holdingPaise: 1500000,
  maxPurchasePaise: 25000000,
  sellerExpectationPaise: null,
  activeDealers: 1,
};
const route = (r: ReturnType<typeof evaluateRoutes>, name: string) => r.results.find((x) => x.route === name)!;

describe('owner and trade routes', () => {
  it('owner listing needs a clean report above the score bar; trade needs a dealer', () => {
    const r = evaluateRoutes(rules, facts);
    expect(route(r, 'owner_listing').eligible).toBe(true);
    expect(route(r, 'trade_listing').eligible).toBe(true);
    expect(route(r, 'dealer_auction').eligible).toBe(false); // only one dealer
    const flagged = evaluateRoutes(rules, { ...facts, activeDealers: 0, report: { overallScore: 5, retailEligible: false, redFlags: ['flood_damage'] } });
    expect(route(flagged, 'owner_listing').failed).toHaveLength(2);
    expect(route(flagged, 'trade_listing').eligible).toBe(false);
  });
});

describe('listing lifecycle for owner and trade channels', () => {
  it('expire → renew, direct sale for owner listings, no direct sale once reserved', () => {
    expect(findTransition(listingMachine, 'published', 'expire')?.to).toBe('expired');
    expect(findTransition(listingMachine, 'expired', 'renew')?.to).toBe('published');
    expect(findTransition(listingMachine, 'published', 'sell_direct')?.to).toBe('sold');
    expect(findTransition(listingMachine, 'reserved', 'sell_direct')).toBeUndefined();
    expect(findTransition(listingMachine, 'expired', 'reserve')).toBeUndefined();
    expect(findTransition(tradePurchaseMachine, 'completed', 'cancel')).toBeUndefined();
  });

  it('owner success fee: 2% with a ₹5,000 floor and ₹15,000 cap', () => {
    const fee: CommissionRule = { id: 'f', code: 'owner_success_fee', version: 1, basis: 'percent', slabs: null, rate_bps: 200, flat_paise: null, min_paise: 500000, max_paise: 1500000, gst_rate_bps: 1800 };
    expect(commissionFor(fee, 20000000)).toBe(500000); // 2% of ₹2 L = ₹4,000 → floor ₹5,000
    expect(commissionFor(fee, 50000000)).toBe(1000000); // ₹10,000
    expect(commissionFor(fee, 120000000)).toBe(1500000); // capped
  });
});
