/**
 * Inspection integrity rules (roadmap risk R4). Pure functions: the API gathers the facts, these decide
 * what is suspicious and how serious it is. Critical flags must be cleared by a QC lead before approval.
 */
import { normalizeRegistration, normalizeVin } from './normalize';

export const INTEGRITY_POLICY = {
  /** Two photos whose 64-bit difference hashes differ in at most this many bits are "the same picture". */
  nearDuplicateMaxBits: 5,
  /** A photo taken further than this from the check-in point. */
  photoMaxDistanceM: 1_000,
  /** Check-in GPS accuracy worse than this is not trusted for the distance check. */
  maxTrustedAccuracyM: 200,
  /** Photos taken this long before the visit started are old photos. */
  photoBeforeVisitMinutes: 60,
  /** More than this share of photos without GPS. */
  missingGpsShare: 0.2,
  /** Odometer lower than an earlier reading by more than this (km) is a rollback. */
  rollbackToleranceKm: 100,
  /** Gap to the seller's declared reading worth a warning (both conditions). */
  declaredGapKm: 10_000,
  declaredGapShare: 0.2,
  /** Average use above this per year of age. */
  highUseKmPerYear: 40_000,
} as const;

export type FlagSeverity = 'critical' | 'warning' | 'info';
export interface IntegrityFlag {
  code: string;
  subject: string;
  severity: FlagSeverity;
  message: string;
  detail: Record<string, unknown>;
}

/** Codes a QC reviewer sees, with the plain explanation shown next to each. */
export const INTEGRITY_CODES = {
  registration_mismatch: 'Registration plate seen differs from the car on the job',
  vin_mismatch: 'Chassis number differs from the one on record',
  photo_reused: 'A photo identical to one from another inspection',
  photo_near_duplicate: 'A photo that looks the same as one from another car',
  photo_repeated_in_inspection: 'The same picture used for two different shots',
  photo_before_visit: 'Photo taken before the visit',
  photo_far_from_checkin: 'Photo taken far from where the inspector checked in',
  photo_missing_location: 'Many photos have no location',
  no_checkin: 'Inspector did not check in at the car',
  odometer_missing: 'No odometer reading',
  odometer_rollback: 'Odometer lower than an earlier reading',
  odometer_declared_gap: 'Odometer far from what the seller declared',
  odometer_high_use: 'Unusually high use for the car’s age',
} as const;

