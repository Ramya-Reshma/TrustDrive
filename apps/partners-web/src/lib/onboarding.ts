import type { DealerOnboardingView, OnboardingStep } from '@trust-drive/contracts';
import { dealerTrialActive, type DealerStatus } from '@trust-drive/domain';

/** The step a dealer should be on: the first one not finished. */
export const currentStep = (steps: DealerOnboardingView['steps']): OnboardingStep | null => steps.find((s) => !s.done)?.step ?? null;

/** Approved dealers, and new dealers while their free trial runs. */
export function canBid(status: string, trialEndsAt: string | null | undefined, now: number): boolean {
  return status === 'active' || dealerTrialActive({ status: status as DealerStatus, trialEndsAt: trialEndsAt ?? null, now: new Date(now) });
}

export const hoursLeft = (endsAt: string | null | undefined, now: number) => (endsAt ? Math.max(0, Math.ceil((Date.parse(endsAt) - now) / 3_600_000)) : 0);
