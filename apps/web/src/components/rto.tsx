'use client';

import type { RtoTransferView } from '@trust-drive/contracts';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { uploadFile } from '@/lib/upload';
import { Alert, Button, Card, Field, Input } from './ui';

const STATUS: Record<RtoTransferView['status'], { label: string; cls: string; icon: string }> = {
  documents_pending: { label: 'Papers pending', cls: 'bg-amber-50 text-amber-800', icon: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z' },
  submitted: { label: 'With the RTO', cls: 'bg-brand-50 text-brand-700', icon: 'M4 12h12m0 0-4-4m4 4-4 4M20 5v14' },
  approved: { label: 'New RC issued', cls: 'bg-emerald-50 text-emerald-700', icon: 'M5 12.5 10 17l9-10' },
  rejected: { label: 'Sent back', cls: 'bg-red-50 text-red-700', icon: 'M6 6l12 12M18 6 6 18' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-100 text-slate-600', icon: 'M6 6l12 12M18 6 6 18' },
};

/** Transfer status with an icon and a word; overdue is called out in words too. */
export function RtoStatus({ t }: { t: Pick<RtoTransferView, 'status' | 'overdue'> }) {
  const s = STATUS[t.status];
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${s.cls}`}>
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={s.icon} />
        </svg>
        {s.label}
      </span>
      {t.overdue && <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">Overdue</span>}
    </span>
  );
}

export const rtoDay = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** RC transfers for the signed-in person or their dealership; the new owner who files it sends the new RC. */
export function MyRtoTransfers({ uploadContext }: { uploadContext: 'vehicle_document' | 'dealer_document' }) {
  const [rows, setRows] = useState<RtoTransferView[] | null>(null);
  useEffect(() => {
    api<{ data: RtoTransferView[] }>('/me/rto-transfers')
      .then((r) => setRows(r.data))
      .catch(() => setRows([]));
  }, []);
  if (!rows || rows.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">RC transfers</h2>
      {rows.map((t) => (
        <MyTransfer key={t.id} t={t} uploadContext={uploadContext} onChange={(n) => setRows(rows.map((x) => (x.id === n.id ? n : x)))} />
      ))}
    </section>
  );
}

function MyTransfer({ t, uploadContext, onChange }: { t: RtoTransferView; uploadContext: 'vehicle_document' | 'dealer_document'; onChange: (t: RtoTransferView) => void }) {
  const [open, setOpen] = useState(false);
  const [rc, setRc] = useState(t.vehicle.registration ?? '');
  const [issued, setIssued] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mineToFile = t.direction === 'incoming' && t.responsible !== 'trust_drive' && (t.status === 'documents_pending' || t.status === 'rejected');
  const explain =
    t.status === 'approved'
      ? t.direction === 'outgoing'
        ? 'The car is no longer in your name.'
        : 'The RC is in your name.'
      : t.direction === 'outgoing'
        ? `Until the new RC is issued, challans for this car can still reach you. ${t.responsible === 'trust_drive' ? 'We are filing the transfer.' : `${t.to_name} must file it by ${rtoDay(t.due_at)}.`}`
        : t.responsible === 'trust_drive'
          ? 'Trust Drive is filing the transfer for you.'
          : `Transfer the RC to your name at the RTO by ${rtoDay(t.due_at)}, then send us a copy.`;
  return (
    <Card className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold">
            <span className="font-mono">{t.vehicle.registration}</span> <span className="font-normal text-muted">· {t.vehicle.title}</span>
          </p>
          <p className="text-xs text-muted">
            {t.from_name} → {t.to_name} · {t.transfer_number}
          </p>
        </div>
        <RtoStatus t={t} />
      </div>
      <p className="text-sm">{explain}</p>
      {t.status === 'rejected' && t.rejection_reason && <Alert>{t.rejection_reason}</Alert>}
      {mineToFile && !open && (
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Send the new RC
        </Button>
      )}
      {open && (
        <div className="space-y-2 rounded-xl border border-line p-3">
          {error && <Alert>{error}</Alert>}
          <Field label="Registration number on the new RC">
            <Input value={rc} onChange={(e) => setRc(e.target.value.toUpperCase())} />
          </Field>
          <Field label="Issued on">
            <Input type="date" value={issued} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setIssued(e.target.value)} />
          </Field>
          <Field label="Photo or PDF of the new RC">
            <Input type="file" accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
          <Button
            disabled={busy || !file || !issued || rc.length < 4}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const media = await uploadFile(file!, uploadContext);
                onChange((await api<{ data: RtoTransferView }>(`/me/rto-transfers/${t.id}/proof`, { method: 'POST', json: { new_rc_number: rc, rc_issued_on: issued, media_id: media } })).data);
                setOpen(false);
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Send
          </Button>
        </div>
      )}
    </Card>
  );
}
