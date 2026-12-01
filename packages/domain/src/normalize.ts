/**
 * Normalisation rules for identifiers used in uniqueness checks.
 * See docs/architecture/05-data-model.md §1 (Normalization).
 */

/** Uppercase, strip spaces, hyphens, dots and slashes. "ka-05 mn 1234" → "KA05MN1234" */
export function normalizeRegistration(input: string): string {
  return input.toUpperCase().replace(/[\s\-./]/g, '');
}

// Standard state series (e.g. KA05MN1234, DL3CAB1234, KA011234) and Bharat series (e.g. 22BH1234AA).
const STATE_SERIES = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/;
const BH_SERIES = /^\d{2}BH\d{4}[A-Z]{1,2}$/;

export function isValidRegistration(normalized: string): boolean {
  return STATE_SERIES.test(normalized) || BH_SERIES.test(normalized);
}

/** Uppercase and strip whitespace. VINs never contain I, O or Q. */
export function normalizeVin(input: string): string {
  return input.toUpperCase().replace(/\s/g, '');
}

export function isValidVin(normalized: string): boolean {
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(normalized);
}

/**
 * Normalises an Indian mobile number to E.164 (+91XXXXXXXXXX).
 * Returns null when the input is not a valid Indian mobile number (launch is India-only).
 */
export function normalizeIndianMobile(input: string): string | null {
  let digits = input.replace(/[^\d+]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('0091')) digits = digits.slice(4);
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return `+91${digits}`;
}

/** "+919876543210" → "+91******3210" for logs and staff views. */
export function maskPhone(e164: string): string {
  if (e164.length < 6) return '****';
  return `${e164.slice(0, 3)}******${e164.slice(-4)}`;
}
