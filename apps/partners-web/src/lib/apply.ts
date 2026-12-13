import type { Dictionary } from '../i18n/en';

export interface ShopForm {
  legal_name: string;
  trade_name: string;
  gstin: string;
  address: string;
  city: string;
}

export const DOC_TYPES = ['gstin_certificate', 'pan_card', 'cancelled_cheque', 'trade_licence'] as const;
export type DocType = (typeof DOC_TYPES)[number];
export const REQUIRED_DOCS: readonly DocType[] = ['gstin_certificate', 'pan_card', 'cancelled_cheque'];

export const cleanGstin = (value: string) => value.toUpperCase().replace(/\s/g, '');

/** The same rule as the API: 2 digits (state), the PAN, 1 entity code, Z, 1 check character. */
export const gstinOk = (value: string) => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(value);

export function shopMissing(f: ShopForm, t: Dictionary): string[] {
  return [
    f.legal_name.trim().length < 3 ? t.apply.missingName : null,
    gstinOk(cleanGstin(f.gstin)) ? null : t.apply.missingGstin,
    f.address.trim().length < 10 ? t.apply.missingAddress : null,
  ].filter((m) => m !== null);
}

export function papersMissing(added: Partial<Record<DocType, unknown>>, t: Dictionary): string[] {
  return REQUIRED_DOCS.filter((d) => !added[d]).map((d) => t.apply.docs[d]);
}
