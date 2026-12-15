/** The business papers, in the order they are shown. */
export const DOC_TYPES = ['gstin_certificate', 'pan_card', 'cancelled_cheque', 'trade_licence'] as const;
export type DocType = (typeof DOC_TYPES)[number];

/** Sample numbers shown inside the empty boxes; the same in every language. */
export const GSTIN_EXAMPLE = '29ABCDE1234F1Z5';
export const PAN_EXAMPLE = 'ABCDE1234F';

export const cleanGstin = (value: string) => value.toUpperCase().replace(/\s/g, '');

/** The same rule as the API: 2 digits (state), the PAN, 1 entity code, Z, 1 check character. */
export const gstinOk = (value: string) => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(value);
