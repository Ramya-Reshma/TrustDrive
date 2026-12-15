/**
 * Phase 4 domain rules: listing / test drive / reservation / sale state machines and the
 * reservation + test-drive policies (decision D14: tunable defaults).
 * See docs/architecture/03-lifecycle-and-routing.md §8, 09-edge-cases.md.
 */
import { defineMachine } from './state-machine';

// ------------------------------------------------------------------ policies (D14 defaults)
export const COMMERCE_POLICY = {
  /** Refundable reservation deposit: ₹10,000. */
  reservationDepositPaise: 10_000_00,
  /** Time the customer has to complete the deposit payment before the hold lapses. */
  paymentHoldMinutes: 30,
  /** Hub test-drive slots: hourly, 10:00–18:00 IST, bookable from tomorrow up to 14 days ahead. */
  testDrive: { firstHour: 10, lastHour: 17, durationMinutes: 60, maxDaysAhead: 14 },
  /** Max live (pending/confirmed) reservations per customer. */
  maxLiveReservationsPerCustomer: 2,
};

// ------------------------------------------------------------------ state machines
export const LISTING_STATES = ['draft', 'published', 'reserved', 'sold', 'withdrawn', 'expired'] as const;
export type ListingStatus = (typeof LISTING_STATES)[number];
export const listingMachine = defineMachine<ListingStatus, 'publish' | 'reserve' | 'release' | 'sell' | 'sell_direct' | 'withdraw' | 'expire' | 'renew'>({
  name: 'listing',
  initial: 'draft',
  states: LISTING_STATES,
  terminal: ['sold', 'withdrawn'],
  transitions: [
    { from: 'draft', event: 'publish', to: 'published', permission: 'listing.manage' },
    { from: 'published', event: 'reserve', to: 'reserved' },
    { from: 'reserved', event: 'release', to: 'published' },
    { from: 'reserved', event: 'sell', to: 'sold' },
    // Owner listings: the seller sells to a buyer they met through us; no reservation step.
    { from: 'published', event: 'sell_direct', to: 'sold', permission: 'listing.manage' },
    { from: ['draft', 'published', 'expired'], event: 'withdraw', to: 'withdrawn', permission: 'listing.manage' },
    // Owner and trade listings run for a fixed period and can be renewed.
    { from: 'published', event: 'expire', to: 'expired' },
    { from: 'expired', event: 'renew', to: 'published', permission: 'listing.manage' },
  ],
});

/** Owner and trade listing policy (decisions D9/D10 defaults, ADR 0006). */
export const MARKETPLACE_POLICY = {
  /** Owner and trade listings run this long, then expire unless renewed. */
  listingDays: 30,
  tradeListingDays: 14,
  /** Renewal needs an inspection report no older than this. */
  reportMaxAgeDays: 90,
  /** Version of the owner listing agreement the seller accepts. */
  ownerTermsVersion: 'owner-listing-v1',
};

export const TRADE_PURCHASE_STATES = ['committed', 'completed', 'cancelled'] as const;
export type TradePurchaseStatus = (typeof TRADE_PURCHASE_STATES)[number];
export const tradePurchaseMachine = defineMachine<TradePurchaseStatus, 'complete' | 'cancel'>({
  name: 'trade_purchase',
  initial: 'committed',
  states: TRADE_PURCHASE_STATES,
  terminal: ['completed', 'cancelled'],
  transitions: [
    { from: 'committed', event: 'complete', to: 'completed', permission: 'listing.manage' },
    { from: 'committed', event: 'cancel', to: 'cancelled', permission: 'listing.manage' },
  ],
});

export const TEST_DRIVE_STATES = ['requested', 'confirmed', 'completed', 'no_show', 'cancelled'] as const;
export type TestDriveStatus = (typeof TEST_DRIVE_STATES)[number];
export const testDriveMachine = defineMachine<TestDriveStatus, 'confirm' | 'complete' | 'no_show' | 'cancel'>({
  name: 'test_drive',
  initial: 'requested',
  states: TEST_DRIVE_STATES,
  terminal: ['completed', 'no_show', 'cancelled'],
  transitions: [
    { from: 'requested', event: 'confirm', to: 'confirmed', permission: 'commerce.test_drive.manage' },
    { from: 'confirmed', event: 'complete', to: 'completed', permission: 'commerce.test_drive.manage' },
    { from: 'confirmed', event: 'no_show', to: 'no_show', permission: 'commerce.test_drive.manage' },
    { from: ['requested', 'confirmed'], event: 'cancel', to: 'cancelled' },
  ],
});

