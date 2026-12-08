/**
 * TrustDrive verified listings (ADR 0016). Seller-facing and back-office shapes only: the buyer API has its own
 * allow-listed public shape and never returns these.
 */
import { z } from 'zod';
import type { TemplateView } from './inspection';

const uuid = z.string().uuid();
const version = z.number().int().min(1);

/** One photo per slot; slot names and the 20-photo rule are checked by the API against the domain list. */
const photo = z.object({ slot: z.string().min(2).max(40), media_id: uuid }).strict();

const submissionFields = {
  seller_name: z.string().trim().min(2).max(80),
  contact_phone: z.string().trim().min(10).max(16),
  make_id: uuid,
  model_id: uuid,
  mfg_year: z.number().int().min(1980).max(2100),
  km_driven: z.number().int().min(0).max(2_000_000),
  owner_number: z.number().int().min(1).max(4),
  fuel: z.enum(['petrol', 'diesel', 'cng', 'electric', 'hybrid']),
  city_slug: z.string().min(2).max(60),
  expected_price_paise: z.number().int().min(1).max(100_00_00_000_00),
  photos: z.array(photo).min(1).max(40),
};

export const listingSubmissionBody = z
  .object({ registration: z.string().trim().min(4).max(20), ...submissionFields })
  .strict();
export type ListingSubmissionBody = z.infer<typeof listingSubmissionBody>;

/** The seller fixes what the admin asked for. The car (registration) can't change: that is a new submission. */
export const listingResubmissionBody = z.object({ version, ...submissionFields }).strict();
export type ListingResubmissionBody = z.infer<typeof listingResubmissionBody>;

export interface SubmissionPhotoView {
  slot: string;
  label: string;
  media_id: string;
  uploaded_at: string;
}

export interface SubmissionStatusEntry {
  from_status: string | null;
  to_status: string;
  to_label: string;
  at: string;
  /** Only what the seller is meant to read: correction requests and rejection reasons. */
  note: string | null;
}

/** What the seller sees about their own submission. */
export interface SellerSubmissionView {
  id: string;
  td_number: string;
  registration: string;
  seller_name: string;
  contact_phone: string;
  make_id: string;
  make: string;
  model_id: string;
  model: string;
  mfg_year: number;
  km_driven: number;
  owner_number: number;
  fuel: string;
  city_slug: string;
  city: string;
  expected_price_paise: number;
  final_price_paise: number | null;
  status: string;
  status_label: string;
  correction_note: string | null;
  rejection_reason: string | null;
  can_edit: boolean;
  /** While the car is published: its public page and, once made, the PDF report buyers download. */
  live: { car_url: string; report_pdf_url: string | null } | null;
  photos: SubmissionPhotoView[];
  history: SubmissionStatusEntry[];
  submitted_at: string;
  version: number;
}

export interface SellerSubmissionSummary {
  id: string;
  td_number: string;
  registration: string;
  title: string;
  status: string;
  status_label: string;
  expected_price_paise: number;
  final_price_paise: number | null;
  submitted_at: string;
  cover_media_id: string | null;
}

export interface ListingSubmissionResult {
  id: string;
  td_number: string;
  status: string;
}

// ---------------------------------------------------------------- back office (admin)
export const adminSubmissionListQuery = z.object({
  status: z.string().max(40).optional(),
  q: z.string().trim().max(80).optional(),
});

export const submissionCommandBody = z.object({ version, note: z.string().trim().max(1000).optional() }).strict();
export const submissionCorrectionBody = z.object({ version, note: z.string().trim().min(5).max(1000) }).strict();
export const submissionRejectBody = z.object({ version, reason: z.string().trim().min(5).max(1000) }).strict();
export const submissionFinalPriceBody = z
  .object({ version, final_price_paise: z.number().int().min(1).max(100_00_00_000_00), remark: z.string().trim().min(3).max(500) })
  .strict();
export const submissionAssignInspectorBody = z
  .object({
    version,
    inspector_id: uuid,
    scheduled_start: z.string().datetime({ offset: true }),
    address: z.string().trim().min(5).max(500),
    instructions: z.string().trim().max(2000).optional(),
  })
  .strict();

