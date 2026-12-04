/**
 * Phase 3 domain rules: valuation, routing eligibility, and the purchase / inventory / finance
 * state machines. Pure functions; the API is the authority that applies them.
 * See docs/architecture/03-lifecycle-and-routing.md §3–4 and 07-finance.md.
 */
import { defineMachine } from './state-machine';

// ------------------------------------------------------------------ state machines
export const PURCHASE_OFFER_STATES = ['draft', 'pending_approval', 'sent', 'accepted', 'rejected', 'countered', 'expired', 'withdrawn'] as const;
export type PurchaseOfferStatus = (typeof PURCHASE_OFFER_STATES)[number];
export type PurchaseOfferEvent = 'submit_for_approval' | 'approve' | 'send' | 'accept' | 'reject' | 'counter' | 'expire' | 'withdraw';

export const purchaseOfferMachine = defineMachine<PurchaseOfferStatus, PurchaseOfferEvent>({
  name: 'purchase_offer',
  initial: 'draft',
  states: PURCHASE_OFFER_STATES,
  terminal: ['accepted', 'rejected', 'countered', 'expired', 'withdrawn'],
  transitions: [
    { from: 'draft', event: 'submit_for_approval', to: 'pending_approval', permission: 'acquisition.offer.manage' },
    { from: 'pending_approval', event: 'approve', to: 'draft', permission: 'acquisition.offer.approve' },
    { from: 'draft', event: 'send', to: 'sent', permission: 'acquisition.offer.manage' },
    { from: 'sent', event: 'accept', to: 'accepted' },
    { from: 'sent', event: 'reject', to: 'rejected' },
    { from: 'sent', event: 'counter', to: 'countered' },
    { from: 'sent', event: 'expire', to: 'expired' },
    { from: ['draft', 'pending_approval', 'sent'], event: 'withdraw', to: 'withdrawn', permission: 'acquisition.offer.manage' },
  ],
});

export const PURCHASE_ORDER_STATES = ['documents_pending', 'ready_for_payment', 'paid', 'completed', 'cancelled'] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATES)[number];
export const purchaseOrderMachine = defineMachine<PurchaseOrderStatus, 'documents_verified' | 'payments_done' | 'complete' | 'cancel'>({
  name: 'purchase_order',
  initial: 'documents_pending',
  states: PURCHASE_ORDER_STATES,
  terminal: ['completed', 'cancelled'],
  transitions: [
    { from: 'documents_pending', event: 'documents_verified', to: 'ready_for_payment' },
    { from: 'ready_for_payment', event: 'payments_done', to: 'paid' },
    { from: 'paid', event: 'complete', to: 'completed', permission: 'acquisition.po.manage' },
    { from: ['documents_pending', 'ready_for_payment'], event: 'cancel', to: 'cancelled', permission: 'acquisition.po.manage' },
  ],
});

/**
 * Payouts. Manual: approved → mark_paid (UTR typed by finance). Automated (RazorpayX): approved → send →
 * processing → processed (paid, UTR from the bank) | fail (failed; send again or cancel). A paid payout the
 * bank returns is reversed (money back, liability restored, a new payout is needed).
 */
export const payoutMachine = defineMachine<
  'pending_approval' | 'approved' | 'processing' | 'paid' | 'failed' | 'reversed' | 'cancelled',
  'approve' | 'mark_paid' | 'send' | 'processed' | 'fail' | 'reverse' | 'cancel'
>({
  name: 'payout',
  initial: 'pending_approval',
  states: ['pending_approval', 'approved', 'processing', 'paid', 'failed', 'reversed', 'cancelled'],
  terminal: ['reversed', 'cancelled'],
  transitions: [
    { from: 'pending_approval', event: 'approve', to: 'approved', permission: 'finance.payout.manage' },
    { from: 'approved', event: 'mark_paid', to: 'paid', permission: 'finance.payout.manage' },
    { from: ['approved', 'failed'], event: 'send', to: 'processing', permission: 'finance.payout.manage' },
    { from: 'processing', event: 'processed', to: 'paid', permission: 'finance.payout.manage' },
    { from: 'processing', event: 'fail', to: 'failed', permission: 'finance.payout.manage' },
    { from: 'paid', event: 'reverse', to: 'reversed', permission: 'finance.payout.manage' },
    { from: ['pending_approval', 'approved', 'failed'], event: 'cancel', to: 'cancelled', permission: 'finance.payout.manage' },
  ],
});

