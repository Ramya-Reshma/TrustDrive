/** Buyer add-ons sold with a car: extended warranty, roadside assistance, service packs. */

export const ADDON_KINDS = ['warranty', 'rsa', 'service_pack'] as const;
export type AddonKind = (typeof ADDON_KINDS)[number];

export interface AddonRules {
  active: boolean;
  maxVehicleAgeYears: number | null;
  maxKm: number | null;
}

/** Why this add-on cannot be sold with this car (empty: it can). */
export function addonIneligibility(a: AddonRules, car: { mfgYear: number | null; km: number | null; now: Date }): string[] {
  const out: string[] = [];
  if (!a.active) out.push('No longer offered');
  if (a.maxVehicleAgeYears !== null) {
    if (car.mfgYear === null) out.push('Car’s year unknown');
    else if (car.now.getUTCFullYear() - car.mfgYear > a.maxVehicleAgeYears) out.push(`Only for cars up to ${a.maxVehicleAgeYears} years old`);
  }
  if (a.maxKm !== null) {
    if (car.km === null) out.push('Car’s km unknown');
    else if (car.km > a.maxKm) out.push(`Only for cars under ${a.maxKm.toLocaleString('en-IN')} km`);
  }
  return out;
}

/** Cover runs from delivery for the term (last day inclusive). */
export function coverEnds(start: Date, termMonths: number): Date {
  const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + termMonths, start.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - 1);
  return d;
}

/** Add-ons can change only while the sale waits for payment, and never below what is already paid. */
export function addonChangeBlocker(f: { status: string; paidPaise: number; newTotalPaise: number }): string | null {
  if (f.status !== 'payment_pending') return 'Add-ons can only be changed before the sale is paid in full';
  if (f.paidPaise > f.newTotalPaise) return 'More has already been paid than the new total; refund first';
  return null;
}