/**
 * Final approval (phase 5). Approving publishes the car at once with the agreed amount, the remarks, highlights and
 * photos chosen here. Number plates in photos are checked by the admin: files are never altered, so a photo with a
 * readable plate must be left out.
 */
export const submissionApproveBody = z
  .object({
    version,
    photo_media_ids: z.array(uuid).min(4).max(40),
    public_remarks: z.string().trim().max(1000).nullish(),
    highlights: z.array(z.string().trim().min(2).max(40)).max(6).default([]),
    plates_checked: z.literal(true),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();
export type SubmissionApproveBody = z.infer<typeof submissionApproveBody>;
/** Another inspection after QC approval: same booking details as the first, plus why. */
export const submissionReinspectionBody = submissionAssignInspectorBody.extend({ reason: z.string().trim().min(5).max(1000) }).strict();
export const submissionUnpublishBody = z.object({ version, reason: z.string().trim().min(5).max(1000) }).strict();

/** Counts per status, plus the total, for the admin dashboard tiles. */
export interface AdminSubmissionCounts {
  total: number;
  by_status: Record<string, number>;
}

export interface AdminSubmissionSummary {
  id: string;
  td_number: string;
  registration: string;
  title: string;
  seller_name: string;
  seller_phone: string;
  city: string;
  expected_price_paise: number;
  final_price_paise: number | null;
  status: string;
  status_label: string;
  inspector_name: string | null;
  submitted_at: string;
  cover_media_id: string | null;
}

export interface AdminStatusEntry {
  from_status: string | null;
  to_status: string;
  to_label: string;
  event: string;
  by: string | null;
  at: string;
  remark: string | null;
}

export interface PriceHistoryEntry {
  field: 'expected' | 'final';
  previous_paise: number | null;
  new_paise: number;
  by: string;
  at: string;
  remark: string | null;
}

export interface SubmissionInspectionView {
  job_id: string;
  job_number: string;
  status: string;
  scheduled_start: string;
  address: string;
  instructions: string | null;
  inspector_id: string | null;
  inspector_name: string | null;
}

/** The inspection of this car as the admin reviews it before the final decision. */
export interface SubmissionReportView {
  inspection_id: string;
  job_number: string;
  channel: 'app' | 'web';
  status: string;
  inspector_name: string | null;
  started_at: string;
  submitted_at: string | null;
  registration_seen: string | null;
  /** Whether what the inspector read off the car matches the registration the seller gave. */
  registration_matches: boolean | null;
  odometer_km: number | null;
  flags: string[];
  /** Private to staff. */
  notes: string | null;
  /** What the inspector proposes for buyers; published only through the admin's approval. */
  public_remarks: string | null;
  items: {
    code: string;
    label: string;
    section: string;
    severity: 'ok' | 'minor' | 'major' | 'na' | null;
    /** Good / Average / Poor / Not verified on the verified checklist. */
    condition: string | null;
    /** Set when QC changed the inspector's answer. */
    qc_changed_from: string | null;
    note: string | null;
  }[];
  photos: { media_id: string; label: string; shot_code: string | null; item_code: string | null; captured_at: string }[];
  /** The QC-approved report, once there is one. */
  report: { id: string; version: number; overall_score: number; red_flags: string[]; generated_at: string } | null;
}

export interface SubmissionListingView {
  id: string;
  listing_number: string;
  slug: string;
  status: string;
  price_paise: number;
  published_at: string | null;
}

/** Everything an admin needs to review a submission: both identifiers, the seller, all 20 original photos. */
export interface AdminSubmissionView {
  id: string;
  td_number: string;
  registration: string;
  vehicle_id: string;
  case_id: string;
  case_number: string;
  seller_name: string;
  seller_phone: string;
  make: string;
  model: string;
  mfg_year: number;
  km_driven: number;
  owner_number: number;
  fuel: string;
  city: string;
  expected_price_paise: number;
  final_price_paise: number | null;
  status: string;
  status_label: string;
  correction_note: string | null;
  rejection_reason: string | null;
  submitted_at: string;
  version: number;
  photos: SubmissionPhotoView[];
  price_history: PriceHistoryEntry[];
  history: AdminStatusEntry[];
  inspection: SubmissionInspectionView | null;
  report: SubmissionReportView | null;
  /** What the admin approved for buyers (phase 5). */
  approval: { approved_at: string; approved_by: string | null; public_remarks: string | null; highlights: string[]; photo_media_ids: string[] } | null;
  listing: SubmissionListingView | null;
  /** The buyers' PDF report of the live listing (phase 7). */
  report_pdf: { reference: string; version: number; reason: string; generated_at: string; bytes: number; url: string } | null;
  /** What the admin may do now, given the status and their permissions. */
  actions: string[];
}

export interface InspectorOption {
  id: string;
  name: string | null;
  phone_masked: string;
  open_jobs: number;
}

// ---------------------------------------------------------------- inspector portal (phase 4)
/** Dashboard groups: assigned = every open job; pending = not started; completed = submitted or approved. */
export const INSPECTOR_BUCKETS = ['assigned', 'pending', 'in_progress', 'completed'] as const;
export type InspectorBucket = (typeof INSPECTOR_BUCKETS)[number];
export const inspectorJobListQuery = z.object({ bucket: z.enum(INSPECTOR_BUCKETS).optional() }).strict();

/** Starting in the portal is also the check-in: the browser's location when the inspector arrives. */
export const inspectorStartBody = z
  .object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy_m: z.number().min(0).max(100_000) })
  .strict();

