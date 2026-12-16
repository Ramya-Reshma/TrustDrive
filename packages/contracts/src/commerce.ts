/** Phase 4 contracts: certification jobs, listings, search, wishlist, test drives, reservations, payments, sales. */
import { z } from 'zod';

const uuid = z.string().uuid();
const version = z.number().int().min(1);
const paise = z.number().int().min(1).max(100_00_00_000_00);
const isoTime = z.string().datetime({ offset: true });

// ---------------------------------------------------------------- certification inspection (stock car)
export const createCertificationJobBody = z
  .object({ scheduled_start: isoTime, assignee_id: uuid.optional() })
  .strict();

// ---------------------------------------------------------------- listings (back office)
export const createListingBody = z
  .object({
    inventory_unit_id: uuid,
    price_paise: paise,
    highlights: z.array(z.string().trim().min(2).max(80)).max(6).default([]),
  })
  .strict();
export const publishListingBody = z
  .object({
    version,
    /** Media ids (approved inspection photos) in display order. */
    photo_media_ids: z.array(uuid).min(4).max(30),
    /** Staff confirm number plates are not readable in the chosen photos (automatic blurring arrives later). */
    plates_checked: z.literal(true),
  })
  .strict();
export const changePriceBody = z.object({ version, price_paise: paise, reason: z.string().trim().min(3).max(300) }).strict();
export const withdrawListingBody = z.object({ version, reason: z.string().trim().min(3).max(300) }).strict();

export interface ListingAdminView {
  id: string;
  listing_number: string;
  slug: string;
  title: string;
  status: string;
  channel: 'retail' | 'owner' | 'trade' | 'verified';
  audience: 'public' | 'dealers';
  case_id: string | null;
  expires_at: string | null;
  /** Owner listings: the seller's acceptance of the listing agreement (required before publishing). */
  agreement: { accepted_at: string; terms_version: string } | null;
  trade_purchase: import('./marketplace').TradePurchaseView | null;
  owner_sale: { buyer: string; sale_price_paise: number; success_fee_paise: number; sold_at: string } | null;
  vehicle_id: string;
  inventory_unit_id: string | null;
  price_paise: number;
  photos: { media_id: string; url: string; label: string | null }[];
  candidate_photos: { media_id: string; label: string }[];
  report_id: string;
  published_at: string | null;
  version: number;
}