// ------------------------------------------------------------------ hashing & distance
/** Difference hash from a 9×8 greyscale thumbnail (row-major, 72 bytes). */
export function dhashFromPixels(gray: ArrayLike<number>): string {
  if (gray.length !== 72) throw new Error('dhash needs a 9x8 greyscale image');
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits = (bits << 1n) | (gray[y * 9 + x]! > gray[y * 9 + x + 1]! ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

export function hammingHex(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}

// ------------------------------------------------------------------ identity
export function identityFlags(f: { vehicleRegistration: string | null; registrationSeen: string | null; vehicleVin: string | null; vinEntered: string | null; earlierVins: string[] }): IntegrityFlag[] {
  const out: IntegrityFlag[] = [];
  if (f.vehicleRegistration && f.registrationSeen && normalizeRegistration(f.registrationSeen) !== f.vehicleRegistration) {
    out.push({ code: 'registration_mismatch', subject: '', severity: 'critical', message: `Plate seen ${normalizeRegistration(f.registrationSeen)}, job is for ${f.vehicleRegistration}`, detail: { seen: f.registrationSeen, expected: f.vehicleRegistration } });
  }
  if (f.vinEntered) {
    const vin = normalizeVin(f.vinEntered);
    const known = [f.vehicleVin, ...f.earlierVins].filter((v): v is string => !!v).map(normalizeVin);
    const other = known.find((k) => k !== vin);
    if (other) out.push({ code: 'vin_mismatch', subject: '', severity: 'critical', message: `Chassis number ${vin} differs from ${other} on record`, detail: { entered: vin, on_record: other } });
  }
  return out;
}

// ------------------------------------------------------------------ odometer
export interface OdometerFacts {
  km: number | null;
  /** Earlier readings for this car (inspections, documents, seller declarations), excluding this inspection. */
  earlier: { km: number; source: string; at: Date }[];
  mfgYear: number | null;
  now: Date;
}

export function odometerFlags(f: OdometerFacts): IntegrityFlag[] {
  const p = INTEGRITY_POLICY;
  if (f.km === null) return [{ code: 'odometer_missing', subject: '', severity: 'warning', message: 'No odometer reading recorded', detail: {} }];
  const out: IntegrityFlag[] = [];
  const verified = f.earlier.filter((r) => r.source !== 'seller');
  const maxVerified = verified.reduce<{ km: number; source: string; at: Date } | null>((m, r) => (!m || r.km > m.km ? r : m), null);
  if (maxVerified && f.km < maxVerified.km - p.rollbackToleranceKm) {
    out.push({
      code: 'odometer_rollback',
      subject: '',
      severity: 'critical',
      message: `${f.km.toLocaleString('en-IN')} km now, but ${maxVerified.km.toLocaleString('en-IN')} km was recorded on ${maxVerified.at.toISOString().slice(0, 10)} (${maxVerified.source})`,
      detail: { km: f.km, earlier_km: maxVerified.km, earlier_source: maxVerified.source, earlier_at: maxVerified.at.toISOString() },
    });
  }
  const declared = [...f.earlier].filter((r) => r.source === 'seller').sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (declared) {
    const gap = Math.abs(f.km - declared.km);
    if (gap > p.declaredGapKm && gap > declared.km * p.declaredGapShare) {
      out.push({
        code: 'odometer_declared_gap',
        subject: '',
        severity: 'warning',
        message: `${f.km.toLocaleString('en-IN')} km read, seller declared ${declared.km.toLocaleString('en-IN')} km`,
        detail: { km: f.km, declared_km: declared.km },
      });
    }
  }
  if (f.mfgYear) {
    const years = Math.max(1, f.now.getUTCFullYear() - f.mfgYear + 0.5);
    const perYear = Math.round(f.km / years);
    if (perYear > p.highUseKmPerYear) out.push({ code: 'odometer_high_use', subject: '', severity: 'info', message: `About ${perYear.toLocaleString('en-IN')} km a year`, detail: { km_per_year: perYear } });
  }
  return out;
}

// ------------------------------------------------------------------ photos
export interface PhotoFacts {
  mediaId: string;
  label: string;
  sha256: string;
  phash: string | null;
  capturedAt: Date;
  lat: number | null;
  lng: number | null;
}
export interface PhotoMatch {
  /** The photo in this inspection. */
  mediaId: string;
  otherInspectionId: string;
  otherJobNumber: string;
  otherRegistration: string | null;
  sameVehicle: boolean;
  exact: boolean;
  bits: number;
}

export function photoFlags(f: {
  photos: PhotoFacts[];
  matches: PhotoMatch[];
  checkin: { at: Date; lat: number; lng: number; accuracyM: number | null } | null;
  visitStartedAt: Date;
}): IntegrityFlag[] {
  const p = INTEGRITY_POLICY;
  const out: IntegrityFlag[] = [];
  const byId = new Map(f.photos.map((x) => [x.mediaId, x]));

  if (!f.checkin) out.push({ code: 'no_checkin', subject: '', severity: 'warning', message: 'No check-in location or time at the car', detail: {} });

  // Reuse across inspections, one flag per other inspection: identical files are always critical;
  // pictures that only look the same matter when they belong to another car.
  const groups = new Map<string, { m: PhotoMatch; exact: string[]; near: string[] }>();
  for (const m of f.matches) {
    const photo = byId.get(m.mediaId);
    if (!photo) continue;
    const g = groups.get(m.otherInspectionId) ?? { m, exact: [], near: [] };
    if (m.exact) g.exact.push(photo.label);
    else if (!m.sameVehicle) g.near.push(photo.label);
    groups.set(m.otherInspectionId, g);
  }
  for (const [otherId, g] of groups) {
    const where = `${g.m.otherJobNumber}${g.m.otherRegistration ? ` (${g.m.otherRegistration})` : ''}`;
    const exact = unique(g.exact);
    const near = unique(g.near.filter((l) => !g.exact.includes(l)));
    if (exact.length) {
      out.push({
        code: 'photo_reused',
        subject: otherId,
        severity: 'critical',
        message: `${count(exact.length, 'photo')} identical to ${exact.length === 1 ? 'a file' : 'files'} from ${where}${g.m.sameVehicle ? ', an earlier inspection of this car' : ''}: ${listOf(exact)}`,
        detail: { other_inspection_id: otherId, same_vehicle: g.m.sameVehicle, shots: exact },
      });
    }
    if (near.length) {
      out.push({
        code: 'photo_near_duplicate',
        subject: otherId,
        severity: 'critical',
        message: `${count(near.length, 'photo')} ${near.length === 1 ? 'looks' : 'look'} the same as photos of another car in ${where}: ${listOf(near)}`,
        detail: { other_inspection_id: otherId, shots: near },
      });
    }
  }

  // The same picture used for several shots of this inspection: one flag per set of identical pictures.
  const parent = f.photos.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  for (let i = 0; i < f.photos.length; i++) {
    for (let j = i + 1; j < f.photos.length; j++) {
      const a = f.photos[i]!;
      const b = f.photos[j]!;
      if (a.sha256 === b.sha256 || (a.phash && b.phash && hammingHex(a.phash, b.phash) <= p.nearDuplicateMaxBits)) parent[root(j)] = root(i);
    }
  }
  const sets = new Map<number, PhotoFacts[]>();
  f.photos.forEach((ph, i) => sets.set(root(i), [...(sets.get(root(i)) ?? []), ph]));
  for (const set of sets.values()) {
    if (set.length < 2) continue;
    out.push({
      code: 'photo_repeated_in_inspection',
      subject: set[0]!.mediaId,
      severity: 'warning',
      message: `The same picture is used for ${set.length} shots: ${listOf(set.map((x) => x.label))}`,
      detail: { shots: set.map((x) => x.label) },
    });
  }

  // Times and places, one flag per kind.
  const visitStart = f.checkin ? new Date(Math.min(f.checkin.at.getTime(), f.visitStartedAt.getTime())) : f.visitStartedAt;
  const early = f.photos
    .map((ph) => ({ ph, min: (visitStart.getTime() - ph.capturedAt.getTime()) / 60_000 }))
    .filter((x) => x.min > p.photoBeforeVisitMinutes);
  for (const sev of ['critical', 'warning'] as const) {
    const these = early.filter((x) => (x.min > 24 * 60) === (sev === 'critical'));
    if (!these.length) continue;
    const worst = Math.max(...these.map((x) => x.min));
    out.push({
      code: 'photo_before_visit',
      subject: sev,
      severity: sev,
      message: `${count(these.length, 'photo')} taken before the visit started (up to ${worst > 24 * 60 ? `${Math.round(worst / 1440)} day(s)` : `${Math.round(worst)} min`} earlier): ${listOf(these.map((x) => x.ph.label))}`,
      detail: { shots: these.map((x) => x.ph.label), visit_started_at: visitStart.toISOString() },
    });
  }
  if (f.checkin && (f.checkin.accuracyM ?? 0) <= p.maxTrustedAccuracyM) {
    const checkin = f.checkin;
    const far = f.photos
      .filter((ph) => ph.lat !== null && ph.lng !== null)
      .map((ph) => ({ ph, d: distanceM(checkin, { lat: ph.lat!, lng: ph.lng! }) }))
      .filter((x) => x.d > p.photoMaxDistanceM);
    if (far.length) {
      const worst = Math.max(...far.map((x) => x.d));
      out.push({
        code: 'photo_far_from_checkin',
        subject: '',
        severity: 'warning',
        message: `${count(far.length, 'photo')} taken up to ${(worst / 1000).toFixed(1)} km from the check-in point: ${listOf(far.map((x) => x.ph.label))}`,
        detail: { shots: far.map((x) => x.ph.label), max_distance_m: Math.round(worst) },
      });
    }
  }
  const noGps = f.photos.filter((x) => x.lat === null || x.lng === null).length;
  if (f.photos.length > 0 && noGps / f.photos.length > p.missingGpsShare) {
    out.push({ code: 'photo_missing_location', subject: '', severity: 'info', message: `${noGps} of ${f.photos.length} photos have no location`, detail: { without_gps: noGps, photos: f.photos.length } });
  }
  return out;
}

const unique = (xs: string[]) => [...new Set(xs)];
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
function listOf(labels: string[], max = 3): string {
  return labels.length <= max ? labels.join(', ') : `${labels.slice(0, max).join(', ')} and ${labels.length - max} more`;
}

/** Approval is blocked while any critical flag is open. */
export function blockingFlags<T extends { severity: FlagSeverity; status: string }>(flags: T[]): T[] {
  return flags.filter((f) => f.severity === 'critical' && f.status === 'open');
}
