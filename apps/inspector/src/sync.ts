/**
 * Sync engine: pushes the mutation queue in order, uploads photos (slot → PUT → complete →
 * ATTACH_MEDIA), and pulls jobs/templates. Safe to run repeatedly: every step is idempotent on
 * the server (client ids), and the local queue survives app restarts.
 */
import * as ImageManipulator from 'expo-image-manipulator';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import { api, API_URL, ApiError } from './api';
import {
  enqueue,
  hasLaterPendingMutations,
  hasUnattachedMedia,
  markMutation,
  mediaToProcess,
  pendingMutations,
  saveJobs,
  saveTemplates,
  updateMedia,
  uuid,
  addMedia,
  type JobView,
  type TemplateView,
} from './store';
import { syncCars } from './cars';

const MAX_BACKOFF_MS = 10 * 60_000;
/** A photo upload that has not finished in this long is cancelled and retried on a later sync. */
const UPLOAD_TIMEOUT_MS = 120_000;

/**
 * In development the API stores files itself and signs upload links for `localhost`, which on a phone means the
 * phone. Such a link is sent to the API this app already talks to instead, so nothing on the server has to know
 * the computer's Wi-Fi address. Real storage links (S3/R2) are used unchanged.
 */
export function uploadTarget(url: string, apiUrl = API_URL): string {
  const u = new URL(url);
  if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return url;
  const api = new URL(apiUrl);
  u.protocol = api.protocol;
  u.host = api.host;
  return u.toString();
}

/** PUTs a file to a signed upload URL, cancelling it if it hangs (see API_TIMEOUT_MS in api.ts). */
async function uploadFile(url: string, fileUri: string, headers: Record<string, string>): Promise<number> {
  const task = FileSystem.createUploadTask(uploadTarget(url), fileUri, { httpMethod: 'PUT', uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT, headers });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void task.cancelAsync().catch(() => undefined);
      reject(new Error('Upload timed out'));
    }, UPLOAD_TIMEOUT_MS);
  });
  try {
    const res = await Promise.race([task.uploadAsync(), timeout]);
    if (!res) throw new Error('Upload cancelled');
    return res.status;
  } finally {
    clearTimeout(timer);
  }
}
const backoff = (attempts: number) => Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** attempts) * (0.75 + Math.random() * 0.5);

export interface SyncReport {
  ok: boolean;
  error?: string;
  at: string;
}

let running: Promise<SyncReport> | null = null;

/** Runs one full sync pass (deduplicated if already running). */
export function syncNow(): Promise<SyncReport> {
  if (!running) running = runOnce().finally(() => (running = null));
  return running;
}

async function runOnce(): Promise<SyncReport> {
  try {
    await pushMutations();
    const attached = await processMedia();
    if (attached) await pushMutations();
    const approved = await pull();
    if (approved) await syncCars(uploadPhoto);
    return { ok: true, at: new Date().toISOString() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), at: new Date().toISOString() };
  }
}

/** Fetches jobs and checklists. False while this phone waits for approval. */
export async function pull(): Promise<boolean> {
  const res = await api<{ data: { device: { status: string }; jobs: JobView[]; templates: TemplateView[] } }>('/inspector/sync');
  saveTemplates(res.data.templates);
  saveJobs(res.data.jobs);
  return res.data.device.status === 'approved';
}

/**
 * Sends pending mutations in order, except that a SUBMIT is held back until it is the inspection's last
 * queued change and every photo is attached (photos taken offline are attached after Submit was pressed).
 */
async function pushMutations(): Promise<void> {
  for (;;) {
    const queue = pendingMutations(50);
    if (!queue.length) return;
    const batch = queue.filter(
      (m) => m.type !== 'SUBMIT_INSPECTION' || (!hasUnattachedMedia(m.inspection_id) && !hasLaterPendingMutations(m.inspection_id, m.seq)),
    );
    if (!batch.length) return;
    const res = await api<{ data: { results: MutationResult[] } }>('/inspector/sync/mutations', {
      method: 'POST',
      json: { mutations: batch.map((m) => JSON.parse(m.body)) },
    });
    let stop = false;
    for (const r of res.data.results) {
      if (r.status === 'applied' || r.status === 'duplicate') markMutation(r.client_mutation_id, 'sent');
      else if (r.code === 'RETRY_LATER' || r.code === 'NOT_PROCESSED') {
        markMutation(r.client_mutation_id, 'pending', r.code, r.message);
        stop = true;
      } else markMutation(r.client_mutation_id, 'rejected', r.code, describeRejection(r));
    }
    if (stop) return;
    // Loop: a SUBMIT held back above may now be the last change and go in the next batch.
  }
}

interface MutationResult {
  client_mutation_id: string;
  status: string;
  code?: string;
  message?: string;
  details?: unknown;
}

const ISSUE_TEXT: Record<string, string> = {
  CHECKIN_MISSING: 'check-in',
  IDENTITY_MISSING: 'registration seen on the car',
  ODOMETER_MISSING: 'odometer reading',
  TEST_DRIVE_MISSING: 'test drive (or a reason for skipping it)',
};

