'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

export interface GridPhoto {
  media_id: string;
  label: string;
  /** Second line under the label (when it was taken or uploaded). */
  detail?: string;
}

/** Short-lived signed links for private photos, fetched once per id. */
export function useSignedUrls(mediaIds: string[]): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const ids = mediaIds.join(',');
  useEffect(() => {
    for (const id of ids ? ids.split(',') : []) {
      if (urls[id]) continue;
      api<{ data: { url: string } }>(`/media/${id}/url`)
        .then((r) => setUrls((u) => ({ ...u, [id]: r.data.url })))
        .catch(() => undefined);
    }
    // urls is a cache of links already fetched; refetching on its change would loop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  return urls;
}

/**
 * Private photos shown from short-lived signed links, each opened full size on tap. The files are shown exactly as
 * stored; nothing is resized or re-encoded on the server.
 */
export function PhotoGrid({ title, photos, empty, onRemove }: { title: string; photos: GridPhoto[]; empty?: string; onRemove?: (mediaId: string) => void }) {
  const urls = useSignedUrls(photos.map((p) => p.media_id));
  const [open, setOpen] = useState<string | null>(null);

  const current = photos.find((p) => p.media_id === open);
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">
        {title} ({photos.length})
      </h2>
      {photos.length === 0 && empty && <p className="text-sm text-muted">{empty}</p>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {photos.map((p) => (
          <li key={p.media_id} className="space-y-1">
            <button
              type="button"
              onClick={() => setOpen(p.media_id)}
              className="block aspect-[4/3] w-full overflow-hidden rounded-xl border border-line bg-canvas"
              aria-label={`Open photo: ${p.label}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed link */}
              {urls[p.media_id] && <img src={urls[p.media_id]} alt="" className="h-full w-full object-cover" />}
            </button>
            <div className="flex items-start justify-between gap-1">
              <div className="min-w-0">
                <p className="truncate text-xs">{p.label}</p>
                {p.detail && <p className="truncate text-[11px] text-muted">{p.detail}</p>}
              </div>
              {onRemove && (
                <button type="button" onClick={() => onRemove(p.media_id)} className="shrink-0 text-xs font-semibold text-red-600" aria-label={`Remove photo: ${p.label}`}>
                  Remove
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {current && urls[current.media_id] && (
        <div role="dialog" aria-modal="true" aria-label={current.label} className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/80 p-4" onClick={() => setOpen(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- original file, unaltered */}
          <img src={urls[current.media_id]} alt={current.label} className="max-h-[80vh] max-w-full rounded-lg object-contain" />
          <p className="text-sm text-white">
            {current.label}
            {current.detail ? ` · ${current.detail}` : ''} · tap to close
          </p>
        </div>
      )}
    </section>
  );
}
