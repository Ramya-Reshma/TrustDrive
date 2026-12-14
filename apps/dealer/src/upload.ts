import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import { api, API_URL } from './api';

/**
 * In development the API signs upload links for `localhost`, which on a phone is the phone itself:
 * send those to the API this app talks to instead. Real storage links (S3/R2) are used unchanged.
 */
export function uploadTarget(url: string, apiUrl = API_URL): string {
  const u = new URL(url);
  if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return url;
  const target = new URL(apiUrl);
  u.protocol = target.protocol;
  u.host = target.host;
  return u.toString();
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Uploads a photo the dealer took or picked as a private dealer document:
 * upload slot → PUT → complete. Returns the media id to send with the onboarding step.
 */
export async function uploadDealerPhoto(uri: string, mime = 'image/jpeg'): Promise<string> {
  const b64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const bytes = base64ToBytes(b64);
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
  const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  const id = Crypto.randomUUID();
  const slot = await api<{ data: { upload: { url: string; headers: Record<string, string> } | null } }>('/media/upload-slots', {
    method: 'POST',
    json: { client_media_id: id, context_type: 'dealer_document', mime, bytes: bytes.length, sha256 },
  });
  if (slot.data.upload) {
    const res = await FileSystem.uploadAsync(uploadTarget(slot.data.upload.url), uri, {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: slot.data.upload.headers,
    });
    if (res.status < 200 || res.status >= 300) throw new Error(`Upload failed (${res.status}). Try again.`);
  }
  await api(`/media/${id}/complete`, { method: 'POST' });
  return id;
}
