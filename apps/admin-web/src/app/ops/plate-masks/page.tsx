'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

type Row = { id: string; version: number; status: string; outcome: string | null; review_reasons: string[]; attempts: number; last_error_code: string | null; source: string; shot: string | null; updated_at: string };
type Plate = { polygon: { x: number; y: number }[]; confidence: number; needs_review?: boolean };
type Detail = {
  id: string;
  version: number;
  row_version: number;
  status: string;
  source: string;
  outcome: string | null;
  review_reasons: string[];
  attempts: number;
  last_error_code: string | null;
  model_version: string | null;
  detection: { plates?: Plate[]; ignored?: { confidence: number }[]; image?: { width: number; height: number } | null } | null;
  shot: string | null;
  original_url: string;
  masked_url: string | null;
  decision: { at: string; note: string | null } | null;
  versions: { id: string; version: number; status: string; source: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null }[];
  actions: string[];
};

const FILTERS = [
  ['', 'To review'],
  ['manual_review', 'Manual review'],
  ['processed', 'Masked'],
  ['failed', 'Failed'],
  ['public_approved', 'Approved'],
] as const;

const STATUS_LABEL: Record<string, string> = {
  pending: 'Waiting',
  processing: 'Processing',
  processed: 'Masked, needs approval',
  manual_review: 'Manual review',
  failed: 'Failed',
  public_approved: 'Approved for buyers',
  superseded: 'Replaced',
};

const REASON_LABEL: Record<string, string> = {
  no_plate_found: 'No plate found',
  low_confidence_plate: 'A plate was found with low confidence: check the cover',
  detection_failed: 'Detection failed',
  masking_failed: 'The cover could not be drawn',
};

const label = (s: string | null) => (s ?? 'photo').replace(/_/g, ' ');

/**
 * Plate masking review. Staff see the RAW photo (plate visible) beside the masked copy. Buyers and dealers only ever
 * get a masked copy approved here.
 */
