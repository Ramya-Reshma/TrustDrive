import { defineMachine } from './state-machine';

/**
 * TrustDrive verified listings (ADR 0016): the seller submits the car with 20 photos, an admin agrees the
 * price and assigns an inspector, the inspector reports, the admin gives final approval, and the car is
 * published "Listed by TrustDrive" from the same vehicle record.
 */

/** The 20 photos every seller must provide, in the order the form shows them. No documents or plates on their own. */
export const SELLER_PHOTO_SLOTS = [
  { code: 'front', label: 'Front' },
  { code: 'front_left', label: 'Front left (45°)' },
  { code: 'left', label: 'Left side' },
  { code: 'rear_left', label: 'Rear left (45°)' },
  { code: 'rear', label: 'Rear' },
  { code: 'rear_right', label: 'Rear right (45°)' },
  { code: 'right', label: 'Right side' },
  { code: 'front_right', label: 'Front right (45°)' },
  { code: 'dashboard', label: 'Dashboard' },
  { code: 'odometer', label: 'Odometer' },
  { code: 'steering', label: 'Steering and controls' },
  { code: 'infotainment', label: 'Infotainment / music system' },
  { code: 'front_seats', label: 'Front seats' },
  { code: 'rear_seats', label: 'Rear seats' },
  { code: 'boot', label: 'Boot' },
  { code: 'engine_bay', label: 'Engine bay' },
  { code: 'tyre_front_left', label: 'Tyre, front left' },
  { code: 'tyre_front_right', label: 'Tyre, front right' },
  { code: 'tyre_rear_left', label: 'Tyre, rear left' },
  { code: 'tyre_rear_right', label: 'Tyre, rear right' },
] as const;
export type SellerPhotoSlot = (typeof SELLER_PHOTO_SLOTS)[number]['code'];
export const SELLER_PHOTO_SLOT_CODES = SELLER_PHOTO_SLOTS.map((s) => s.code) as [SellerPhotoSlot, ...SellerPhotoSlot[]];
export const sellerPhotoLabel = (code: string) => SELLER_PHOTO_SLOTS.find((s) => s.code === code)?.label ?? code;

export const SELLER_PHOTO_POLICY = {
  count: SELLER_PHOTO_SLOTS.length,
  maxBytes: 10 * 1024 * 1024,
  mimes: ['image/jpeg', 'image/png', 'image/webp'] as const,
};

export const VEHICLE_FUELS = ['petrol', 'diesel', 'cng', 'electric', 'hybrid'] as const;
export type VehicleFuel = (typeof VEHICLE_FUELS)[number];
export const OWNER_NUMBERS = [1, 2, 3, 4] as const;
export const ownerLabel = (n: number) => (n === 1 ? '1st owner' : n === 2 ? '2nd owner' : n === 3 ? '3rd owner' : `${n}th owner`);

/** Problems with a set of photos for the 20 slots; empty when complete. */
export function photoSetProblems(
  photos: { slot: string; mediaId: string }[],
  media: Map<string, { mime: string; bytes: number }>,
): string[] {
  const out: string[] = [];
  const slots = new Set(photos.map((p) => p.slot));
  const missing = SELLER_PHOTO_SLOTS.filter((s) => !slots.has(s.code));
  if (missing.length) out.push(`Missing photos: ${missing.map((s) => s.label).join(', ')}`);
  if (slots.size !== photos.length) out.push('Each photo slot can be used once');
  if (new Set(photos.map((p) => p.mediaId)).size !== photos.length) out.push('The same photo is used in more than one slot');
  for (const p of photos) {
    const m = media.get(p.mediaId);
    if (!m) continue;
    if (!(SELLER_PHOTO_POLICY.mimes as readonly string[]).includes(m.mime)) out.push(`${sellerPhotoLabel(p.slot)}: use a JPEG, PNG or WebP photo`);
    if (m.bytes > SELLER_PHOTO_POLICY.maxBytes) out.push(`${sellerPhotoLabel(p.slot)}: photo is larger than 10 MB`);
  }
  return out;
}

// ---------------------------------------------------------------- lifecycle
export const LISTING_SUBMISSION_STATES = [
  'pending_admin_review',
  'under_admin_review',
  'inspector_assigned',
  'inspection_in_progress',
  'inspection_completed',
  'correction_required',
  'pending_final_approval',
  'approved',
  'published',
  'rejected',
  'sold',
] as const;
export type ListingSubmissionStatus = (typeof LISTING_SUBMISSION_STATES)[number];
export type ListingSubmissionEvent =
  | 'start_review'
  | 'request_correction'
  | 'resubmit'
  | 'assign_inspector'
  | 'start_inspection'
  | 'complete_inspection'
  | 'inspection_approved'
  | 'inspection_rejected'
  | 'request_reinspection'
  | 'approve'
  | 'publish'
  | 'unpublish'
  | 'reject'
  | 'sell';

export const LISTING_SUBMISSION_LABEL: Record<ListingSubmissionStatus, string> = {
  pending_admin_review: 'Pending admin review',
  under_admin_review: 'Under admin review',
  inspector_assigned: 'Inspector assigned',
  inspection_in_progress: 'Inspection in progress',
  inspection_completed: 'Inspection completed',
  correction_required: 'Correction required',
  pending_final_approval: 'Pending final approval',
  approved: 'Approved',
  published: 'Published',
  rejected: 'Rejected',
  sold: 'Sold',
};

/** States from which the admin may still reject the submission. */
const REJECTABLE: ListingSubmissionStatus[] = [
  'pending_admin_review',
  'under_admin_review',
  'inspector_assigned',
  'inspection_in_progress',
  'inspection_completed',
  'correction_required',
  'pending_final_approval',
];