export const expenseMachine = defineMachine<'submitted' | 'approved' | 'rejected', 'approve' | 'reject'>({
  name: 'expense',
  initial: 'submitted',
  states: ['submitted', 'approved', 'rejected'],
  terminal: ['approved', 'rejected'],
  transitions: [
    { from: 'submitted', event: 'approve', to: 'approved', permission: 'finance.expense.approve' },
    { from: 'submitted', event: 'reject', to: 'rejected', permission: 'finance.expense.approve' },
  ],
});

export const INVENTORY_UNIT_STATES = ['received', 'refurbishing', 'ready', 'listed', 'reserved', 'in_auction', 'sold', 'closed'] as const;
export type InventoryUnitStatus = (typeof INVENTORY_UNIT_STATES)[number];
export const inventoryUnitMachine = defineMachine<
  InventoryUnitStatus,
  'start_refurb' | 'mark_ready' | 'reopen_refurb' | 'list' | 'unlist' | 'reserve' | 'release' | 'sell' | 'auction' | 'auction_ended' | 'sell_to_dealer'
>({
  name: 'inventory_unit',
  initial: 'received',
  states: INVENTORY_UNIT_STATES,
  terminal: ['closed'],
  transitions: [
    { from: 'received', event: 'start_refurb', to: 'refurbishing', permission: 'inventory.manage' },
    { from: ['received', 'refurbishing'], event: 'mark_ready', to: 'ready', permission: 'inventory.manage' },
    { from: 'ready', event: 'reopen_refurb', to: 'refurbishing', permission: 'inventory.manage' },
    // driven by the listing / reservation / sale workflows
    { from: 'ready', event: 'list', to: 'listed' },
    { from: 'listed', event: 'unlist', to: 'ready' },
    { from: 'listed', event: 'reserve', to: 'reserved' },
    { from: 'reserved', event: 'release', to: 'listed' },
    { from: 'reserved', event: 'sell', to: 'sold' },
    // aged stock disposed of through a dealer auction
    { from: 'ready', event: 'auction', to: 'in_auction' },
    { from: 'in_auction', event: 'auction_ended', to: 'ready' },
    { from: 'in_auction', event: 'sell_to_dealer', to: 'sold' },
  ],
});

// ------------------------------------------------------------------ valuation
export interface ValuationConfig {
  holding_cost_paise: number;
  target_margin_bps: number;
  refurb_paise: { minor: number; major: number; damage_1: number; damage_2: number; damage_3: number; tyre_below_4mm: number };
}

export interface ReportFacts {
  overallScore: number;
  retailEligible: boolean;
  redFlags: string[];
  /** severity per checklist item after QC adjustments */
  answers: { severity: string | null }[];
  damages: { severity: number }[];
  tyres: { position: string; tread_mm: number }[];
}

/** Refurbishment estimate from inspection findings (cost table is config, tuned by the pricing team). */
export function estimateRefurb(cfg: ValuationConfig, r: Pick<ReportFacts, 'answers' | 'damages' | 'tyres'>) {
  const lines: { reason: string; paise: number }[] = [];
  const minor = r.answers.filter((a) => a.severity === 'minor').length;
  const major = r.answers.filter((a) => a.severity === 'major').length;
  if (minor) lines.push({ reason: `${minor} minor finding(s)`, paise: minor * cfg.refurb_paise.minor });
  if (major) lines.push({ reason: `${major} major finding(s)`, paise: major * cfg.refurb_paise.major });
  for (const sev of [1, 2, 3] as const) {
    const n = r.damages.filter((d) => d.severity === sev).length;
    if (n) lines.push({ reason: `${n} body damage(s), severity ${sev}`, paise: n * cfg.refurb_paise[`damage_${sev}`] });
  }
  const worn = r.tyres.filter((t) => t.position !== 'spare' && t.tread_mm < 4).length;
  if (worn) lines.push({ reason: `${worn} tyre(s) below 4 mm`, paise: worn * cfg.refurb_paise.tyre_below_4mm });
  return { totalPaise: lines.reduce((s, l) => s + l.paise, 0), lines };
}

