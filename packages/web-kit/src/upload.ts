import type { UploadSlotResult } from '@trust-drive/contracts';
import { api, ApiRequestError } from './api';

/**
 * Direct-to-storage upload: hash in the browser → upload slot → PUT bytes → complete.
 * Returns the media id to attach to a business record.
 */
export async function uploadFile(file: File, context: 'vehicle_document' | 'expense_invoice' | 'case_submission' | 'dealer_document' | 'seller_photo' | 'inspection'): Promise<string> {
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  const id = crypto.randomUUID();
  const mime = file.type || 'application/octet-stream';
  const slot = await api<{ data: UploadSlotResult }>('/media/upload-slots', {
    method: 'POST',
    json: { client_media_id: id, context_type: context, mime, bytes: bytes.byteLength, sha256 },
  });
  if (slot.data.upload) {
    const res = await fetch(slot.data.upload.url, { method: 'PUT', headers: slot.data.upload.headers, body: bytes });
    if (!res.ok) throw new ApiRequestError(res.status, 'UPLOAD_MISMATCH', 'Upload failed, please try again');
  }
  await api(`/media/${id}/complete`, { method: 'POST' });
  return id;
}
