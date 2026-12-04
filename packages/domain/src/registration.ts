/**
 * Registration (VAHAN) lookup rules. A licensed data provider returns what the RTO record says about a
 * registration number; these functions turn that into flags and decide what blocks buying or selling the car.
 */

export interface RegistrationRecord {
  found: boolean;
  registration: string;
  maker: string | null;
  model: string | null;
  fuel: string | null;
  color: string | null;
  /** Year of manufacture. */
  mfgYear: number | null;
  registeredOn: string | null;
  rtoOffice: string | null;
  /** 1 = first owner. */
  ownerSerial: number | null;
  ownerNameMasked: string | null;
  chassisLast5: string | null;
  status: 'active' | 'inactive' | 'suspended' | null;
  hypothecated: boolean;
  financier: string | null;
  insuranceValidUntil: string | null;
  insurer: string | null;
  fitnessValidUntil: string | null;
  pucValidUntil: string | null;
  blacklisted: boolean;
  blacklistReason: string | null;
  theftReported: boolean;
}

export type LookupSeverity = 'critical' | 'warning' | 'info';
export interface LookupFlag {
  code: string;
  severity: LookupSeverity;
  message: string;
}

/** What the record means for buying the car. Critical flags stop offers, auctions and listings until an admin accepts them. */
export function registrationFlags(r: RegistrationRecord, now: Date, ctx: { sellerDeclaredOwners?: number | null; vehicleChassis?: string | null } = {}): LookupFlag[] {
  if (!r.found) return [{ code: 'not_found', severity: 'warning', message: 'The RTO record for this number was not found; check the RC by hand' }];
  const out: LookupFlag[] = [];
  const past = (d: string | null) => !!d && new Date(d).getTime() < now.getTime();
  if (r.theftReported) out.push({ code: 'theft_reported', severity: 'critical', message: 'A theft is reported against this registration' });
  if (r.blacklisted) out.push({ code: 'blacklisted', severity: 'critical', message: `The RTO has blacklisted this car${r.blacklistReason ? `: ${r.blacklistReason}` : ''}` });
  if (r.status && r.status !== 'active') out.push({ code: 'registration_inactive', severity: 'critical', message: `Registration is ${r.status}` });
  if (r.hypothecated) out.push({ code: 'hypothecated', severity: 'warning', message: `Loan on record${r.financier ? ` with ${r.financier}` : ''}: the financier's NOC is needed to buy it` });
  if (past(r.fitnessValidUntil)) out.push({ code: 'fitness_expired', severity: 'warning', message: `Fitness certificate expired on ${r.fitnessValidUntil}` });
  if (past(r.insuranceValidUntil)) out.push({ code: 'insurance_expired', severity: 'info', message: `Insurance expired on ${r.insuranceValidUntil}` });
  if (past(r.pucValidUntil)) out.push({ code: 'puc_expired', severity: 'info', message: `PUC expired on ${r.pucValidUntil}` });
  if (ctx.sellerDeclaredOwners && r.ownerSerial && r.ownerSerial > ctx.sellerDeclaredOwners) {
    out.push({ code: 'more_owners_than_declared', severity: 'warning', message: `RTO record shows owner number ${r.ownerSerial}; the seller said ${ctx.sellerDeclaredOwners}` });
  }
  if (ctx.vehicleChassis && r.chassisLast5 && !ctx.vehicleChassis.toUpperCase().endsWith(r.chassisLast5.toUpperCase())) {
    out.push({ code: 'chassis_mismatch', severity: 'critical', message: `Chassis on the RTO record ends ${r.chassisLast5}, not as recorded for this car` });
  }
  return out;
}

export function hasBlockingFlags(flags: { severity: LookupSeverity }[]): boolean {
  return flags.some((f) => f.severity === 'critical');
}

/** Normalises the provider's fuel words to ours. */
export function normalizeFuel(f: string | null): string | null {
  if (!f) return null;
  const s = f.toLowerCase();
  if (s.includes('cng')) return 'cng';
  if (s.includes('electric') || s === 'ev') return 'electric';
  if (s.includes('hybrid')) return 'hybrid';
  if (s.includes('diesel')) return 'diesel';
  if (s.includes('petrol') || s.includes('gasoline')) return 'petrol';
  return null;
}

export const LOOKUP_POLICY = {
  /** A lookup younger than this is reused instead of paying the provider again. */
  cacheHours: 24,
} as const;