/**
 * Maximum we can pay and still hit the target margin:
 *   max_purchase = retail − refurb − holding − retail × target_margin
 * Rounded down to the nearest ₹1,000.
 */
export function maxPurchasePrice(retailPaise: number, refurbPaise: number, holdingPaise: number, targetMarginBps: number): number {
  const raw = retailPaise - refurbPaise - holdingPaise - Math.round((retailPaise * targetMarginBps) / 10_000);
  return Math.max(0, Math.floor(raw / 1_00_000) * 1_00_000);
}

/** Margin (basis points of retail) if we buy at `purchasePaise`. */
export function marginBps(retailPaise: number, refurbPaise: number, holdingPaise: number, purchasePaise: number): number {
  if (retailPaise <= 0) return 0;
  return Math.round(((retailPaise - refurbPaise - holdingPaise - purchasePaise) / retailPaise) * 10_000);
}

// ------------------------------------------------------------------ routing
/** Route 3: the owner sells through a Trust Drive listing (the inspection report is the brand promise, D9). */
function ownerRoute(cfg: RoutingRules['owner_listing'], f: RoutingFacts): RouteResult {
  const failed: string[] = [];
  if (!f.report) failed.push('No approved inspection report');
  else {
    if (f.report.redFlags.length) failed.push(`Red flags: ${f.report.redFlags.join(', ')}`);
    if (f.report.overallScore < (cfg.min_overall_score ?? 0)) failed.push(`Score ${f.report.overallScore} below ${cfg.min_overall_score}`);
  }
  return { route: 'owner_listing', eligible: failed.length === 0, failed };
}

/** Route 4: fixed price to verified dealers (fallback when retail/owner listing is unfit). */
function tradeRoute(cfg: RoutingRules['trade_listing'], f: RoutingFacts): RouteResult {
  const failed: string[] = [];
  if (!f.report) failed.push('No approved inspection report');
  const needed = cfg.min_active_dealers ?? 1;
  if ((f.activeDealers ?? 0) < needed) failed.push(`Needs at least ${needed} active dealer(s) in this city`);
  return { route: 'trade_listing', eligible: failed.length === 0, failed };
}

function auctionRoute(cfg: RoutingRules['dealer_auction'], f: RoutingFacts): RouteResult {
  const failed: string[] = [];
  if (!f.report) failed.push('No approved inspection report');
  else if (f.report.overallScore < (cfg.min_overall_score ?? 0)) failed.push(`Score ${f.report.overallScore} below ${cfg.min_overall_score}`);
  const needed = cfg.min_active_dealers ?? 1;
  if ((f.activeDealers ?? 0) < needed) failed.push(`Needs at least ${needed} active dealers in this city (${f.activeDealers ?? 0} now)`);
  return { route: 'dealer_auction', eligible: failed.length === 0, failed };
}

export const ROUTES = ['direct_purchase', 'dealer_auction', 'owner_listing', 'trade_listing'] as const;
export type Route = (typeof ROUTES)[number];

export interface RoutingRules {
  direct_purchase: {
    max_age_years: number;
    max_km: number;
    min_overall_score: number;
    require_retail_eligible: boolean;
    min_margin_bps: number;
    seller_expectation_tolerance_bps: number;
  };
  dealer_auction: { available: boolean; available_note?: string; min_overall_score?: number; min_active_dealers?: number };
  owner_listing: { available: boolean; available_note?: string; min_overall_score?: number };
  trade_listing: { available: boolean; available_note?: string; min_active_dealers?: number };
  valuation: ValuationConfig;
}

