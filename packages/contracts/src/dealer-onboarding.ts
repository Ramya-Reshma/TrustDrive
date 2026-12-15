/**
 * Dealer onboarding (docs/dealer-onboarding/README.md): sign-up on the web, then five steps and the
 * Aadhaar eSign of the dealer agreement in the Trust Drive Partners app.
 * Aadhaar numbers are sent to the eSign provider only and never stored (last four digits kept).
 */
import { z } from 'zod';

const uuid = z.string().uuid();
const name = z
  .string()
  .trim()
  .min(1, 'Enter your name')
  .max(60)
  .regex(/^[\p{L} .'-]+$/u, 'Use letters only');

// ---------------------------------------------------------------- web sign-up (after phone OTP)
export const dealerSignupBody = z
  .object({
    first_name: name,
    last_name: name,
    city_slug: z.string().min(2).max(60),
  })
  .strict();
export type DealerSignupBody = z.infer<typeof dealerSignupBody>;

// ---------------------------------------------------------------- app steps
export const ONBOARDING_STEPS = ['business', 'photos', 'kyc', 'deposit', 'documents'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** Step 1: business information. GSTIN is optional here; the GST certificate (step 5) is required. */
export const onboardingBusinessBody = z
  .object({
    business_name: z.string().trim().min(3, 'Enter the business name').max(200),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN'),
    address: z.string().trim().min(10, 'Enter the full address').max(500),
    pincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Enter a 6-digit PIN code'),
    operating_city_slugs: z.array(z.string().min(2).max(60)).min(1).max(10),
  })
  .strict();

/** Step 2: owner selfie and place-of-business photo, with where the shop photo was taken. */
export const onboardingPhotosBody = z
  .object({
    owner_selfie_media_id: uuid,
    shop_photo_media_id: uuid,
    /** Where the shop photo was taken. The app always sends it; on the web the dealer may refuse location. */
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    accuracy_m: z.number().min(0).max(100_000).optional(),
  })
  .strict()
  .refine((b) => (b.lat == null) === (b.lng == null), { message: 'Send both lat and lng, or neither', path: ['lat'] });

/** Step 3: Aadhaar front and back, PAN card photo and PAN number (only its last four characters are kept). */
export const onboardingKycBody = z
  .object({
    aadhaar_front_media_id: uuid,
    aadhaar_back_media_id: uuid,
    pan_media_id: uuid,
    pan: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Enter a valid 10-character PAN'),
  })
  .strict();

/** Step 5: business documents. GST certificate and cancelled cheque are required; trade licence optional. */
export const onboardingDocumentsBody = z
  .object({
    gstin_certificate_media_id: uuid,
    cancelled_cheque_media_id: uuid,
    trade_licence_media_id: uuid.optional(),
  })
  .strict();

// ---------------------------------------------------------------- agreement eSign
export const esignStartBody = z
  .object({
    /** Aadhaar eSign only: 12-digit Aadhaar or 16-digit Virtual ID. Sent to the eSign provider; never stored. */
    aadhaar_or_vid: z.string().regex(/^([0-9]{12}|[0-9]{16})$/, 'Enter your 12-digit Aadhaar or 16-digit Virtual ID').optional(),
    consent: z.literal(true, { errorMap: () => ({ message: 'Tick the box to sign' }) }),
  })
  .strict();
export const esignVerifyBody = z.object({ request_id: uuid, otp: z.string().regex(/^[0-9]{6}$/, 'Enter the 6-digit OTP') }).strict();

// ---------------------------------------------------------------- view
export interface OnboardingStepView {
  step: OnboardingStep;
  done: boolean;
  /** Deposit only: the dealer chose "I'll pay later". */
  deferred?: boolean;
}

/** How the agreement is signed: a code to the dealer's registered number, or Aadhaar eSign. */
export type AgreementMethod = 'phone_otp' | 'aadhaar';

export interface DealerOnboardingView {
  organisation_id: string;
  status: string;
  first_name: string;
  last_name: string;
  city: string;
  steps: OnboardingStepView[];
  business: { business_name: string; gstin: string | null; address: string; operating_city_slugs: string[] } | null;
  deposit: { required_paise: number; held_paise: number; paid: boolean };
  agreement: { version: string; method: AgreementMethod; signed: boolean; signed_at: string | null; aadhaar_last4: string | null; document_media_id: string | null };
  /** Every step done (deposit may be deferred) and the agreement signed: the dealer can submit. */
  can_submit: boolean;
  submitted_at: string | null;
  trial: { available: boolean; started: boolean; ends_at: string | null; active: boolean; hours: number; buying_limit_paise: number };
  /** Why bidding is blocked right now, if it is. */
  bidding_blocked_reasons: string[];
}

export interface DealerAgreementView {
  version: string;
  title: string;
  /** Plain-text sections, with the dealer's name and business filled in. */
  sections: { heading: string; body: string[] }[];
  party: { dealer_name: string; business_name: string; date: string };
}

export interface EsignStartResult {
  request_id: string;
  /** The last four digits of what the code was sent for: the registered number, or the Aadhaar. */
  sent_to_last4: string;
  aadhaar_last4: string | null;
  expires_at: string;
  /** Development only: the OTP to enter. */
  dev_otp?: string;
}