export default function PlateMasksPage() {
  const [filter, setFilter] = useState<string>('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setRows(null);
    api<{ data: Row[]; counts: Record<string, number> }>(`/ops/plate-masks${filter ? `?status=${filter}` : ''}`)
      .then((r) => {
        setRows(r.data);
        setCounts(r.counts);
      })
      .catch((e) => {
        setError(errorMessage(e));
        setRows([]);
      });
  }, [filter]);
  useEffect(load, [load]);

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Plate masking</h1>
      <p className="text-sm text-muted">
        Front, rear and corner photos are masked automatically. Nothing reaches buyers or dealers until someone here approves the masked copy. Sellers and staff always see the original.
      </p>
      <div className="flex flex-wrap gap-2">
        {FILTERS.map(([v, l]) => (
          <button key={v} onClick={() => setFilter(v)} className={`rounded-full border px-3 py-1 text-sm ${filter === v ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line bg-surface'}`}>
            {l}
            {v && counts[v] ? ` (${counts[v]})` : ''}
          </button>
        ))}
      </div>
      {error && <Alert>{error}</Alert>}
      {openId && (
        <Review
          id={openId}
          onClose={() => setOpenId(null)}
          onChanged={(next) => {
            setOpenId(next);
            load();
          }}
        />
      )}
      {!rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">Nothing here.</Card>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted">
                <th className="px-3 py-2 font-medium">Photo</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Why</th>
                <th className="px-3 py-2 text-right font-medium">Version</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="px-3 py-2 capitalize">{label(r.shot)}</td>
                  <td className="px-3 py-2">{STATUS_LABEL[r.status] ?? r.status}</td>
                  <td className="px-3 py-2 text-xs text-muted">{r.review_reasons.map((x) => REASON_LABEL[x] ?? label(x)).join(', ') || (r.last_error_code ?? '')}</td>
                  <td className="px-3 py-2 text-right tabular-nums">v{r.version}</td>
                  <td className="px-3 py-2 text-right">
                    <Button variant="secondary" className="min-h-9" onClick={() => setOpenId(r.id)}>
                      Review
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

function Review({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (id: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setD(null);
    api<{ data: Detail }>(`/ops/plate-masks/${id}`)
      .then((r) => setD(r.data))
      .catch((e) => setError(errorMessage(e)));
  }, [id]);

  async function act(action: 'approve' | 'reject' | 'retry') {
    if (!d) return;
    if (action === 'reject' && note.trim().length < 3) {
      setError('Say what is wrong with the cover');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = action === 'retry' ? { row_version: d.row_version } : { row_version: d.row_version, note: note.trim() || null };
      const r = await api<{ data: Detail }>(`/ops/plate-masks/${id}/${action}`, { method: 'POST', json: body });
      setNote('');
      setD(r.data);
      onChanged(r.data.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold capitalize">{d ? `${label(d.shot)} · v${d.version}` : 'Loading'}</h2>
          {d && (
            <p className="text-xs text-muted">
              {STATUS_LABEL[d.status] ?? d.status} · {d.source === 'manual' ? 'covers drawn by staff' : 'masked automatically'}
              {d.attempts > 1 ? ` · ${d.attempts} attempts` : ''}
            </p>
          )}
        </div>
        <Button variant="ghost" className="min-h-9" onClick={onClose}>
          Close
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      {!d ? (
        <Spinner />
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            <figure className="space-y-1">
              <figcaption className="text-xs font-semibold text-muted">Original (staff only, plate visible)</figcaption>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={d.original_url} alt="Original photo" className="w-full rounded-lg border border-line" />
            </figure>
            <figure className="space-y-1">
              <figcaption className="text-xs font-semibold text-muted">What buyers and dealers will see</figcaption>
              {d.masked_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={d.masked_url} alt="Masked photo" className="w-full rounded-lg border border-line" />
              ) : (
                <div className="flex aspect-[4/3] items-center justify-center rounded-lg border border-dashed border-line text-sm text-muted">No masked copy</div>
              )}
            </figure>
          </div>
          {d.review_reasons.length > 0 && (
            <Alert kind="info">{d.review_reasons.map((x) => REASON_LABEL[x] ?? label(x)).join('. ')}.</Alert>
          )}
          <div className="text-xs text-muted">
            {(d.detection?.plates ?? []).map((p, i) => (
              <span key={i} className="mr-3">
                Plate {i + 1}: {Math.round(p.confidence * 100)}%{p.needs_review ? ' (check)' : ''}
              </span>
            ))}
            {(d.detection?.ignored ?? []).length > 0 && <span>Ignored weak detections: {d.detection!.ignored!.map((p) => `${Math.round(p.confidence * 100)}%`).join(', ')}</span>}
            {d.last_error_code && <span> · Error {d.last_error_code}</span>}
          </div>
          {d.actions.length > 0 && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-[16rem] flex-1 text-xs text-muted">
                Note
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Required to reject" className="mt-1 block w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink" />
              </label>
              {d.actions.includes('approve') && (
                <Button disabled={busy} onClick={() => act('approve')}>
                  Approve for buyers
                </Button>
              )}
              {d.actions.includes('reject') && (
                <Button variant="danger" disabled={busy} onClick={() => act('reject')}>
                  Reject
                </Button>
              )}
              {d.actions.includes('retry') && (
                <Button variant="secondary" disabled={busy} onClick={() => act('retry')}>
                  Mask again
                </Button>
              )}
            </div>
          )}
          {d.versions.length > 1 && (
            <ul className="text-xs text-muted">
              {d.versions.map((v) => (
                <li key={v.id}>
                  v{v.version}: {STATUS_LABEL[v.status] ?? v.status}
                  {v.decided_by_name ? ` by ${v.decided_by_name}` : ''}
                  {v.decided_at ? ` on ${new Date(v.decided_at).toLocaleString('en-IN')}` : ''}
                  {v.decision_note ? ` (${v.decision_note})` : ''}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