export interface RoutingFacts {
  mfgYear: number | null;
  currentYear: number;
  km: number | null;
  report: { overallScore: number; retailEligible: boolean; redFlags: string[] } | null;
  retailPaise: number;
  refurbPaise: number;
  holdingPaise: number;
  maxPurchasePaise: number;
  sellerExpectationPaise: number | null;
  /** Active, eligible dealers operating in the case's city (dealer auctions). */
  activeDealers?: number;
}

export interface RouteResult {
  route: Route;
  eligible: boolean;
  failed: string[];
  /** Expected margin (bps of retail) for direct purchase at the price we would actually pay. */
  margin_bps?: number;
  note?: string;
}

/**
 * Hard eligibility per route + a recommendation. A human makes the decision
 * (docs/architecture/03-lifecycle-and-routing.md §3.4); overriding an ineligible route needs a
 * separate permission and a reason.
 */
export function evaluateRoutes(rules: RoutingRules, f: RoutingFacts): { results: RouteResult[]; recommended: Route | null } {
  const dp = rules.direct_purchase;
  const failed: string[] = [];
  if (!f.report) failed.push('No approved inspection report');
  else {
    if (f.report.redFlags.length) failed.push(`Red flags: ${f.report.redFlags.join(', ')}`);
    if (dp.require_retail_eligible && !f.report.retailEligible) failed.push('Inspection says not eligible for retail');
    if (f.report.overallScore < dp.min_overall_score) failed.push(`Score ${f.report.overallScore} below ${dp.min_overall_score}`);
  }
  if (f.mfgYear === null) failed.push('Manufacturing year unknown (fill in vehicle details)');
  else if (f.currentYear - f.mfgYear > dp.max_age_years) failed.push(`Older than ${dp.max_age_years} years`);
  if (f.km === null) failed.push('Odometer reading unknown');
  else if (f.km > dp.max_km) failed.push(`More than ${dp.max_km.toLocaleString('en-IN')} km`);

  const pricePaid = f.sellerExpectationPaise !== null ? Math.min(f.sellerExpectationPaise, f.maxPurchasePaise) : f.maxPurchasePaise;
  const margin = marginBps(f.retailPaise, f.refurbPaise, f.holdingPaise, pricePaid);
  if (f.maxPurchasePaise <= 0) failed.push('Valuation leaves no room to buy at a margin');
  else if (margin < dp.min_margin_bps) failed.push(`Margin ${(margin / 100).toFixed(1)}% below ${(dp.min_margin_bps / 100).toFixed(1)}%`);
  if (f.sellerExpectationPaise !== null) {
    const ceiling = f.maxPurchasePaise * (1 + dp.seller_expectation_tolerance_bps / 10_000);
    if (f.sellerExpectationPaise > ceiling) failed.push('Seller expects more than our maximum purchase price');
  }

  const unavailable = (route: Route, cfg: { available: boolean; available_note?: string }): RouteResult => ({
    route,
    eligible: false,
    failed: cfg.available ? [] : ['Not available yet'],
    ...(cfg.available_note ? { note: cfg.available_note } : {}),
  });

  const results: RouteResult[] = [
    { route: 'direct_purchase', eligible: failed.length === 0, failed, margin_bps: margin },
    rules.dealer_auction.available ? auctionRoute(rules.dealer_auction, f) : unavailable('dealer_auction', rules.dealer_auction),
    rules.owner_listing.available ? ownerRoute(rules.owner_listing, f) : unavailable('owner_listing', rules.owner_listing),
    rules.trade_listing.available ? tradeRoute(rules.trade_listing, f) : unavailable('trade_listing', rules.trade_listing),
  ];
  const recommended = results.find((r) => r.eligible)?.route ?? null;
  return { results, recommended };
}
