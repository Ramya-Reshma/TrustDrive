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