/** Turns the server's reasons (e.g. INSPECTION_INCOMPLETE details) into one line for the inspector. */
function describeRejection(r: MutationResult): string | undefined {
  if (!Array.isArray(r.details) || !r.details.length) return r.message;
  const items = (r.details as { code?: string; ref?: string }[]).map((d) => {
    const ref = d.ref?.replace(/_/g, ' ');
    switch (d.code) {
      case 'SHOT_MISSING':
        return `photo: ${ref}`;
      case 'ITEM_PHOTO_MISSING':
      case 'DAMAGE_PHOTO_MISSING':
        return `close-up photo: ${ref}`;
      case 'ANSWER_MISSING':
        return `checklist: ${ref}`;
      case 'TYRE_MISSING':
        return `tyre reading: ${ref}`;
      default:
        return (d.code && ISSUE_TEXT[d.code]) ?? [d.code?.toLowerCase().replace(/_/g, ' '), ref].filter(Boolean).join(': ');
    }
  });
  return `${r.message ?? 'Not accepted'}. Missing: ${items.join(', ')}`;
}

/** Uploads one photo: slot, file, confirmation. Safe to repeat; a photo the server already has is not sent again. */
async function uploadPhoto(m: { id: string; mime: string; bytes: number; sha256: string; file_uri: string }, onSlot?: () => void): Promise<void> {
  const slot = await api<{ data: { status: string; upload: { url: string; headers: Record<string, string> } | null } }>('/media/upload-slots', {
    method: 'POST',
    json: { client_media_id: m.id, context_type: 'inspection', mime: m.mime, bytes: m.bytes, sha256: m.sha256 },
  });
  onSlot?.();
  if (slot.data.upload) {
    const status = await uploadFile(slot.data.upload.url, m.file_uri, slot.data.upload.headers);
    if (status < 200 || status >= 300) throw new Error(`Upload failed (${status})`);
  }
  await api(`/media/${m.id}/complete`, { method: 'POST' });
}

/** Upload pipeline. Returns true when new ATTACH_MEDIA mutations were queued. */
async function processMedia(): Promise<boolean> {
  let attached = false;
  for (const m of mediaToProcess()) {
    try {
      if (m.state === 'local' || m.state === 'slotted') {
        await uploadPhoto(m, () => {
          updateMedia(m.id, { state: 'slotted' });
          if (m.attach_queued) return;
          // The server now knows the photo; it can be attached even before the bytes arrive.
          enqueue(m.inspection_id, 'ATTACH_MEDIA', { inspection_id: m.inspection_id, media_id: m.id, ...JSON.parse(m.target), captured_at: m.captured_at, ...(m.lat !== null ? { lat: m.lat, lng: m.lng } : {}) });
          updateMedia(m.id, { attach_queued: 1 });
          attached = true;
        });
        updateMedia(m.id, { state: 'uploaded', last_error: null });
      } else if (!m.attach_queued) {
        enqueue(m.inspection_id, 'ATTACH_MEDIA', { inspection_id: m.inspection_id, media_id: m.id, ...JSON.parse(m.target), captured_at: m.captured_at });
        updateMedia(m.id, { attach_queued: 1 });
        attached = true;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) throw err; // offline: stop the pass
      updateMedia(m.id, { last_error: (err as Error).message, next_attempt_at: Date.now() + backoff(m.attempts), bumpAttempts: true });
    }
  }
  return attached;
}

// ---------------------------------------------------------------- capture helpers
function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Makes a photo smaller before it is kept and uploaded: at most 1600 pixels wide, JPEG quality 0.7.
 * A phone photo of 4 to 8 MB becomes about 300 to 600 KB, which matters on a weak network.
 * If shrinking fails for any reason, the original photo is used so no photo is ever lost.
 */
export async function shrinkPhoto(uri: string): Promise<string> {
  try {
    const out = await ImageManipulator.manipulateAsync(uri, [{ resize: { width: 1600 } }], {
      compress: 0.7,
      format: ImageManipulator.SaveFormat.JPEG,
    });
    return out.uri;
  } catch {
    return uri;
  }
}

/** Moves a freshly taken photo into the app's document directory (never purged by the OS) and hashes it. */
export async function keepPhoto(ownerId: string, tempUri: string): Promise<{ id: string; fileUri: string; bytes: number; sha256: string }> {
  const id = uuid();
  const dir = `${FileSystem.documentDirectory}inspections/${ownerId}/`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const fileUri = `${dir}${id}.jpg`;
  await FileSystem.copyAsync({ from: await shrinkPhoto(tempUri), to: fileUri });
  const bytes = base64ToBytes(await FileSystem.readAsStringAsync(fileUri, { encoding: FileSystem.EncodingType.Base64 }));
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
  return { id, fileUri, bytes: bytes.length, sha256: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('') };
}

/** Keeps an inspection photo and queues it for upload. Returns the media id. */
export async function storePhoto(
  inspectionId: string,
  tempUri: string,
  target: { shot_code: string } | { item_code: string } | { damage_id: string },
  location: { lat: number; lng: number } | null,
): Promise<string> {
  const { id, fileUri, bytes, sha256 } = await keepPhoto(inspectionId, tempUri);
  addMedia({
    id,
    inspection_id: inspectionId,
    file_uri: fileUri,
    mime: 'image/jpeg',
    bytes,
    sha256,
    target: JSON.stringify(target),
    captured_at: new Date().toISOString(),
    lat: location?.lat ?? null,
    lng: location?.lng ?? null,
  });
  return id;
}
