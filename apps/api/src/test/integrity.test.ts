import { createHash, randomUUID } from 'node:crypto';
import type { IntegrityFlagView, SyncMutation, TemplateView } from '@trust-drive/contracts';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, makeInspector, mut, type Inspector } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

const HERE = { lat: 12.9716, lng: 77.5946 };
const iso = (d: Date) => d.toISOString();

/**
 * A real JPEG whose picture hash is stable across re-encoding on any platform: a grey 9×8 grid (the hash's
 * own sampling grid) where every cell differs from its right-hand neighbour by at least 24 levels, so JPEG
 * noise can never flip a comparison. The pattern is unique to the seed.
 */
async function picture(seed: number, quality = 90): Promise<Buffer> {
  const cols = 9;
  const rows = 8;
  const cw = 12;
  const ch = 8;
  const w = cols * cw;
  const h = rows * ch;
  let s = (seed * 9301 + 49297) % 233280;
  const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  const grid: number[] = [];
  for (let y = 0; y < rows; y++) {
    let v = 40 + Math.floor(rnd() * 176);
    for (let x = 0; x < cols; x++) {
      grid.push(v);
      const step = 24 + Math.floor(rnd() * 40);
      let up = rnd() < 0.5;
      if (v + step > 235) up = false;
      if (v - step < 20) up = true;
      v = up ? v + step : v - step;
    }
  }
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = grid[Math.floor(y / ch) * cols + Math.floor(x / cw)]!;
      px.set([v, v, v], (y * w + x) * 3);
    }
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality }).toBuffer();
}

