/** Phase 6 contracts: owner listings (Route 3), the dealer trade marketplace (Route 4), vehicle history. */
import { z } from 'zod';

const uuid = z.string().uuid();
const version = z.number().int().min(1);
const paise = z.number().int().min(1).max(100_00_00_000_00);

// ---------------------------------------------------------------- back office
export const createOwnerListingBody = z
  .object({ case_id: uuid, price_paise: paise, highlights: z.array(z.string().trim().min(2).max(80)).max(6).default([]) })
  .strict();
export const createTradeListingBody = z
  .object({ case_id: uuid.optional(), inventory_unit_id: uuid.optional(), price_paise: paise })
  .strict()
  .refine((b) => !!b.case_id !== !!b.inventory_unit_id, 'Give either case_id or inventory_unit_id');
export const renewListingBody = z.object({ version }).strict();
export const ownerSaleBody = z
  .object({
    version,
    buyer_phone: z.string().min(10).max(15),
    buyer_name: z.string().trim().min(2).max(120),
    sale_price_paise: paise,
    /** Signed Form 29/30 or RTO receipt (vehicle_document upload). */
    transfer_media_id: uuid,
  })
  .strict();
export const completeTradeBody = z
  .object({ version, handover_km: z.number().int().min(0).max(2_000_000), payment_reference: z.string().trim().min(6).max(60) })
  .strict();
export const cancelTradeBody = z.object({ version, reason: z.string().trim().min(3).max(300), dealer_at_fault: z.boolean() }).strict();

export interface TradePurchaseView {
  id: string;
  purchase_number: string;
  dealer: string;
  price_paise: number;
  buyer_premium_paise: number;
  status: string;
  created_at: string;
  completed_at: string | null;
  version: number;
}

// ---------------------------------------------------------------- seller (owner listing)
export const acceptAgreementBody = z.object({ challenge_id: uuid, code: z.string().regex(/^\d{6}$/) }).strict();

export interface SellerListingView {
  id: string;
  listing_number: string;
  title: string;
  slug: string;
  status: string;
  price_paise: number;
  expires_at: string | null;
  agreement: { accepted_at: string; terms_version: string } | null;
  terms: { version: string; fee_rule: string; fee_estimate_paise: number; listing_days: number };
  enquiries: number;
  test_drives: number;
}

// ---------------------------------------------------------------- dealer trade catalogue
export const tradeBuyBody = z.object({ challenge_id: uuid, code: z.string().regex(/^\d{6}$/) }).strict();

export interface TradeListingView {
  id: string;
  listing_number: string;
  title: string;
  year: number | null;
  km: number | null;
  fuel: string | null;
  transmission: string | null;
  city: string;
  price_paise: number;
  buyer_premium_paise: number;
  status: 'published' | 'reserved' | 'sold';
  expires_at: string | null;
  photos: { url: string; label: string | null }[];
  report: { overall_score: number; sections: { code: string; label: string; score: number }[]; red_flags: string[] };
  /** Present only to the dealer that bought it. */
  purchase: { purchase_number: string; status: string; pickup: string } | null;
}

// ---------------------------------------------------------------- vehicle history
export interface VehicleHistoryEvent {
  at: string;
  kind: 'case' | 'inspection' | 'route' | 'auction' | 'listing' | 'purchase' | 'sale' | 'ownership' | 'odometer';
  title: string;
  detail: string | null;
  ref: string | null;
}
export interface VehicleHistoryView {
  vehicle_id: string;
  registration: string | null;
  title: string;
  current_owner: string | null;
  events: VehicleHistoryEvent[];
}