export const listingSubmissionMachine = defineMachine<ListingSubmissionStatus, ListingSubmissionEvent>({
  name: 'listing_submission',
  initial: 'pending_admin_review',
  states: LISTING_SUBMISSION_STATES,
  terminal: ['rejected', 'sold'],
  transitions: [
    { from: 'pending_admin_review', event: 'start_review', to: 'under_admin_review', permission: 'verified_listing.manage' },
    {
      from: ['pending_admin_review', 'under_admin_review', 'inspection_completed', 'pending_final_approval'],
      event: 'request_correction',
      to: 'correction_required',
      permission: 'verified_listing.manage',
    },
    // The seller fixes what was asked; there is no permission because ownership is checked by the service.
    { from: 'correction_required', event: 'resubmit', to: 'pending_admin_review' },
    { from: 'under_admin_review', event: 'assign_inspector', to: 'inspector_assigned', permission: 'verified_listing.manage' },
    { from: 'inspector_assigned', event: 'start_inspection', to: 'inspection_in_progress' },
    { from: ['inspector_assigned', 'inspection_in_progress'], event: 'complete_inspection', to: 'inspection_completed' },
    { from: 'inspection_completed', event: 'inspection_approved', to: 'pending_final_approval' },
    // QC rejected the report: back to the admin, who books another inspection.
    { from: 'inspection_completed', event: 'inspection_rejected', to: 'under_admin_review' },
    // After QC has approved, the admin may still want another look before deciding (a new job is booked).
    { from: 'pending_final_approval', event: 'request_reinspection', to: 'inspector_assigned', permission: 'verified_listing.manage' },
    { from: 'pending_final_approval', event: 'approve', to: 'approved', permission: 'verified_listing.manage' },
    // Final approval publishes at once (system step); after an unpublish the admin publishes again.
    { from: 'approved', event: 'publish', to: 'published' },
    { from: 'published', event: 'unpublish', to: 'approved', permission: 'verified_listing.manage' },
    { from: REJECTABLE, event: 'reject', to: 'rejected', permission: 'verified_listing.manage' },
    { from: 'published', event: 'sell', to: 'sold' },
  ],
});

/** Statuses in which a car is visible to buyers. Everything else stays private. */
export const PUBLIC_SUBMISSION_STATES: readonly ListingSubmissionStatus[] = ['published'];
/** A vehicle may have at most one submission that is not finished. */
export const ACTIVE_SUBMISSION_STATES: readonly ListingSubmissionStatus[] = LISTING_SUBMISSION_STATES.filter((s) => s !== 'rejected' && s !== 'sold');

// ---------------------------------------------------------------- inspection (phase 4)
/** Checklist used for verified listings: the spec's 10 items. */
export const VERIFIED_TEMPLATE_CODE = 'verified';

/** How the verified checklist names each condition; stored as the usual severities so scoring and QC keep working. */
export const VERIFIED_CONDITION_LABEL = { ok: 'Good', minor: 'Average', major: 'Poor', na: 'Not verified' } as const;
const STANDARD_CONDITION_LABEL = { ok: 'OK', minor: 'Minor', major: 'Major', na: 'N/A' } as const;

/** Label for a condition answer in the given checklist template. */
export function conditionLabel(templateCode: string, severity: 'ok' | 'minor' | 'major' | 'na'): string {
  return (templateCode === VERIFIED_TEMPLATE_CODE ? VERIFIED_CONDITION_LABEL : STANDARD_CONDITION_LABEL)[severity];
}

/** Inspector remarks shown to buyers after final approval: plain text only. */
export const PUBLIC_REMARKS_MAX = 1000;

// ---------------------------------------------------------------- final approval and publishing (phase 5)
/** Highlights the admin may put on the public listing. */
export const VERIFIED_HIGHLIGHTS_MAX = 6;
/** Every public photo set needs at least this many photos. */
export const VERIFIED_PUBLIC_PHOTOS_MIN = 4;

// ---------------------------------------------------------------- what buyers may read (phase 6)
// No state code is TD, so a TrustDrive id (TD000002) is reported as an id, not as a registration.
const REG_SHAPE = [/^(?!TD)[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/, /^\d{2}BH\d{4}[A-Z]{1,2}$/];
const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Problems with text written for buyers (remarks, highlights): it must not carry the car's registration (or anything
 * shaped like one), a TrustDrive id, a phone number or an email address. Empty when the text is fine.
 */
export function publicTextProblems(text: string, ids: { registration?: string | null; tdNumber?: string | null } = {}): string[] {
  const out: string[] = [];
  const whole = compact(text);
  const tokens = text.split(/\s+/).map(compact).filter(Boolean);
  const windows: string[] = [];
  // A registration written with spaces ("KA 05 MN 1234") is up to four short parts; longer words never join one.
  for (let i = 0; i < tokens.length; i++) {
    windows.push(tokens[i]!);
    for (let n = 2; n <= 4 && i + n <= tokens.length; n++) {
      const parts = tokens.slice(i, i + n);
      if (parts.every((p) => p.length <= 4)) windows.push(parts.join(''));
    }
  }
  const reg = ids.registration ? compact(ids.registration) : '';
  if ((reg.length >= 4 && whole.includes(reg)) || windows.some((w) => REG_SHAPE.some((r) => r.test(w)))) out.push('Remove the registration number');
  if (/\bTD[\s-]?\d{3,}/i.test(text) || (ids.tdNumber && whole.includes(compact(ids.tdNumber)))) out.push('Remove the TrustDrive vehicle id');
  if (/(?:\d[\s-]?){10,}/.test(text)) out.push('Remove phone numbers');
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(text)) out.push('Remove email addresses');
  return out;
}