// ---------------------------------------------------------------- public search & detail
export const listingSearchQuery = z.object({
  city: z.string().max(60).optional(),
  make: z.string().max(60).optional(),
  fuel: z.string().max(20).optional(),
  transmission: z.enum(['manual', 'automatic']).optional(),
  price_min: z.coerce.number().int().min(0).optional(),
  price_max: z.coerce.number().int().min(0).optional(),
  year_min: z.coerce.number().int().min(1990).max(2100).optional(),
  km_max: z.coerce.number().int().min(0).max(2_000_000).optional(),
  /** Only cars listed by TrustDrive (verified listings). */
  listed_by: z.enum(['trustdrive']).optional(),
  sort: z.enum(['newest', 'price_asc', 'price_desc', 'km_asc', 'year_desc']).default('newest'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(5000).default(0),
});

/** What the Buy page offers as filters: from the category's settings, plus the makes in the catalogue. */
export interface SearchConfigView {
  category: string;
  makes: string[];
  fuels: { value: string; label: string }[];
  transmissions: { value: string; label: string }[];
  budgets: { value: string; label: string }[];
  sorts: { value: string; label: string }[];
}

export interface ListingCard {
  id: string;
  slug: string;
  title: string;
  price_paise: number;
  year: number | null;
  km: number | null;
  fuel: string | null;
  transmission: string | null;
  city: string;
  hub: string | null;
  score: number;
  status: 'published' | 'reserved';
  cover_url: string | null;
  highlights: string[];
  /**
   * 'owner': sold by the owner through Trust Drive (enquire / test drive; no reservation through us).
   * 'verified': the seller's car, verified and listed by TrustDrive at the agreed amount (same buying steps as owner).
   */
  channel: 'retail' | 'owner' | 'verified';
}

export interface ListingDetail extends ListingCard {
  /** Always null for verified listings: their registration never leaves the back office. */
  registration_masked: string | null;
  photos: { url: string; label: string | null }[];
  report: {
    version: number;
    overall_score: number;
    sections: { code: string; label: string; score: number }[];
    red_flags: string[];
    tyres: { position: string; tread_mm: number }[];
    damages: { panel: string; type: string; severity: number }[];
    inspected_at: string;
  };
  hub_id: string | null;
  in_wishlist: boolean;
  /**
   * TrustDrive verified listings only: the admin-approved remarks and the 10 checks as Good / Average / Poor /
   * Not verified. Never any identifier, seller detail or inspector note.
   */
  verified: VerifiedPublicReport | null;
  /** Verified listings: the branded PDF report to download, once it has been made. */
  report_pdf_url: string | null;
}

export interface VerifiedPublicReport {
  listed_by: 'TrustDrive';
  remarks: string | null;
  checks: { label: string; section: string; condition: string; tone: 'good' | 'average' | 'poor' | 'unknown' }[];
}

/** Every key the public car card may carry; the API builds cards from this list only. */
export const PUBLIC_CARD_KEYS = ['id', 'slug', 'title', 'price_paise', 'year', 'km', 'fuel', 'transmission', 'city', 'hub', 'score', 'status', 'cover_url', 'highlights', 'channel'] as const;
/** Every key the public car page may carry, on top of the card's. */
export const PUBLIC_DETAIL_KEYS = [...PUBLIC_CARD_KEYS, 'registration_masked', 'photos', 'report', 'hub_id', 'in_wishlist', 'verified', 'report_pdf_url'] as const;

export const enquiryBody = z.object({ message: z.string().trim().min(5).max(1000) }).strict();

// ---------------------------------------------------------------- test drives
export const bookTestDriveBody = z.object({ slot_start: isoTime }).strict();
export const testDriveCommandBody = z.object({ version, reason: z.string().trim().max(300).optional() }).strict();

export interface TestDriveView {
  id: string;
  listing_id: string;
  listing_title: string;
  listing_slug: string;
  customer_user_id: string;
  customer_phone_masked: string;
  hub: string | null;
  slot_start: string;
  slot_end: string;
  status: string;
  version: number;
}

// ---------------------------------------------------------------- reservations & payments
export const reserveBody = z.object({}).strict();

export interface CheckoutView {
  payment_id: string;
  provider: 'razorpay' | 'simulated';
  provider_order_id: string;
  amount_paise: number;
  currency: 'INR';
  /** Razorpay only: public key id for Checkout. */
  key_id?: string;
}

export interface ReservationView {
  id: string;
  reservation_number: string;
  listing_id: string;
  listing_title: string;
  listing_slug: string;
  price_snapshot_paise: number;
  deposit_paise: number;
  status: string;
  hold_expires_at: string;
  checkout: CheckoutView | null;
  created_at: string;
  version: number;
  /** Set once Trust Drive has turned the reservation into a sale order. */
  sale_order_id: string | null;
}

export const razorpayCheckoutResultBody = z
  .object({ razorpay_order_id: z.string().min(5).max(64), razorpay_payment_id: z.string().min(5).max(64), razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
export const cancelReservationBody = z.object({ reason: z.string().trim().max(300).optional() }).strict();

// ---------------------------------------------------------------- sale orders
export const createSaleOrderBody = z.object({ reservation_id: uuid }).strict();
export const recordPaymentBody = z
  .object({ amount_paise: paise, bank_reference: z.string().trim().min(6).max(40) })
  .strict();
export const deliverBody = z.object({ version, delivery_km: z.number().int().min(0).max(2_000_000) }).strict();

// ---------------------------------------------------------------- saved searches & price alerts
export const searchFiltersSchema = z
  .object({
    city: z.string().trim().max(60).optional(),
    make: z.string().trim().max(60).optional(),
    fuel: z.string().trim().max(20).optional(),
    transmission: z.enum(['manual', 'automatic']).optional(),
    price_min: z.number().int().min(0).optional(),
    price_max: z.number().int().min(0).optional(),
    year_min: z.number().int().min(1990).max(2100).optional(),
    km_max: z.number().int().min(0).max(2_000_000).optional(),
  })
  .strict();
export const saveSearchBody = z.object({ name: z.string().trim().max(80).optional(), filters: searchFiltersSchema }).strict();
export const updateSavedSearchBody = z.object({ alert: z.boolean().optional(), name: z.string().trim().min(2).max(80).optional() }).strict();
export const wishlistAlertBody = z.object({ price_alert: z.boolean() }).strict();
export interface SavedSearchView {
  id: string;
  name: string;
  filters: z.infer<typeof searchFiltersSchema>;
  alert: boolean;
  /** Cars that match right now. */
  matching_now: number;
  created_at: string;
}

// ---------------------------------------------------------------- add-ons
export interface AddonOfferView {
  id: string;
  kind: 'warranty' | 'rsa' | 'service_pack' | string;
  name: string;
  description: string;
  price_paise: number;
  term_months: number;
  provider_name: string;
  eligible: boolean;
  reasons: string[];
}
export interface AddonProductView {
  id: string;
  code: string;
  kind: string;
  name: string;
  description: string;
  price_paise: number;
  cost_paise: number;
  provider_name: string;
  term_months: number;
  max_vehicle_age_years: number | null;
  max_km: number | null;
  active: boolean;
  version: number;
}
export interface AddonItemView {
  id: string;
  addon_id: string;
  kind: string;
  name: string;
  price_paise: number;
  term_months: number;
  provider_name: string;
  certificate_number: string | null;
  starts_on: string | null;
  ends_on: string | null;
}
export const addAddonBody = z.object({ addon_id: uuid }).strict();
export const updateAddonBody = z
  .object({ version, price_paise: paise.optional(), cost_paise: z.number().int().min(0).max(10_00_000_00).optional(), active: z.boolean().optional(), description: z.string().trim().min(10).max(400).optional() })
  .strict();

export interface SaleOrderView {
  id: string;
  so_number: string;
  listing_id: string;
  listing_title: string;
  vehicle_id: string;
  registration: string | null;
  buyer_user_id: string;
  buyer_phone_masked: string;
  agreed_price_paise: number;
  addons: AddonItemView[];
  addons_total_paise: number;
  /** Car plus add-ons: what the buyer pays in all. */
  total_paise: number;
  paid_paise: number;
  balance_paise: number;
  status: string;
  payments: { id: string; purpose: string; provider: string; amount_paise: number; status: string; reference: string | null }[];
  delivered_at: string | null;
  version: number;
}
