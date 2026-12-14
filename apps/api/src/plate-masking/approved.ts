import { isOutsiderVisibleShot, PLATE_VISIBLE_SHOTS } from '@trust-drive/domain';
import type { DbOrTrx } from '../db/database';

/** The approved masked copy of an original photo. */
export interface ApprovedMask {
  mask_id: string;
  masked_media_id: string;
  bucket: 'private' | 'public';
  object_key: string;
  mime: string;
}

/** Approved masked copies for these originals (original media id → copy). Only status public_approved counts. */
export async function approvedMasks(db: DbOrTrx, originalIds: string[]): Promise<Map<string, ApprovedMask>> {
  if (originalIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('media.photo_masks as pm')
    .innerJoin('media.media_objects as mm', 'mm.id', 'pm.masked_media_id')
    .select(['pm.id as mask_id', 'pm.original_media_id', 'mm.id as masked_media_id', 'mm.bucket', 'mm.object_key', 'mm.mime'])
    .where('pm.original_media_id', 'in', originalIds)
    .where('pm.status', '=', 'public_approved')
    .execute();
  return new Map(rows.map((r) => [r.original_media_id, { mask_id: r.mask_id, masked_media_id: r.masked_media_id, bucket: r.bucket as 'private' | 'public', object_key: r.object_key, mime: r.mime }]));
}

/**
 * What an outsider (buyer or dealer) may be shown for one photo:
 * - an ordinary shot: the original;
 * - a plate-showing shot (front, rear, corners): ONLY its approved masked copy, else nothing;
 * - documents, plate close-ups, keys: nothing.
 */
export function outsiderFile<T extends { media_id: string; bucket: string; object_key: string; mime: string }>(
  photo: T,
  shot: string | null | undefined,
  approved: Map<string, ApprovedMask>,
): { bucket: 'private' | 'public'; object_key: string; mime: string; file_id: string; mask_id: string | null } | null {
  if (isOutsiderVisibleShot(shot)) return { bucket: photo.bucket as 'private' | 'public', object_key: photo.object_key, mime: photo.mime, file_id: photo.media_id, mask_id: null };
  if (shot && PLATE_VISIBLE_SHOTS.includes(shot)) {
    const m = approved.get(photo.media_id);
    if (m) return { bucket: m.bucket, object_key: m.object_key, mime: m.mime, file_id: m.masked_media_id, mask_id: m.mask_id };
  }
  return null;
}