async function uploadBytes(t: TestApp, s: Session, bytes: Buffer): Promise<string> {
  const id = randomUUID();
  const slot = await s
    .auth(t.http.post('/v1/media/upload-slots'))
    .send({ client_media_id: id, context_type: 'inspection', mime: 'image/jpeg', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
    .expect(200);
  const url = new URL(slot.body.data.upload.url);
  await t.http.put(url.pathname + url.search).set('content-type', 'image/jpeg').send(bytes).expect(200);
  await s.auth(t.http.post(`/v1/media/${id}/complete`)).expect(200);
  return id;
}

interface ShotOverride {
  bytes?: Buffer;
  capturedAt?: Date;
  lat?: number;
  lng?: number;
}

describe('inspection integrity checks (fraud signals, roadmap R4)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let lead: Session;
  let seed = Math.floor(Math.random() * 100_000);

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, lead] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'qc_lead')]);
  });
  afterAll(async () => {
    await t.close();
  });

  async function newJob() {
    const seller = await login(t, randomPhone());
    const registration = randomRegistration();
    const created = await seller.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send({ registration, km_driven: 42000, city_slug: 'bengaluru' }).expect(201);
    const caseId = created.body.data.case_id as string;
    const q = await ops.auth(t.http.post(`/v1/ops/cases/${caseId}/qualify`)).send({ version: 1 }).expect(200);
    const ins = await makeInspector(t);
    const job = await ops
      .auth(t.http.post(`/v1/ops/cases/${caseId}/evaluation-jobs`))
      .send({ case_version: q.body.data.version, scheduled_start: new Date(Date.now() + 3600_000).toISOString(), address: '12 MG Road, Bengaluru', assignee_id: ins.session.userId })
      .expect(201);
    const [c] = await migratorQuery<{ vehicle_id: string }>(`select vehicle_id from acquisition.acquisition_cases where id = $1`, [caseId]);
    return { jobId: job.body.data.id as string, registration, ins, vehicleId: c!.vehicle_id };
  }

  /** Inspector completes the job; returns the inspection id and the media id of each shot. */
  async function inspect(ins: Inspector, jobId: string, o: { registrationSeen: string; odometerKm: number; shots?: Record<string, ShotOverride> }) {
    const pull = await ins.session.auth(t.http.get('/v1/inspector/sync')).set('X-Device-Id', ins.deviceId).expect(200);
    const template = pull.body.data.templates[0] as TemplateView;
    const inspectionId = randomUUID();
    const start = new Date();
    const mutations: SyncMutation[] = [
      mut('START_INSPECTION', { inspection_id: inspectionId, job_id: jobId, template_id: template.id, started_at: iso(start) }),
      mut('CHECK_IN', { inspection_id: inspectionId, at: iso(start), ...HERE, accuracy_m: 10 }),
      mut('SET_IDENTITY', { inspection_id: inspectionId, registration_seen: o.registrationSeen, odometer_km: o.odometerKm }),
    ];
    for (const item of template.items) {
      const answer = item.input_type === 'flag' ? { severity: null, value: false } : item.input_type === 'condition' ? { severity: 'ok' } : { value: 'n/a' };
      mutations.push(mut('UPSERT_ANSWER', { inspection_id: inspectionId, answer_id: randomUUID(), item_code: item.code, ...answer, updated_at: iso(new Date()) }));
    }
    for (const position of ['fl', 'fr', 'rl', 'rr']) mutations.push(mut('UPSERT_TYRE', { inspection_id: inspectionId, position, tread_mm: 6.5 }));
    const media: Record<string, string> = {};
    for (const shot of template.shots.filter((s) => s.required)) {
      const ov = o.shots?.[shot.code] ?? {};
      const mediaId = await uploadBytes(t, ins.session, ov.bytes ?? (await picture(++seed)));
      media[shot.code] = mediaId;
      mutations.push(
        mut('ATTACH_MEDIA', { inspection_id: inspectionId, media_id: mediaId, shot_code: shot.code, captured_at: iso(ov.capturedAt ?? new Date()), lat: ov.lat ?? HERE.lat + 0.0005, lng: ov.lng ?? HERE.lng }),
      );
    }
    mutations.push(mut('SUBMIT_INSPECTION', { inspection_id: inspectionId, submitted_at: iso(new Date()) }));
    const pushed = await ins.session.auth(t.http.post('/v1/inspector/sync/mutations')).set('X-Device-Id', ins.deviceId).send({ mutations }).expect(200);
    expect(pushed.body.data.results.every((r: { status: string }) => r.status === 'applied')).toBe(true);
    return { inspectionId, media, shots: template.shots.filter((s) => s.required).map((s) => s.code) };
  }

  const claim = async (id: string) => (await qc.auth(t.http.post(`/v1/ops/inspections/${id}/qc/claim`)).expect(200)).body.data;

  it('a clean inspection has no blocking flags and is approved; its photos are hashed', async () => {
    const job = await newJob();
    const done = await inspect(job.ins, job.jobId, { registrationSeen: job.registration, odometerKm: 42100 });
    const d = await claim(done.inspectionId);
    expect(d.integrity.checked_at).not.toBeNull();
    expect(d.integrity.flags.filter((f: IntegrityFlagView) => f.severity === 'critical')).toEqual([]);
    await qc.auth(t.http.post(`/v1/ops/inspections/${done.inspectionId}/qc/decision`)).send({ version: d.version, outcome: 'approved' }).expect(200);
    const [h] = await migratorQuery<{ hashed: number; total: number }>(
      `select count(*) filter (where mo.phash_status = 'done')::int as hashed, count(*)::int as total
         from inspection.inspection_media im join media.media_objects mo on mo.id = im.media_id where im.inspection_id = $1`,
      [done.inspectionId],
    );
    expect(h!.hashed).toBe(h!.total);
  }, 60_000);

  it('reused photos, a rolled-back odometer, the wrong plate and old photos block approval until a QC lead clears them', async () => {
    // Car A, inspected honestly.
    const a = await newJob();
    const first = await inspect(a.ins, a.jobId, { registrationSeen: a.registration, odometerKm: 42100 });
    const [frontA, rearA] = [first.media[first.shots[0]!]!, first.media[first.shots[1]!]!];

    // Car B: odometer was 80,000 km on a document last month; the inspector reports 41,000.
    const b = await newJob();
    await migratorQuery(`insert into vehicle.vehicle_odometer_readings (vehicle_id, km, source, recorded_at) values ($1, 80000, 'document', now() - interval '30 days')`, [b.vehicleId]);
    // Same file as car A's first shot; the same picture re-encoded for the second; one photo from 3 days ago; one 30 km away.
    const reusedBytes = await readMedia(frontA);
    const reencoded = await sharp(await readMedia(rearA)).jpeg({ quality: 60 }).toBuffer();
    const [s0, s1, s2, s3] = first.shots;
    const fraud = await inspect(b.ins, b.jobId, {
      registrationSeen: randomRegistration(),
      odometerKm: 41000,
      shots: {
        [s0!]: { bytes: reusedBytes },
        [s1!]: { bytes: reencoded },
        [s2!]: { capturedAt: new Date(Date.now() - 3 * 86_400_000) },
        [s3!]: { lat: 13.1986, lng: 77.7066 },
      },
    });

    // The submitted event already ran the checks: the QC queue shows the counts.
    await drainOutbox(t);
    const queue = (await qc.auth(t.http.get('/v1/ops/qc/queue')).expect(200)).body.data;
    const row = queue.find((r: { inspection_id: string }) => r.inspection_id === fraud.inspectionId);
    expect(row.integrity.critical).toBeGreaterThanOrEqual(5);

    const d = await claim(fraud.inspectionId);
    const flags = d.integrity.flags as IntegrityFlagView[];
    const codes = flags.map((f) => `${f.code}:${f.severity}`);
    for (const c of ['registration_mismatch:critical', 'odometer_rollback:critical', 'photo_reused:critical', 'photo_near_duplicate:critical', 'photo_before_visit:critical', 'photo_far_from_checkin:warning']) {
      expect(codes).toContain(c);
    }
    expect(flags.find((f) => f.code === 'photo_reused')!.message).toContain(a.registration);

    // Approval is blocked.
    const blocked = await qc.auth(t.http.post(`/v1/ops/inspections/${fraud.inspectionId}/qc/decision`)).send({ version: d.version, outcome: 'approved' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('INTEGRITY_FLAGS_OPEN');

    // A reviewer may clear a warning but not a critical flag; the inspector can clear nothing.
    const warning = flags.find((f) => f.code === 'photo_far_from_checkin')!;
    const criticals = flags.filter((f) => f.severity === 'critical');
    const clear = (s: Session, f: IntegrityFlagView, reason = 'Explained after a call with the inspector and the seller') =>
      s.auth(t.http.post(`/v1/ops/inspections/${fraud.inspectionId}/integrity-flags/${f.id}/clear`)).send({ reason });
    expect((await clear(qc, criticals[0]!)).status).toBe(403);
    expect((await clear(b.ins.session, warning)).status).toBe(403);
    expect((await clear(qc, warning, 'short')).status).toBe(422);
    await clear(qc, warning).expect(200);
    for (const f of criticals) await clear(lead, f).expect(200);
    expect((await clear(lead, criticals[0]!)).status).toBe(409);

    // Re-running keeps cleared flags cleared.
    const rerun = (await qc.auth(t.http.post(`/v1/ops/inspections/${fraud.inspectionId}/integrity/run`)).expect(200)).body.data as IntegrityFlagView[];
    expect(rerun.filter((f) => f.severity === 'critical' && f.status === 'open')).toEqual([]);
    expect(rerun.find((f) => f.code === 'odometer_rollback')!.cleared_reason).toContain('Explained');

    const again = await claim(fraud.inspectionId);
    await qc.auth(t.http.post(`/v1/ops/inspections/${fraud.inspectionId}/qc/decision`)).send({ version: again.version, outcome: 'approved' }).expect(200);
    const [audit] = await migratorQuery<{ n: number }>(`select count(*)::int as n from platform.audit_log where action = 'integrity.flag_cleared' and entity_id = $1`, [fraud.inspectionId]);
    expect(audit!.n).toBe(criticals.length + 1);

    // Inspector integrity: the lead sees the cleared critical flags against car B's inspector; reviewers cannot.
    const metrics = (await lead.auth(t.http.get('/v1/ops/inspectors/integrity?days=30')).expect(200)).body.data;
    const m = metrics.find((r: { inspector_id: string }) => r.inspector_id === b.ins.session.userId);
    expect(m).toMatchObject({ inspections: 1, approved: 1, flagged_inspections: 1 });
    expect(m.critical_flags).toBe(criticals.length);
    expect(m.critical_cleared).toBe(criticals.length);
    await qc.auth(t.http.get('/v1/ops/inspectors/integrity')).expect(403);
  }, 120_000);

  async function readMedia(id: string): Promise<Buffer> {
    const [r] = await migratorQuery<{ object_key: string }>(`select object_key from media.media_objects where id = $1`, [id]);
    const { STORAGE } = await import('../media/storage');
    const storage = t.app.get(STORAGE);
    return (await storage.read('private', r!.object_key))!;
  }
});
