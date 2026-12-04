import { describe, expect, it } from 'vitest';
import { blockingFlags, dhashFromPixels, distanceM, hammingHex, identityFlags, odometerFlags, photoFlags, type PhotoFacts } from './integrity';

const now = new Date('2026-12-02T06:00:00Z');
const photo = (id: string, over: Partial<PhotoFacts> = {}): PhotoFacts => ({
  mediaId: id,
  label: id,
  sha256: id.padEnd(64, '0'),
  phash: null,
  capturedAt: new Date('2026-12-02T05:30:00Z'),
  lat: 12.9716,
  lng: 77.5946,
  ...over,
});

describe('integrity: hashing and distance', () => {
  it('difference hash and Hamming distance', () => {
    const rising = Array.from({ length: 72 }, (_, i) => i % 9);
    const falling = Array.from({ length: 72 }, (_, i) => 8 - (i % 9));
    expect(dhashFromPixels(rising)).toBe('0000000000000000');
    expect(dhashFromPixels(falling)).toBe('ffffffffffffffff');
    expect(hammingHex('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hammingHex('00000000000000f0', '0000000000000000')).toBe(4);
    expect(() => dhashFromPixels([1, 2, 3])).toThrow();
  });

  it('great-circle distance', () => {
    // MG Road to Bengaluru airport is roughly 30 km.
    const d = distanceM({ lat: 12.9756, lng: 77.6066 }, { lat: 13.1986, lng: 77.7066 });
    expect(d).toBeGreaterThan(25_000);
    expect(d).toBeLessThan(30_000);
  });
});

describe('integrity: identity and odometer', () => {
  it('plate and chassis mismatches are critical', () => {
    expect(identityFlags({ vehicleRegistration: 'KA05MN1234', registrationSeen: 'ka-05 mn 1234', vehicleVin: null, vinEntered: null, earlierVins: [] })).toEqual([]);
    const f = identityFlags({ vehicleRegistration: 'KA05MN1234', registrationSeen: 'KA05MN1243', vehicleVin: 'MA3EWDE1S00123456', vinEntered: 'ma3ewde1s00999999', earlierVins: [] });
    expect(f.map((x) => [x.code, x.severity])).toEqual([
      ['registration_mismatch', 'critical'],
      ['vin_mismatch', 'critical'],
    ]);
  });

  it('rollback against verified readings only; seller gap is a warning; high use is info', () => {
    const earlier = [
      { km: 52_000, source: 'inspection', at: new Date('2026-06-01') },
      { km: 30_000, source: 'seller', at: new Date('2026-11-30') },
    ];
    const f = odometerFlags({ km: 41_000, earlier, mfgYear: 2025, now });
    expect(f.map((x) => [x.code, x.severity])).toEqual([
      ['odometer_rollback', 'critical'],
      ['odometer_declared_gap', 'warning'],
    ]);
    // Within tolerance, and only a seller reading higher: no rollback.
    expect(odometerFlags({ km: 51_950, earlier: earlier.slice(0, 1), mfgYear: 2018, now })).toEqual([]);
    expect(odometerFlags({ km: 10_000, earlier: [{ km: 60_000, source: 'seller', at: now }], mfgYear: 2020, now }).map((x) => x.code)).toEqual(['odometer_declared_gap']);
    expect(odometerFlags({ km: 200_000, earlier: [], mfgYear: 2024, now }).map((x) => x.code)).toEqual(['odometer_high_use']);
    expect(odometerFlags({ km: null, earlier: [], mfgYear: 2024, now }).map((x) => x.code)).toEqual(['odometer_missing']);
  });
});

describe('integrity: photos', () => {
  const checkin = { at: new Date('2026-12-02T05:20:00Z'), lat: 12.9716, lng: 77.5946, accuracyM: 15 };
  const visitStartedAt = new Date('2026-12-02T05:15:00Z');

  it('clean inspection has no flags', () => {
    expect(photoFlags({ photos: [photo('a'), photo('b')], matches: [], checkin, visitStartedAt })).toEqual([]);
  });

  it('reuse: identical file always critical; near-duplicate only for another car', () => {
    const f = photoFlags({
      photos: [photo('a'), photo('b')],
      matches: [
        { mediaId: 'a', otherInspectionId: 'x', otherJobNumber: 'JOB-1', otherRegistration: 'KA01AB1234', sameVehicle: true, exact: true, bits: 0 },
        { mediaId: 'b', otherInspectionId: 'y', otherJobNumber: 'JOB-2', otherRegistration: 'KA02CD5678', sameVehicle: false, exact: false, bits: 3 },
        { mediaId: 'b', otherInspectionId: 'z', otherJobNumber: 'JOB-3', otherRegistration: null, sameVehicle: true, exact: false, bits: 2 },
      ],
      checkin,
      visitStartedAt,
    });
    expect(f.map((x) => [x.code, x.subject, x.severity])).toEqual([
      ['photo_reused', 'x', 'critical'],
      ['photo_near_duplicate', 'y', 'critical'],
    ]);
    expect(f[0]!.message).toContain('earlier inspection of this car');
  });

  it('repeated picture, old photos, distance, missing GPS, no check-in', () => {
    const f = photoFlags({
      photos: [
        photo('front', { phash: '00000000000000ff' }),
        photo('rear', { phash: '00000000000000fe' }),
        photo('old', { capturedAt: new Date('2026-11-20T05:00:00Z') }),
        photo('early', { capturedAt: new Date('2026-12-02T03:00:00Z') }),
        photo('far', { lat: 13.1986, lng: 77.7066 }),
        photo('nogps1', { lat: null, lng: null }),
        photo('nogps2', { lat: null, lng: null }),
      ],
      matches: [],
      checkin,
      visitStartedAt,
    });
    const codes = f.map((x) => `${x.code}:${x.subject}:${x.severity}`);
    expect(codes).toContain('photo_repeated_in_inspection:front:warning');
    expect(codes).toContain('photo_before_visit:critical:critical');
    expect(codes).toContain('photo_before_visit:warning:warning');
    expect(codes).toContain('photo_far_from_checkin::warning');
    expect(codes).toContain('photo_missing_location::info');
    expect(photoFlags({ photos: [photo('a')], matches: [], checkin: null, visitStartedAt }).map((x) => x.code)).toEqual(['no_checkin']);
    // Untrusted check-in accuracy: no distance check.
    expect(photoFlags({ photos: [photo('far', { lat: 13.1986, lng: 77.7066 })], matches: [], checkin: { ...checkin, accuracyM: 900 }, visitStartedAt })).toEqual([]);
  });

  it('a whole inspection of reused pictures gives one flag per source, not one per photo', () => {
    const photos = Array.from({ length: 12 }, (_, i) => photo(`p${i}`, { sha256: 'f'.repeat(64) }));
    const matches = photos.map((ph) => ({ mediaId: ph.mediaId, otherInspectionId: 'x', otherJobNumber: 'JOB-9', otherRegistration: 'KA01AB1234', sameVehicle: false, exact: true, bits: 0 }));
    const f = photoFlags({ photos, matches, checkin, visitStartedAt });
    expect(f.map((x) => x.code)).toEqual(['photo_reused', 'photo_repeated_in_inspection']);
    expect(f[0]!.message).toMatch(/^12 photos identical .* and 9 more$/);
    expect(f[1]!.message).toContain('12 shots');
  });

  it('only open critical flags block approval', () => {
    expect(
      blockingFlags([
        { severity: 'critical' as const, status: 'open' },
        { severity: 'critical' as const, status: 'cleared' },
        { severity: 'warning' as const, status: 'open' },
      ]),
    ).toHaveLength(1);
  });
});
