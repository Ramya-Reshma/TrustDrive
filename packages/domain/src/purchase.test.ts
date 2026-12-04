import { describe, expect, it } from 'vitest';
import {
  estimateRefurb,
  evaluateRoutes,
  marginBps,
  maxPurchasePrice,
  nextState,
  purchaseOfferMachine,
  purchaseOrderMachine,
  type RoutingFacts,
  type RoutingRules,
} from './index';

const valuation = {
  holding_cost_paise: 1500000,
  target_margin_bps: 1000,
  refurb_paise: { minor: 300000, major: 1500000, damage_1: 150000, damage_2: 500000, damage_3: 1500000, tyre_below_4mm: 350000 },
};
const rules: RoutingRules = {
  direct_purchase: { max_age_years: 10, max_km: 120000, min_overall_score: 6, require_retail_eligible: true, min_margin_bps: 800, seller_expectation_tolerance_bps: 500 },
  dealer_auction: { available: false, available_note: 'Phase 5' },
  owner_listing: { available: false },
  trade_listing: { available: false },
  valuation,
};
const facts = (over: Partial<RoutingFacts> = {}): RoutingFacts => ({
  mfgYear: 2020,
  currentYear: 2026,
  km: 42000,
  report: { overallScore: 9.4, retailEligible: true, redFlags: [] },
  retailPaise: 70000000, // ₹7,00,000
  refurbPaise: 1800000,
  holdingPaise: 1500000,
  maxPurchasePaise: maxPurchasePrice(70000000, 1800000, 1500000, 1000),
  sellerExpectationPaise: null,
  ...over,
});

describe('valuation', () => {
  it('estimates refurbishment from findings, damage and tyres', () => {
    const r = estimateRefurb(valuation, {
      answers: [{ severity: 'ok' }, { severity: 'minor' }, { severity: 'major' }],
      damages: [{ severity: 1 }, { severity: 3 }],
      tyres: [{ position: 'fl', tread_mm: 3 }, { position: 'fr', tread_mm: 6 }, { position: 'spare', tread_mm: 1 }],
    });
    expect(r.totalPaise).toBe(300000 + 1500000 + 150000 + 1500000 + 350000);
    expect(r.lines).toHaveLength(5);
  });

  it('computes the maximum purchase price rounded down to ₹1,000', () => {
    // 7,00,000 − 18,000 − 15,000 − 70,000 = 5,97,000
    expect(maxPurchasePrice(70000000, 1800000, 1500000, 1000)).toBe(59700000);
    expect(maxPurchasePrice(70012345, 0, 0, 0)).toBe(70000000);
    expect(maxPurchasePrice(1000000, 5000000, 0, 0)).toBe(0);
    expect(marginBps(70000000, 1800000, 1500000, 59700000)).toBe(1000);
  });
});

describe('routing', () => {
  it('recommends direct purchase for a clean, in-box car', () => {
    const { results, recommended } = evaluateRoutes(rules, facts());
    expect(recommended).toBe('direct_purchase');
    expect(results.find((r) => r.route === 'direct_purchase')).toMatchObject({ eligible: true, failed: [], margin_bps: 1000 });
    expect(results.filter((r) => r.route !== 'direct_purchase').every((r) => !r.eligible)).toBe(true);
  });

  it('lists every failed rule', () => {
    const { results, recommended } = evaluateRoutes(
      rules,
      facts({ mfgYear: 2012, km: 150000, report: { overallScore: 5, retailEligible: false, redFlags: ['flood_damage'] } }),
    );
    expect(recommended).toBeNull();
    const dp = results.find((r) => r.route === 'direct_purchase')!;
    expect(dp.eligible).toBe(false);
    expect(dp.failed).toHaveLength(5);
  });

  it('fails when the seller expects more than we can pay', () => {
    const f = facts();
    const dp = evaluateRoutes(rules, { ...f, sellerExpectationPaise: Math.round(f.maxPurchasePaise * 1.2) }).results[0]!;
    expect(dp.failed).toContain('Seller expects more than our maximum purchase price');
    // within the 5% tolerance it stays eligible
    expect(evaluateRoutes(rules, { ...f, sellerExpectationPaise: Math.round(f.maxPurchasePaise * 1.04) }).results[0]!.eligible).toBe(true);
  });

  it('requires vehicle details and an inspection report', () => {
    const dp = evaluateRoutes(rules, facts({ mfgYear: null, km: null, report: null })).results[0]!;
    expect(dp.failed).toEqual(expect.arrayContaining(['No approved inspection report', 'Manufacturing year unknown (fill in vehicle details)', 'Odometer reading unknown']));
  });
});

describe('purchase machines', () => {
  it('offer: draft → (approval) → sent → accepted', () => {
    expect(nextState(purchaseOfferMachine, 'draft', 'submit_for_approval')).toBe('pending_approval');
    expect(nextState(purchaseOfferMachine, 'pending_approval', 'approve')).toBe('draft');
    expect(nextState(purchaseOfferMachine, 'draft', 'send')).toBe('sent');
    expect(nextState(purchaseOfferMachine, 'sent', 'accept')).toBe('accepted');
    expect(() => nextState(purchaseOfferMachine, 'expired', 'accept')).toThrow();
  });

  it('purchase order: documents → payment → completed', () => {
    expect(nextState(purchaseOrderMachine, 'documents_pending', 'documents_verified')).toBe('ready_for_payment');
    expect(nextState(purchaseOrderMachine, 'ready_for_payment', 'payments_done')).toBe('paid');
    expect(nextState(purchaseOrderMachine, 'paid', 'complete')).toBe('completed');
    expect(() => nextState(purchaseOrderMachine, 'paid', 'cancel')).toThrow();
  });
});