const conditionAnswer = z
  .object({ item_code: z.string().min(2).max(60), severity: z.enum(['ok', 'minor', 'major', 'na']), note: z.string().trim().max(500).nullish() })
  .strict();

/** Saves what is filled in so far; every field is optional so the form can be saved part-way. */
export const inspectorReportBody = z
  .object({
    registration_seen: z.string().trim().min(4).max(15).optional(),
    odometer_km: z.number().int().min(0).max(2_000_000).optional(),
    answers: z.array(conditionAnswer).max(60).optional(),
    notes: z.string().trim().max(2000).nullish(),
    public_remarks: z.string().trim().max(1000).nullish(),
  })
  .strict();

export const inspectorPhotoBody = z
  .object({ media_id: uuid, shot_code: z.string().min(2).max(40).optional(), item_code: z.string().min(2).max(60).optional() })
  .strict()
  .refine((b) => !!b.shot_code !== !!b.item_code, 'Give either shot_code or item_code');

export interface InspectorPortalCounts {
  assigned: number;
  pending: number;
  in_progress: number;
  completed: number;
}

export interface InspectorPortalJobSummary {
  id: string;
  job_number: string;
  purpose: string;
  status: string;
  /** Internal ids: only ever shown to the assigned inspector and the back office. */
  td_number: string;
  registration: string | null;
  title: string;
  city: string;
  address: string;
  scheduled_start: string;
  /** A TrustDrive verified listing (has the seller's photos and the 10-item checklist). */
  verified: boolean;
  inspection_status: string | null;
}

export interface InspectorPortalPhoto {
  media_id: string;
  shot_code: string | null;
  item_code: string | null;
  captured_at: string;
}

export interface InspectorPortalInspection {
  id: string;
  channel: 'app' | 'web';
  status: string;
  started_at: string;
  checked_in_at: string | null;
  registration_seen: string | null;
  odometer_km: number | null;
  notes: string | null;
  public_remarks: string | null;
  answers: { item_code: string; severity: 'ok' | 'minor' | 'major' | 'na' | null; note: string | null }[];
  photos: InspectorPortalPhoto[];
  submitted_at: string | null;
  /** Items and shots QC asked to redo; while any are open only those can change. */
  reshoot: { target_type: string; target_ref: string; reason_code: string }[];
  /** True when this portal can still change it (web inspections that are in progress or reopened by QC). */
  editable: boolean;
  /** What is still missing before it can be submitted. */
  missing: { code: string; ref?: string }[];
}

export interface InspectorPortalJobView extends InspectorPortalJobSummary {
  scheduled_end: string;
  instructions: string | null;
  vehicle: { make: string | null; model: string | null; mfg_year: number | null; fuel: string | null; km_driven: number | null; owner_number: number | null };
  /** The seller's 20 original photos, exactly as uploaded (verified listings, while the job is open). */
  seller_photos: SubmissionPhotoView[];
  template: TemplateView;
  inspection: InspectorPortalInspection | null;
  /** The web form handles the verified checklist; other inspections are done in the phone app. */
  web_supported: boolean;
}
