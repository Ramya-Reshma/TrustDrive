/**
 * DEVELOPMENT TOOL: plays the inspector app against a running local API so the QC screens can be
 * exercised before the phone app is run on a device.
 *
 *   pnpm --filter @trust-drive/api run simulate:inspection -- --phone 9000000003 [--minor brakes] [--km 43500] [--api http://localhost:4000]
 *
 * --km is the odometer reading (default 43,250). A certification after purchase needs a reading at or above
 * the handover km, or the integrity checks flag an odometer rollback and the car cannot be retailed.
 *
 * It logs in by OTP (needs OTP_DEV_ECHO=true), registers + approves a device (direct DB approval,
 * development only), takes the first assigned job without an inspection, uploads generated photos,
 * answers every checklist item and submits. Refuses to run when NODE_ENV=production.
 */
import { createHash, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import pg from 'pg';
import { loadRootEnv } from '../config/env';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

// ---------------------------------------------------------------- tiny PNG generator (solid colour + stripe)
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(width: number, height: number, rgb: [number, number, number], stripe: number): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * (width * 3 + 1) + 1 + x * 3;
      // stripe offset differs per photo, so every generated image has unique bytes
      const band = Math.floor((x + y + stripe * 7) / 24) % 2 === 0;
      raw[o] = band ? rgb[0] : 255 - rgb[0];
      raw[o + 1] = band ? rgb[1] : 255 - rgb[1];
      raw[o + 2] = band ? rgb[2] : 255 - rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---------------------------------------------------------------- main
async function main() {
  loadRootEnv();
  if (process.env.NODE_ENV === 'production') throw new Error('simulate-inspection is a development tool');
  const api = arg('api') ?? process.env.PUBLIC_API_BASE_URL ?? 'http://localhost:4000';
  const phone = arg('phone');
  const minor = arg('minor');
  const km = Number(arg('km') ?? 43250);
  if (!Number.isInteger(km) || km < 0) throw new Error('--km must be a whole number of kilometres');
  if (!phone) throw new Error('Pass --phone of a user with the inspector role (pnpm db:seed-staff -- --phone ... --role inspector)');

  let token = '';
  let deviceId = '';
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${api}/v1${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(deviceId ? { 'x-device-id': deviceId } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as { data: T; error?: { message: string } } | null;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${json?.error?.message ?? ''}`);
    return json!.data;
  };

  const otp = await call<{ challenge_id: string; dev_code?: string }>('POST', '/auth/otp/request', { phone });
  if (!otp.dev_code) throw new Error('OTP_DEV_ECHO must be true for the simulator');
  token = (await call<{ token: string }>('POST', '/auth/otp/verify', { challenge_id: otp.challenge_id, code: otp.dev_code, client: 'mobile', app: 'inspector' })).token;

  const device = await call<{ id: string; status: string }>('POST', '/inspector/devices', { device_fingerprint: `simulator-${phone}`, platform: 'android', model: 'Simulator', app_version: 'sim' });
  if (device.status !== 'approved') {
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL_MIGRATOR });
    await db.connect();
    await db.query(`update identity.staff_devices set status = 'approved', approved_at = now() where id = $1`, [device.id]);
    await db.end();
    console.log('Approved simulator device (development shortcut).');
  }
  deviceId = device.id;

  type Template = { id: string; items: { code: string; input_type: string; section: string }[]; shots: { code: string; required: boolean }[] };
  const pull = await call<{ jobs: { id: string; job_number: string; template_id: string; registration: string | null; inspection: unknown }[]; templates: Template[] }>('GET', '/inspector/sync');
  const job = pull.jobs.find((j) => !j.inspection);
  if (!job) throw new Error('No assigned job without an inspection. Schedule one in the back office and assign this inspector.');
  const template = pull.templates.find((t) => t.id === job.template_id)!;
  console.log(`Inspecting ${job.job_number} (${job.registration})`);

  const now = () => new Date().toISOString();
  const inspectionId = randomUUID();
  const m = (type: string, payload: Record<string, unknown>) => ({ client_mutation_id: randomUUID(), type, payload });
  const mutations = [
    m('START_INSPECTION', { inspection_id: inspectionId, job_id: job.id, template_id: template.id, started_at: now() }),
    m('CHECK_IN', { inspection_id: inspectionId, at: now(), lat: 12.9716, lng: 77.5946, accuracy_m: 12 }),
    m('SET_IDENTITY', { inspection_id: inspectionId, registration_seen: job.registration ?? 'KA01AA0001', odometer_km: km }),
    ...['fl', 'fr', 'rl', 'rr'].map((position, i) => m('UPSERT_TYRE', { inspection_id: inspectionId, position, tread_mm: 6 - i * 0.5 })),
  ];
  for (const item of template.items) {
    const severity = item.code === minor ? 'minor' : 'ok';
    const answer = item.input_type === 'flag' ? { severity: null, value: false } : item.input_type === 'condition' ? { severity } : { value: 'n/a' };
    mutations.push(m('UPSERT_ANSWER', { inspection_id: inspectionId, answer_id: randomUUID(), item_code: item.code, ...answer, note: item.code === minor ? 'Simulated minor issue' : null, updated_at: now() }));
  }

  const colours: [number, number, number][] = [[31, 157, 58], [17, 17, 17], [200, 200, 200], [60, 120, 200]];
  const photoTargets: Record<string, string>[] = template.shots.filter((s) => s.required).map((s) => ({ shot_code: s.code }));
  if (minor) photoTargets.push({ item_code: minor });
  let n = 0;
  for (const target of photoTargets) {
    const bytes = png(320, 240, colours[n % colours.length]!, n);
    n++;
    const id = randomUUID();
    const slot = await call<{ upload: { url: string; headers: Record<string, string> } }>('POST', '/media/upload-slots', {
      client_media_id: id,
      context_type: 'inspection',
      mime: 'image/png',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    const put = await fetch(slot.upload.url, { method: 'PUT', headers: slot.upload.headers, body: bytes });
    if (!put.ok) throw new Error(`upload failed ${put.status}`);
    await call('POST', `/media/${id}/complete`);
    mutations.push(m('ATTACH_MEDIA', { inspection_id: inspectionId, media_id: id, ...target, captured_at: now() }));
  }
  mutations.push(m('SUBMIT_INSPECTION', { inspection_id: inspectionId, submitted_at: now() }));

  const result = await call<{ results: { status: string; code?: string; message?: string }[] }>('POST', '/inspector/sync/mutations', { mutations });
  const failed = result.results.filter((r) => r.status !== 'applied');
  if (failed.length) {
    console.error('Some mutations were rejected:', failed);
    process.exit(1);
  }
  console.log(`Submitted inspection ${inspectionId} with ${photoTargets.length} photos and ${template.items.length} answers. It is now in the QC queue.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
