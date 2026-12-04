import { createHash } from 'node:crypto';
import type { RegistrationRecord } from '@trust-drive/domain';
import type { AppConfig } from '../config/env';

/**
 * Registration (VAHAN) data port. The licensed provider is still to be chosen (decision D8); until then
 * development uses a simulated register and production runs with lookups switched off (`none`).
 */
export interface RegistrationProvider {
  readonly name: string;
  readonly enabled: boolean;
  lookup(registration: string): Promise<RegistrationRecord>;
}
export const REGISTRATION_PROVIDER = Symbol('REGISTRATION_PROVIDER');

export class DisabledRegistrationProvider implements RegistrationProvider {
  readonly name = 'none';
  readonly enabled = false;
  async lookup(): Promise<RegistrationRecord> {
    throw new Error('Registration lookups are not configured (REGISTRATION_LOOKUP_PROVIDER=none)');
  }
}

const MAKES = [
  ['MARUTI SUZUKI INDIA LTD', 'SWIFT VXI'],
  ['HYUNDAI MOTOR INDIA LTD', 'CRETA 1.5 SX'],
  ['TATA MOTORS LTD', 'NEXON XZ PLUS'],
  ['MAHINDRA AND MAHINDRA LTD', 'XUV700 AX7'],
  ['HONDA CARS INDIA LTD', 'CITY VX CVT'],
  ['TOYOTA KIRLOSKAR MOTOR PVT LTD', 'INNOVA CRYSTA 2.4'],
] as const;

/**
 * A deterministic fake register for development and tests. Numbers in the "ZZ" series pick an outcome by
 * their last digits: …0001 not found · …0002 blacklisted · …0003 loan on record · …0004 theft reported ·
 * …0005 insurance and PUC expired · …0006 third owner · …0007 registration suspended. Everything else is a
 * clean record derived from the number.
 */
export class SimulatedRegistrationProvider implements RegistrationProvider {
  readonly name = 'simulated';
  readonly enabled = true;

  async lookup(registration: string): Promise<RegistrationRecord> {
    const h = createHash('sha256').update(registration).digest();
    const special = /^[A-Z]{2}\d{1,2}ZZ\d+$/.test(registration) ? registration.slice(-4) : '';
    const [maker, model] = MAKES[h[0]! % MAKES.length]!;
    const year = 2014 + (h[1]! % 11);
    const base: RegistrationRecord = {
      found: special !== '0001',
      registration,
      maker,
      model,
      fuel: h[2]! % 3 === 0 ? 'DIESEL' : 'PETROL',
      color: ['WHITE', 'SILVER', 'GREY', 'RED', 'BLUE'][h[3]! % 5]!,
      mfgYear: year,
      registeredOn: `${year}-0${1 + (h[4]! % 9)}-1${h[5]! % 9}`,
      rtoOffice: `${registration.slice(0, 2)}-${registration.slice(2, 4)} RTO`,
      ownerSerial: special === '0006' ? 3 : 1 + (h[6]! % 2),
      ownerNameMasked: 'S****H K****R',
      chassisLast5: null,
      status: special === '0007' ? 'suspended' : 'active',
      hypothecated: special === '0003',
      financier: special === '0003' ? 'HDFC BANK LTD' : null,
      insuranceValidUntil: special === '0005' ? '2025-06-30' : '2027-06-30',
      insurer: 'ICICI LOMBARD GIC LTD',
      fitnessValidUntil: `${year + 15}-01-01`,
      pucValidUntil: special === '0005' ? '2025-01-31' : '2027-01-31',
      blacklisted: special === '0002',
      blacklistReason: special === '0002' ? 'Road tax dues' : null,
      theftReported: special === '0004',
    };
    return base.found ? base : { ...base, maker: null, model: null, fuel: null, color: null, mfgYear: null, registeredOn: null, rtoOffice: null, ownerSerial: null, ownerNameMasked: null, status: null };
  }
}

export function createRegistrationProvider(cfg: AppConfig): RegistrationProvider {
  return cfg.REGISTRATION_LOOKUP_PROVIDER === 'simulated' ? new SimulatedRegistrationProvider() : new DisabledRegistrationProvider();
}
