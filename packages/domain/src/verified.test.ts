import { describe, expect, it } from 'vitest';
import { findTransition } from './state-machine';
import { ACTIVE_SUBMISSION_STATES, conditionLabel, listingSubmissionMachine, VERIFIED_TEMPLATE_CODE, photoSetProblems, SELLER_PHOTO_POLICY, SELLER_PHOTO_SLOT_CODES, publicTextProblems } from './verified';

const full = () => SELLER_PHOTO_SLOT_CODES.map((slot, i) => ({ slot, mediaId: `m${i}` }));
const media = (over: Record<string, { mime: string; bytes: number }> = {}) =>
  new Map(full().map((p) => [p.mediaId, over[p.mediaId] ?? { mime: 'image/jpeg', bytes: 2_000_000 }]));

describe('seller photos', () => {
  it('needs exactly the 20 slots, once each', () => {
    expect(SELLER_PHOTO_SLOT_CODES).toHaveLength(20);
    expect(new Set(SELLER_PHOTO_SLOT_CODES).size).toBe(20);
    expect(photoSetProblems(full(), media())).toEqual([]);
    expect(photoSetProblems(full().slice(1), media())[0]).toBe('Missing photos: Front');
  });

  it('refuses reused photos, other file types and files over 10 MB', () => {
    const reused = full().map((p, i) => (i === 1 ? { ...p, mediaId: 'm0' } : p));
    expect(photoSetProblems(reused, media())).toContain('The same photo is used in more than one slot');
    expect(photoSetProblems(full(), media({ m3: { mime: 'application/pdf', bytes: 10 } }))).toEqual(['Rear left (45°): use a JPEG, PNG or WebP photo']);
    expect(photoSetProblems(full(), media({ m4: { mime: 'image/png', bytes: SELLER_PHOTO_POLICY.maxBytes + 1 } }))).toEqual(['Rear: photo is larger than 10 MB']);
    expect(photoSetProblems(full(), media({ m4: { mime: 'image/webp', bytes: SELLER_PHOTO_POLICY.maxBytes } }))).toEqual([]);
  });
});

describe('verified listing lifecycle', () => {
  const go = (from: string, event: string) => findTransition(listingSubmissionMachine, from as never, event as never)?.to ?? null;

  it('follows review → inspection → final approval → published → sold', () => {
    expect(go('pending_admin_review', 'start_review')).toBe('under_admin_review');
    expect(go('under_admin_review', 'assign_inspector')).toBe('inspector_assigned');
    expect(go('inspector_assigned', 'start_inspection')).toBe('inspection_in_progress');
    expect(go('inspection_in_progress', 'complete_inspection')).toBe('inspection_completed');
    expect(go('inspection_completed', 'inspection_approved')).toBe('pending_final_approval');
    expect(go('pending_final_approval', 'approve')).toBe('approved');
    expect(go('approved', 'publish')).toBe('published');
    expect(go('published', 'sell')).toBe('sold');
  });

  it('corrections go back to the seller and return for review; re-inspection reassigns', () => {
    expect(go('under_admin_review', 'request_correction')).toBe('correction_required');
    expect(go('pending_final_approval', 'request_correction')).toBe('correction_required');
    expect(go('correction_required', 'resubmit')).toBe('pending_admin_review');
    expect(go('pending_final_approval', 'request_reinspection')).toBe('inspector_assigned');
    // While QC is still deciding, QC's own rejection is the way back, not a second booking.
    expect(go('inspection_completed', 'request_reinspection')).toBeNull();
  });

  it('an unpublished car stays approved and can be published again', () => {
    expect(go('published', 'unpublish')).toBe('approved');
    expect(findTransition(listingSubmissionMachine, 'published', 'unpublish')?.permission).toBe('verified_listing.manage');
    expect(go('approved', 'publish')).toBe('published');
    expect(go('approved', 'reject')).toBeNull();
  });

  it('only the admin approves, publishing needs approval first, and finished submissions stay finished', () => {
    expect(findTransition(listingSubmissionMachine, 'pending_final_approval', 'approve')?.permission).toBe('verified_listing.manage');
    expect(go('inspection_completed', 'approve')).toBeNull();
    expect(go('pending_admin_review', 'publish')).toBeNull();
    expect(go('inspection_completed', 'publish')).toBeNull();
    expect(go('rejected', 'resubmit')).toBeNull();
    expect(go('published', 'reject')).toBeNull();
    expect(ACTIVE_SUBMISSION_STATES).not.toContain('rejected');
    expect(ACTIVE_SUBMISSION_STATES).not.toContain('sold');
  });
});

describe('verified inspection (phase 4)', () => {
  it('names conditions Good / Average / Poor / Not verified on the verified checklist only', () => {
    expect((['ok', 'minor', 'major', 'na'] as const).map((s) => conditionLabel(VERIFIED_TEMPLATE_CODE, s))).toEqual(['Good', 'Average', 'Poor', 'Not verified']);
    expect(conditionLabel('standard', 'minor')).toBe('Minor');
  });

  it('moves with the inspection: started, completed, approved by QC or sent back to the admin', () => {
    const go = (from: Parameters<typeof findTransition>[1], event: string) => findTransition(listingSubmissionMachine, from as never, event as never)?.to ?? null;
    expect(go('inspector_assigned', 'start_inspection')).toBe('inspection_in_progress');
    expect(go('inspection_in_progress', 'complete_inspection')).toBe('inspection_completed');
    expect(go('inspection_completed', 'inspection_approved')).toBe('pending_final_approval');
    expect(go('inspection_completed', 'inspection_rejected')).toBe('under_admin_review');
    expect(go('pending_final_approval', 'inspection_rejected')).toBeNull();
    // The inspector's milestones carry no permission: they never approve or publish.
    expect(findTransition(listingSubmissionMachine, 'inspection_in_progress', 'complete_inspection')?.permission).toBeUndefined();
  });
});

describe('text for buyers (phase 6)', () => {
  it('refuses registrations, TrustDrive ids, phone numbers and emails, and lets ordinary remarks through', () => {
    expect(publicTextProblems('Single owner, drives well. Rear tyres at 50%, serviced 2024.')).toEqual([]);
    expect(publicTextProblems('Single owner, 41,620 km, ₹8,20,000 agreed')).toEqual([]);
    expect(publicTextProblems('Car KA05MN1234 is clean')).toEqual(['Remove the registration number']);
    expect(publicTextProblems('Number KA 05 MN 1234')).toEqual(['Remove the registration number']);
    expect(publicTextProblems('reg tn-01-ab-4521', { registration: 'TN01AB4521' })).toEqual(['Remove the registration number']);
    expect(publicTextProblems('22 BH 1234 AA')).toEqual(['Remove the registration number']);
    expect(publicTextProblems('See TD-000002')).toEqual(['Remove the TrustDrive vehicle id']);
    expect(publicTextProblems('Call 98765 43210')).toEqual(['Remove phone numbers']);
    expect(publicTextProblems('Mail ravi@example.com')).toEqual(['Remove email addresses']);
  });
});
