import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import { api, ApiError, reachable } from '../shared/api';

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
    const res = await FileSystem.uploadAsync(reachable(slot.data.upload.url), uri, {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: slot.data.upload.headers,
    });
    if (res.status < 200 || res.status >= 300) throw new ApiError(res.status, 'UPLOAD_INCOMPLETE', 'The photo did not upload. Try again.');
  }
  await api(`/media/${id}/complete`, { method: 'POST' });
  return id;
}
