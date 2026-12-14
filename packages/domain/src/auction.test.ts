import { describe, expect, it } from 'vitest';
import { auctionMachine, bidRejection, buyingLimit, commissionFor, DEALER_TRIAL_POLICY, dealerIneligibility, dealerMachine, dealerTrialActive, evaluateRoutes, findTransition, minimumBid, rankBids, type CommissionRule, type RoutingRules } from './index';

const premium: CommissionRule = {
  id: 'r1',
  code: 'auction_buyer_premium',
  version: 1,
  basis: 'slab',
  slabs: [
    { up_to_paise: 30000000, flat_paise: 500000 },
    { up_to_paise: 60000000, flat_paise: 800000 },
    { up_to_paise: 100000000, flat_paise: 1200000 },
    { up_to_paise: null, rate_bps: 150 },
  ],
  rate_bps: null,
  flat_paise: null,
  min_paise: null,
  max_paise: 2500000,
  gst_rate_bps: 1800,
};

describe('auction bidding', () => {
  const base = {
    now: new Date('2026-12-02T10:00:00Z'),
    startAt: new Date('2026-12-02T09:00:00Z'),
    endAt: new Date('2026-12-02T12:00:00Z'),
    status: 'live',
    startPricePaise: 40000000,
    minIncrementPaise: 200000,
    ownPreviousPaise: null,
    amountPaise: 40000000,
  };

  it('accepts a first bid at the start price and re-bids above own bid + increment', () => {
    expect(bidRejection(base)).toBeNull();
    expect(bidRejection({ ...base, ownPreviousPaise: 41000000, amountPaise: 41200000 })).toBeNull();
    expect(bidRejection({ ...base, ownPreviousPaise: 41000000, amountPaise: 41100000 })?.code).toBe('BID_TOO_LOW');
    expect(minimumBid(40000000, 200000, 41000000)).toBe(41200000);
  });

  it('rejects bids below the start price, not in thousands, before the start or at/after the deadline', () => {
    expect(bidRejection({ ...base, amountPaise: 39900000 })?.code).toBe('BID_TOO_LOW');
    expect(bidRejection({ ...base, amountPaise: 40050000 })?.code).toBe('BID_INVALID');
    expect(bidRejection({ ...base, now: new Date('2026-12-02T08:59:59Z') })?.code).toBe('AUCTION_NOT_LIVE');
    expect(bidRejection({ ...base, now: base.endAt })?.code).toBe('AUCTION_NOT_LIVE');
    expect(bidRejection({ ...base, status: 'closed' })?.code).toBe('AUCTION_NOT_LIVE');
  });

  it('ranks by amount, then the earlier bid wins a tie', () => {
    const ranked = rankBids([
      { id: 'a', amount_paise: 45000000, placed_at: '2026-12-02T10:05:00Z' },
      { id: 'b', amount_paise: 46000000, placed_at: '2026-12-02T10:06:00Z' },
      { id: 'c', amount_paise: 46000000, placed_at: '2026-12-02T10:01:00Z' },
    ]);
    expect(ranked.map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });

  it('auction lifecycle: a defaulted winner sends the auction back to the seller', () => {
    expect(findTransition(auctionMachine, 'awarded', 'winner_defaulted')?.to).toBe('awaiting_seller');
    expect(findTransition(auctionMachine, 'closed', 'award')).toBeUndefined();
    expect(findTransition(auctionMachine, 'awarded', 'cancel')).toBeUndefined();
  });
});

describe('dealer eligibility', () => {
  const ok = { status: 'active', depositHeldPaise: 2500000, depositRequiredPaise: 2500000, operatingCityIds: ['blr'], openAwards: 0 };
  it('needs active status, full deposit, the city and limited exposure', () => {
    expect(dealerIneligibility(ok, 'blr')).toEqual([]);
    expect(dealerIneligibility({ ...ok, depositHeldPaise: 1000000 }, 'blr')).toHaveLength(1);
    expect(dealerIneligibility({ ...ok, status: 'suspended', operatingCityIds: ['hyd'] }, 'blr')).toHaveLength(2);
    expect(dealerIneligibility({ ...ok, openAwards: 3 }, 'blr')).toHaveLength(1);
  });
});

describe('dealer onboarding and free trial', () => {
  const now = new Date('2026-12-14T10:00:00Z');
  const later = new Date('2026-12-16T10:00:00Z');
  const trial = { status: 'onboarding', depositHeldPaise: 0, depositRequiredPaise: 10_000_00, operatingCityIds: ['blr'], openAwards: 0, trialEndsAt: later, now };

  it('onboarding → applied by the dealer (submit); ops activate or reject', () => {
    expect(findTransition(dealerMachine, 'onboarding', 'submit')?.to).toBe('applied');
    expect(findTransition(dealerMachine, 'onboarding', 'activate')).toBeUndefined();
    expect(findTransition(dealerMachine, 'onboarding', 'reject')?.permission).toBe('dealer.manage');
    expect(findTransition(dealerMachine, 'applied', 'activate')?.to).toBe('active');
  });

  it('a running trial needs no deposit, keeps the city rule and allows one unfinished win', () => {
    expect(dealerTrialActive(trial)).toBe(true);
    expect(dealerTrialActive({ ...trial, status: 'applied' })).toBe(true);
    expect(dealerTrialActive({ ...trial, status: 'active' })).toBe(false);
    expect(dealerIneligibility(trial, 'blr')).toEqual([]);
    expect(dealerIneligibility(trial, 'hyd')).toEqual(['Does not operate in this city']);
    expect(dealerIneligibility({ ...trial, openAwards: DEALER_TRIAL_POLICY.maxOpenAwards }, 'blr')).toHaveLength(1);
  });

  it('after the trial (or before it starts) bidding needs onboarding, review and the deposit', () => {
    expect(dealerIneligibility({ ...trial, trialEndsAt: now }, 'blr')).toEqual(['Free trial ended: complete onboarding in the Trust Drive Partners app', 'Security deposit below the required amount']);
    expect(dealerIneligibility({ ...trial, trialEndsAt: null }, 'blr')[0]).toMatch(/start your free trial/);
  });

  it('the trial limit is a floor on the buying limit', () => {
    expect(buyingLimit(0, null, DEALER_TRIAL_POLICY.buyingLimitPaise)).toBe(DEALER_TRIAL_POLICY.buyingLimitPaise);
    expect(buyingLimit(10_000_00, 40, 0)).toBe(4_00_000_00);
  });
});

describe('commission', () => {
  it('buyer premium slabs and the percentage cap', () => {
    expect(commissionFor(premium, 25000000)).toBe(500000); // ₹2.5 L → ₹5,000
    expect(commissionFor(premium, 30000000)).toBe(500000); // boundary inclusive
    expect(commissionFor(premium, 45000000)).toBe(800000);
    expect(commissionFor(premium, 90000000)).toBe(1200000);
    expect(commissionFor(premium, 120000000)).toBe(1800000); // 1.5% of ₹12 L
    expect(commissionFor(premium, 400000000)).toBe(2500000); // capped at ₹25,000
  });
});

describe('routing with dealer auctions', () => {
  const rules = {
    direct_purchase: { max_age_years: 10, max_km: 120000, min_overall_score: 6, require_retail_eligible: true, min_margin_bps: 800, seller_expectation_tolerance_bps: 500 },
    dealer_auction: { available: true, min_overall_score: 4, min_active_dealers: 2 },
    owner_listing: { available: false },
    trade_listing: { available: false },
    valuation: { holding_cost_paise: 1500000, target_margin_bps: 1000, refurb_paise: { minor: 0, major: 0, damage_1: 0, damage_2: 0, damage_3: 0, tyre_below_4mm: 0 } },
  } as RoutingRules;
  const facts = {
    mfgYear: 2012,
    currentYear: 2026,
    km: 150000,
    report: { overallScore: 5, retailEligible: false, redFlags: [] },
    retailPaise: 30000000,
    refurbPaise: 0,
    holdingPaise: 1500000,
    maxPurchasePaise: 25000000,
    sellerExpectationPaise: null,
    activeDealers: 2,
  };

  it('an old car that fails direct purchase is recommended for auction when enough dealers are active', () => {
    const r = evaluateRoutes(rules, facts);
    expect(r.results.find((x) => x.route === 'direct_purchase')!.eligible).toBe(false);
    expect(r.recommended).toBe('dealer_auction');
  });

  it('auction needs enough dealers and the minimum score', () => {
    const r = evaluateRoutes(rules, { ...facts, activeDealers: 1, report: { overallScore: 3, retailEligible: false, redFlags: [] } });
    expect(r.results.find((x) => x.route === 'dealer_auction')!.failed).toHaveLength(2);
    expect(r.recommended).toBeNull();
  });
});
