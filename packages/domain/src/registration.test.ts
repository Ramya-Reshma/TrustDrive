import { describe, expect, it } from 'vitest';
import { hasBlockingFlags, normalizeFuel, registrationFlags, type RegistrationRecord } from './registration';

const now = new Date('2026-12-02');
const rec = (o: Partial<RegistrationRecord> = {}): RegistrationRecord => ({
  found: true,
  registration: 'KA05MN1234',
  maker: 'HYUNDAI MOTOR INDIA LTD',
  model: 'CRETA 1.5 SX',
  fuel: 'PETROL',
  color: 'WHITE',
  mfgYear: 2021,
  registeredOn: '2021-03-04',
  rtoOffice: 'KA-05 Jayanagar',
  ownerSerial: 1,
  ownerNameMasked: 'R****A R****A',
  chassisLast5: '12345',
  status: 'active',
  hypothecated: false,
  financier: null,
  insuranceValidUntil: '2027-03-01',
  insurer: 'ICICI Lombard',
  fitnessValidUntil: '2036-03-03',
  pucValidUntil: '2027-01-01',
  blacklisted: false,
  blacklistReason: null,
  theftReported: false,
  ...o,
});

describe('registration lookup', () => {
  it('a clean record has no flags', () => {
    expect(registrationFlags(rec(), now)).toEqual([]);
  });

  it('theft, blacklist, inactive and chassis mismatch block; loans and expiries warn', () => {
    const f = registrationFlags(
      rec({ theftReported: true, blacklisted: true, blacklistReason: 'tax dues', status: 'suspended', hypothecated: true, financier: 'HDFC Bank', insuranceValidUntil: '2026-01-01', fitnessValidUntil: '2026-06-01', ownerSerial: 3 }),
      now,
      { sellerDeclaredOwners: 1, vehicleChassis: 'MA3EWDE1S00199999' },
    );
    expect(f.map((x) => `${x.code}:${x.severity}`)).toEqual([
      'theft_reported:critical',
      'blacklisted:critical',
      'registration_inactive:critical',
      'hypothecated:warning',
      'fitness_expired:warning',
      'insurance_expired:info',
      'more_owners_than_declared:warning',
      'chassis_mismatch:critical',
    ]);
    expect(f[1]!.message).toContain('tax dues');
    expect(hasBlockingFlags(f)).toBe(true);
    expect(hasBlockingFlags(registrationFlags(rec({ hypothecated: true }), now))).toBe(false);
  });

  it('not found is a warning, fuel words are normalised', () => {
    expect(registrationFlags(rec({ found: false }), now)).toEqual([expect.objectContaining({ code: 'not_found', severity: 'warning' })]);
    expect(normalizeFuel('PETROL/CNG')).toBe('cng');
    expect(normalizeFuel('DIESEL')).toBe('diesel');
    expect(normalizeFuel('ELECTRIC(BOV)')).toBe('electric');
    expect(normalizeFuel(null)).toBeNull();
  });
});
