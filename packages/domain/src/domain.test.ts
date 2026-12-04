import { describe, expect, it } from 'vitest';
import {
  acquisitionCaseMachine,
  allowedEvents,
  defineMachine,
  emiPaise,
  formatINR,
  formatLakh,
  InvalidTransitionError,
  isValidRegistration,
  isValidVin,
  maskPhone,
  nextState,
  normalizeIndianMobile,
  normalizeRegistration,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  ROLES,
} from './index';

describe('state machine', () => {
  it('moves through allowed transitions', () => {
    expect(nextState(acquisitionCaseMachine, 'new', 'qualify')).toBe('qualifying');
    expect(nextState(acquisitionCaseMachine, 'qualifying', 'reject')).toBe('rejected');
    expect(nextState(acquisitionCaseMachine, 'route_active', 'route_ended')).toBe('awaiting_decision');
  });

  it('rejects transitions that are not declared', () => {
    expect(() => nextState(acquisitionCaseMachine, 'new', 'route_selected')).toThrow(InvalidTransitionError);
    expect(() => nextState(acquisitionCaseMachine, 'rejected', 'qualify')).toThrow(InvalidTransitionError);
  });

  it('lists allowed events', () => {
    expect(allowedEvents(acquisitionCaseMachine, 'new').sort()).toEqual(
      ['close_lost', 'mark_duplicate', 'qualify', 'reject'].sort(),
    );
    expect(allowedEvents(acquisitionCaseMachine, 'completed')).toEqual([]);
  });

  it('refuses machine definitions with unknown or terminal source states', () => {
    expect(() =>
      defineMachine({ name: 'x', initial: 'a', states: ['a', 'b'], terminal: ['b'], transitions: [{ from: 'b', event: 'e', to: 'a' }] }),
    ).toThrow(/terminal/);
    expect(() =>
      defineMachine({ name: 'x', initial: 'a', states: ['a'], terminal: [], transitions: [{ from: 'a', event: 'e', to: 'zz' as 'a' }] }),
    ).toThrow(/unknown state/);
  });
});

describe('normalisation', () => {
  it('normalises registrations', () => {
    expect(normalizeRegistration(' ka-05 mn 1234 ')).toBe('KA05MN1234');
    expect(isValidRegistration('KA05MN1234')).toBe(true);
    expect(isValidRegistration('DL3CAB1234')).toBe(true);
    expect(isValidRegistration('22BH1234AA')).toBe(true);
    expect(isValidRegistration('HELLO')).toBe(false);
    expect(isValidRegistration('')).toBe(false);
  });

  it('validates VINs', () => {
    expect(isValidVin('MA3EWDE1S00123456')).toBe(true);
    expect(isValidVin('MA3EWDE1S0012345O')).toBe(false); // contains O
    expect(isValidVin('SHORT')).toBe(false);
  });

  it('normalises Indian mobiles to E.164', () => {
    expect(normalizeIndianMobile('98765 43210')).toBe('+919876543210');
    expect(normalizeIndianMobile('+91-98765-43210')).toBe('+919876543210');
    expect(normalizeIndianMobile('09876543210')).toBe('+919876543210');
    expect(normalizeIndianMobile('919876543210')).toBe('+919876543210');
    expect(normalizeIndianMobile('12345')).toBeNull();
    expect(normalizeIndianMobile('5876543210')).toBeNull(); // must start 6-9
    expect(maskPhone('+919876543210')).toBe('+91******3210');
  });
});

describe('money', () => {
  it('formats INR with Indian grouping', () => {
    expect(formatINR(123456789)).toBe('₹12,34,567.89');
    expect(formatINR(84000000)).toBe('₹8,40,000');
    expect(formatINR(50000)).toBe('₹500');
    expect(formatLakh(84000000)).toBe('₹8.40 Lakh');
    expect(formatLakh(1_50_00_000_00)).toBe('₹1.50 Crore');
  });

  it('computes EMI', () => {
    // ₹6,75,200 at 10.5% for 66 months ≈ ₹13,510/month
    const emi = emiPaise(67520000, 1050, 66);
    expect(emi).toBeGreaterThan(1_345_000);
    expect(emi).toBeLessThan(1_356_000);
    expect(emiPaise(1200000, 0, 12)).toBe(100000);
  });
});

describe('permissions', () => {
  it('maps every role and only known permissions', () => {
    for (const role of ROLES) {
      for (const p of ROLE_PERMISSIONS[role]) expect(PERMISSIONS).toContain(p);
    }
  });
});
