import type { DealerOnboardingView } from '@trust-drive/contracts';
import { describe, expect, it } from 'vitest';
import { canBid, currentStep, hoursLeft } from './onboarding';

const now = Date.parse('2026-12-15T10:00:00.000Z');
const later = '2026-12-16T09:30:00.000Z';
const earlier = '2026-12-14T09:30:00.000Z';

describe('joining', () => {
  it('opens the first step that is not done, or none when all are', () => {
    const steps = (done: boolean[]) => (['business', 'photos', 'kyc'] as const).map((step, i) => ({ step, done: done[i]! })) as DealerOnboardingView['steps'];
    expect(currentStep(steps([true, false, false]))).toBe('photos');
    expect(currentStep(steps([true, true, true]))).toBeNull();
  });

  it('lets approved dealers bid, and new ones only while the free trial runs', () => {
    expect(canBid('active', null, now)).toBe(true);
    expect(canBid('onboarding', later, now)).toBe(true);
    expect(canBid('applied', later, now)).toBe(true);
    expect(canBid('onboarding', earlier, now)).toBe(false);
    expect(canBid('onboarding', null, now)).toBe(false);
    expect(canBid('suspended', later, now)).toBe(false);
  });

  it('counts trial hours left, rounding up', () => {
    expect(hoursLeft(later, now)).toBe(24);
    expect(hoursLeft(earlier, now)).toBe(0);
    expect(hoursLeft(null, now)).toBe(0);
  });
});