export const RESERVATION_STATES = ['pending_payment', 'confirmed', 'converted', 'cancelled', 'expired', 'refunded'] as const;
export type ReservationStatus = (typeof RESERVATION_STATES)[number];
export const reservationMachine = defineMachine<ReservationStatus, 'pay' | 'expire' | 'cancel' | 'convert' | 'refund'>({
  name: 'reservation',
  initial: 'pending_payment',
  states: RESERVATION_STATES,
  terminal: ['converted', 'expired', 'refunded'],
  transitions: [
    { from: 'pending_payment', event: 'pay', to: 'confirmed' },
    { from: 'pending_payment', event: 'expire', to: 'expired' },
    { from: ['pending_payment', 'confirmed'], event: 'cancel', to: 'cancelled' },
    { from: 'confirmed', event: 'convert', to: 'converted', permission: 'commerce.sale.manage' },
    { from: 'cancelled', event: 'refund', to: 'refunded' },
  ],
});

export const SALE_ORDER_STATES = ['payment_pending', 'paid', 'delivered', 'cancelled'] as const;
export type SaleOrderStatus = (typeof SALE_ORDER_STATES)[number];
export const saleOrderMachine = defineMachine<SaleOrderStatus, 'paid_in_full' | 'deliver' | 'cancel'>({
  name: 'sale_order',
  initial: 'payment_pending',
  states: SALE_ORDER_STATES,
  terminal: ['delivered', 'cancelled'],
  transitions: [
    { from: 'payment_pending', event: 'paid_in_full', to: 'paid' },
    { from: 'paid', event: 'deliver', to: 'delivered', permission: 'commerce.sale.manage' },
    { from: 'payment_pending', event: 'cancel', to: 'cancelled', permission: 'commerce.sale.manage' },
  ],
});

// ------------------------------------------------------------------ test-drive slots
const IST_OFFSET_MINUTES = 330;

/** All hub slots for an IST calendar date ('YYYY-MM-DD'), as UTC instants. */
export function testDriveSlots(dateIst: string): { start: Date; end: Date }[] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIst);
  if (!m) throw new Error('date must be YYYY-MM-DD');
  const [, y, mo, d] = m.map(Number) as [number, number, number, number];
  const p = COMMERCE_POLICY.testDrive;
  const slots: { start: Date; end: Date }[] = [];
  for (let h = p.firstHour; h <= p.lastHour; h++) {
    const start = new Date(Date.UTC(y, mo - 1, d, h, 0) - IST_OFFSET_MINUTES * 60_000);
    slots.push({ start, end: new Date(start.getTime() + p.durationMinutes * 60_000) });
  }
  return slots;
}

/** Is `start` the beginning of a valid, bookable slot (tomorrow onwards, within the window)? */
export function isBookableSlot(start: Date, now = new Date()): boolean {
  const ist = new Date(start.getTime() + IST_OFFSET_MINUTES * 60_000);
  const date = ist.toISOString().slice(0, 10);
  const valid = testDriveSlots(date).some((s) => s.start.getTime() === start.getTime());
  const todayIst = new Date(now.getTime() + IST_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
  const days = (Date.parse(date) - Date.parse(todayIst)) / 86_400_000;
  return valid && days >= 1 && days <= COMMERCE_POLICY.testDrive.maxDaysAhead;
}

// ------------------------------------------------------------------ listings
/** SEO slug, e.g. "2021-hyundai-creta-bengaluru-3f9a1c". */
export function listingSlug(parts: { year: number | null; make: string | null; model: string | null; city: string }, id: string): string {
  const base = [parts.year, parts.make, parts.model, parts.city]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${base || 'car'}-${id.replace(/-/g, '').slice(0, 6)}`;
}

/** Shots never published (identity documents and plates). Other angles still need plates checked. */
export const NON_PUBLIC_SHOTS: readonly string[] = ['vin_plate', 'reg_plate', 'keys'];

/**
 * Exterior views that can show a number plate: front, rear, the four 45° corners and free damage close-ups. Buyers and dealers only ever see an
 * approved masked copy of these (plate masking, docs/plate-masking/); without one the photo is not shown to them.
 * Sellers (their own photos) and staff always see the original.
 */
export const PLATE_VISIBLE_SHOTS: readonly string[] = ['front', 'front_left', 'front_right', 'rear', 'rear_left', 'rear_right', 'damage_1', 'damage_2', 'damage_3'];

/** True when the ORIGINAL of a photo of this shot (inspector shot code or seller slot) may be shown to buyers or dealers. */
export function isOutsiderVisibleShot(code: string | null | undefined): boolean {
  return !code || (!NON_PUBLIC_SHOTS.includes(code) && !PLATE_VISIBLE_SHOTS.includes(code));
}

/** True for a shot buyers and dealers may see only as an approved masked copy. */
export function needsPlateMask(code: string | null | undefined): boolean {
  return !!code && PLATE_VISIBLE_SHOTS.includes(code);
}
