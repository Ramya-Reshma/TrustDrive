/**
 * TrustDrive verified listings (ADR 0016). Seller-facing and back-office shapes only: the buyer API has its own
 * allow-listed public shape and never returns these.
 */
import { z } from 'zod';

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
  /** What the admin may do now, given the status and their permissions. */
  actions: string[];
}

export interface InspectorOption {
  id: string;
  name: string | null;
  phone_masked: string;
  open_jobs: number;
}
