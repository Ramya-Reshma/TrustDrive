import { describe, expect, it } from 'vitest';
import { payoutMachine } from './purchase';
import { findTransition } from './state-machine';
import {
  isValidAccountNumber,
  isValidIfsc,
  nameMatchScore,
  narration,
  normalizeAccountNumber,
  normalizeIfsc,
  sendBlockers,
  transferMode,
  verificationOutcome,
} from './payouts';

const can = (from: string, event: string) => !!findTransition(payoutMachine, from as never, event as never);

describe('payouts: bank details', () => {
  it('IFSC and account numbers', () => {
    expect(isValidIfsc(normalizeIfsc(' hdfc0001234 '))).toBe(true);
    expect(isValidIfsc('HDFC1001234')).toBe(false); // fifth character must be 0
    expect(isValidAccountNumber(normalizeAccountNumber('5010-0123 4567 89'))).toBe(true);
    expect(isValidAccountNumber('12345')).toBe(false);
  });

  it('name matching ignores order, honorifics and company suffixes, and accepts initials', () => {
    expect(nameMatchScore('Ramya Reshma', 'RESHMA RAMYA')).toBe(1);
    expect(nameMatchScore('Mr. Arjun Kumar', 'ARJUN KUMAR')).toBe(1);
    expect(nameMatchScore('Ganesh Motors Pvt Ltd', 'GANESH MOTORS PRIVATE LIMITED')).toBe(1);
    expect(nameMatchScore('Ramya Reshma', 'R RESHMA')).toBeGreaterThanOrEqual(0.75);
    expect(nameMatchScore('Ramya Reshma', 'SURESH BABU')).toBe(0);
    expect(nameMatchScore('Arjun Kumar Sharma', 'ARJUN SHARMA')).toBeCloseTo(0.67, 2);
    expect(nameMatchScore('', 'X')).toBe(0);
  });

  it('verification outcome', () => {
    expect(verificationOutcome('Ramya Reshma', { valid: true, registeredName: 'RAMYA RESHMA' })).toEqual({ status: 'verified', score: 1 });
    expect(verificationOutcome('Ramya Reshma', { valid: true, registeredName: 'SURESH BABU' }).status).toBe('name_mismatch');
    expect(verificationOutcome('Ramya Reshma', { valid: false, registeredName: null })).toEqual({ status: 'failed', score: null });
  });
});

describe('payouts: sending', () => {
  const now = new Date('2026-12-02T10:00:00Z');
  const account = { status: 'verified' as const, overridden: false, addedVia: 'staff' as const, addedAt: new Date('2026-11-01'), disabled: false };

  it('approved payout to a verified account can be sent', () => {
    expect(sendBlockers({ status: 'approved', attempts: 0, account, now })).toEqual([]);
    expect(sendBlockers({ status: 'failed', attempts: 1, account, now })).toEqual([]);
  });

  it('blocks: wrong status, no or unverified account, recent self change, too many attempts', () => {
    expect(sendBlockers({ status: 'pending_approval', attempts: 0, account, now })[0]).toMatch(/pending approval/);
    expect(sendBlockers({ status: 'approved', attempts: 0, account: null, now })).toEqual(['No bank account for this payee']);
    expect(sendBlockers({ status: 'approved', attempts: 0, account: { ...account, status: 'name_mismatch' }, now })[0]).toMatch(/does not match/);
    expect(sendBlockers({ status: 'approved', attempts: 0, account: { ...account, status: 'name_mismatch', overridden: true }, now })).toEqual([]);
    expect(sendBlockers({ status: 'approved', attempts: 0, account: { ...account, status: 'pending' }, now })[0]).toMatch(/pending/);
    expect(sendBlockers({ status: 'approved', attempts: 0, account: { ...account, addedVia: 'self', addedAt: new Date('2026-12-02T06:00:00Z') }, now })[0]).toMatch(/4 h ago/);
    expect(sendBlockers({ status: 'failed', attempts: 3, account, now })[0]).toMatch(/3 times/);
  });

  it('mode, narration and lifecycle', () => {
    expect(transferMode(4_99_999_00)).toBe('IMPS');
    expect(transferMode(6_00_000_00)).toBe('RTGS');
    expect(narration('PAY-2026-000012: seller payment / KA05MN1234')).toBe('PAY 2026 000012 seller payment');
    expect(can('approved', 'send')).toBe(true);
    expect(can('failed', 'send')).toBe(true);
    expect(can('processing', 'processed')).toBe(true);
    expect(can('paid', 'reverse')).toBe(true);
    expect(can('processing', 'cancel')).toBe(false);
    expect(can('paid', 'send')).toBe(false);
  });
});
