import { describe, expect, it } from 'vitest';
import { isBookableSlot, listingMachine, listingSlug, nextState, reservationMachine, testDriveSlots } from './index';

describe('test-drive slots', () => {
  it('produces hourly IST slots 10:00–17:00 as UTC instants', () => {
    const slots = testDriveSlots('2026-12-10');
    expect(slots).toHaveLength(8);
    expect(slots[0]!.start.toISOString()).toBe('2026-12-10T04:30:00.000Z'); // 10:00 IST
    expect(slots[7]!.end.toISOString()).toBe('2026-12-10T12:30:00.000Z'); // 18:00 IST
  });

  it('only allows real slots from tomorrow up to 14 days ahead', () => {
    const now = new Date('2026-12-01T06:00:00Z'); // 11:30 IST
    expect(isBookableSlot(new Date('2026-12-02T04:30:00Z'), now)).toBe(true);
    expect(isBookableSlot(new Date('2026-12-01T08:30:00Z'), now)).toBe(false); // today
    expect(isBookableSlot(new Date('2026-12-02T04:45:00Z'), now)).toBe(false); // not on the hour
    expect(isBookableSlot(new Date('2026-12-20T04:30:00Z'), now)).toBe(false); // too far
    expect(isBookableSlot(new Date('2026-12-02T13:30:00Z'), now)).toBe(false); // 19:00 IST
  });
});

describe('listings and reservations', () => {
  it('builds SEO slugs', () => {
    expect(listingSlug({ year: 2021, make: 'Hyundai', model: 'Creta', city: 'Bengaluru' }, '3f9a1c2d-0000-4000-8000-000000000000')).toBe(
      '2021-hyundai-creta-bengaluru-3f9a1c',
    );
    expect(listingSlug({ year: null, make: null, model: null, city: '' }, 'abcdef12-0000')).toBe('car-abcdef');
  });

  it('listing and reservation lifecycles', () => {
    expect(nextState(listingMachine, 'published', 'reserve')).toBe('reserved');
    expect(nextState(listingMachine, 'reserved', 'release')).toBe('published');
    expect(() => nextState(listingMachine, 'reserved', 'withdraw')).toThrow();
    expect(nextState(reservationMachine, 'pending_payment', 'pay')).toBe('confirmed');
    expect(nextState(reservationMachine, 'cancelled', 'refund')).toBe('refunded');
    expect(() => nextState(reservationMachine, 'expired', 'pay')).toThrow();
  });
});
