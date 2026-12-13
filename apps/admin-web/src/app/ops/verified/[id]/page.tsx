'use client';

import type { AdminSubmissionView, InspectorOption } from '@trust-drive/contracts';
import { formatINR, ownerLabel } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Card, Field, Input, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { FinalDecision, InspectionReport, LiveListing, PhotoCompare } from './final';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const textareaClass = 'block w-full rounded-xl border border-line bg-surface p-3 text-base outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

/** Admin review of one verified-listing submission. */
export default function VerifiedReviewPage() {
  const { id } = useParams<{ id: string }>();
  const [s, setS] = useState<AdminSubmissionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ data: AdminSubmissionView }>(`/ops/verified/${id}`)
      .then((r) => setS(r.data))
      .catch((e) => setError(errorMessage(e)));
  }, [id]);
  useEffect(load, [load]);

  /** Runs an action; the API returns the updated submission. */
  const act = async (path: string, method: 'POST' | 'PUT', json: Record<string, unknown>, done: string) => {
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: AdminSubmissionView }>(`/ops/verified/${id}/${path}`, { method, json: { version: s!.version, ...json } });
      setS(r.data);
      setNotice(done);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      load();
      return false;
    }
  };

  if (!s) return error ? <Alert>{error}</Alert> : <Spinner />;
  const can = (a: string) => s.actions.includes(a);

  return (
    <div className="space-y-4">
      <Link href="/ops/verified" className="text-sm font-semibold text-brand-600">
        ← Verified listings
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-xl font-bold">
            {s.mfg_year} {s.make} {s.model}
          </h1>
          <p className="text-sm">
            <span className="font-mono font-semibold">{s.td_number}</span>
            <span className="text-muted"> · registration </span>
            <span className="font-mono font-semibold">{s.registration}</span>
          </p>
          <p className="text-xs text-muted">
            Submitted {when(s.submitted_at)} · lead{' '}
            <Link href={`/ops/cases/${s.case_id}`} className="font-semibold text-brand-600">
              {s.case_number}
            </Link>{' '}
            ·{' '}
            <Link href={`/ops/vehicles/${s.vehicle_id}`} className="font-semibold text-brand-600">
              vehicle history
            </Link>
          </p>
        </div>
        <StatusBadge status={s.status} />
      </div>

      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {s.status === 'correction_required' && s.correction_note && <Alert kind="info">Waiting for the seller: “{s.correction_note}”</Alert>}
      {s.status === 'rejected' && s.rejection_reason && <Alert>Rejected: {s.rejection_reason}</Alert>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <Card className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <Fact label="Seller" value={s.seller_name} />
            <Fact
              label="Contact"
              value={
                <a href={`tel:${s.seller_phone}`} className="font-semibold text-brand-700">
                  {s.seller_phone}
                </a>
              }
            />
            <Fact label="City" value={s.city} />
            <Fact label="Kilometres" value={s.km_driven.toLocaleString('en-IN')} />
            <Fact label="Ownership" value={ownerLabel(s.owner_number)} />
            <Fact label="Fuel" value={s.fuel === 'cng' ? 'CNG' : s.fuel[0]!.toUpperCase() + s.fuel.slice(1)} />
            <Fact label="Expected amount" value={formatINR(s.expected_price_paise)} />
            <Fact label="Final agreed amount" value={s.final_price_paise ? formatINR(s.final_price_paise) : 'Not set'} />
          </Card>

          {s.inspection && (
            <Card className="space-y-1 text-sm">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">Inspection {s.inspection.job_number}</h2>
                <StatusBadge status={s.inspection.status} />
              </div>
              <p>
                {when(s.inspection.scheduled_start)} · {s.inspection.address}
              </p>
              <p className="text-muted">Inspector: {s.inspection.inspector_name ?? 'not assigned'}</p>
              {s.inspection.instructions && <p className="rounded-lg bg-canvas p-2">“{s.inspection.instructions}”</p>}
            </Card>
          )}

          {s.report && <InspectionReport s={s} r={s.report} />}
          {s.report && s.report.photos.length > 0 && <PhotoCompare s={s} r={s.report} />}
          <Photos photos={s.photos} />
        </div>

        <div className="min-w-0 space-y-4">
          {can('start_review') && (
            <Card className="space-y-2">
              <h2 className="font-semibold">Review</h2>
              <p className="text-sm text-muted">Check the details and the 20 photos, call the seller, then agree the price and book the inspection.</p>
              <Button className="w-full" onClick={() => act('start-review', 'POST', {}, 'Review started.')}>
                Start review
              </Button>
            </Card>
          )}
          {can('approve') && <FinalDecision s={s} onApprove={(b) => act('approve', 'POST', b, 'Approved and published. The seller has been told.')} />}
          {(s.listing || s.approval) && (
            <LiveListing
              s={s}
              onUnpublish={can('unpublish') ? (reason) => act('unpublish', 'POST', { reason }, 'Taken off sale.') : undefined}
              onPublish={can('publish') ? () => act('publish', 'POST', {}, 'Published again.') : undefined}
              onRegeneratePdf={s.status === 'published' ? () => act('report-pdf', 'POST', {}, 'PDF made again.') : undefined}
            />
          )}
          {can('set_final_price') && <FinalPrice s={s} onSave={(paise, remark) => act('final-price', 'PUT', { final_price_paise: paise, remark }, 'Final amount saved.')} />}
          {can('assign_inspector') && <AssignInspector onAssign={(b) => act('assign-inspector', 'POST', b, 'Inspector assigned and notified.')} />}
          {can('request_reinspection') && (
            <AssignInspector
              title="Request another inspection"
              button="Book and notify"
              withReason
              onAssign={(b) => act('request-reinspection', 'POST', b, 'Another inspection booked; the inspector has been told.')}
            />
          )}
          {can('request_correction') && (
            <NoteAction
              title="Ask the seller for corrections"
              hint="The seller sees this note and can edit their submission and photos."
              button="Send to the seller"
              onSend={(note) => act('request-correction', 'POST', { note }, 'Correction request sent to the seller.')}
            />
          )}
          {can('reject') && (
            <NoteAction
              danger
              title="Reject"
              hint="Final. The seller sees the reason; the lead is closed and any booked inspection cancelled."
              button="Reject this car"
              confirmText="Reject this submission? This cannot be undone."
              onSend={(reason) => act('reject', 'POST', { reason }, 'Submission rejected.')}
            />
          )}
          <PriceHistory s={s} />
          <History s={s} />
        </div>
      </div>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted">{label}</p>
      <p className="truncate font-semibold">{value}</p>
    </div>
  );
}

function FinalPrice({ s, onSave }: { s: AdminSubmissionView; onSave: (paise: number, remark: string) => Promise<boolean> }) {
  const [rupees, setRupees] = useState(s.final_price_paise ? String(s.final_price_paise / 100) : '');
  const [remark, setRemark] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = Number(rupees) > 0 && remark.trim().length >= 3 && Math.round(Number(rupees) * 100) !== s.final_price_paise;
  return (
    <Card className="space-y-3">
      <h2 className="font-semibold">Final agreed amount</h2>
      <p className="text-xs text-muted">Seller expects {formatINR(s.expected_price_paise)}. Enter what you agreed with them; every change is kept.</p>
      <Field label="Amount (₹)">
        <Input inputMode="numeric" value={rupees} onChange={(e) => setRupees(e.target.value.replace(/\D/g, ''))} placeholder="600000" />
      </Field>
      <Field label="Remark" hint="Why, or what was agreed (kept on record, not shown to buyers)">
        <Input value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="Agreed on call after discussing the bumper" />
      </Field>
      <Button
        className="w-full"
        disabled={busy || !valid}
        onClick={async () => {
          setBusy(true);
          if (await onSave(Math.round(Number(rupees) * 100), remark.trim())) setRemark('');
          setBusy(false);
        }}
      >
        Save amount
      </Button>
    </Card>
  );
}

function AssignInspector({
  onAssign,
  title = 'Assign inspector',
  button = 'Assign and notify',
  withReason = false,
}: {
  onAssign: (b: { inspector_id: string; scheduled_start: string; address: string; instructions?: string; reason?: string }) => Promise<boolean>;
  title?: string;
  button?: string;
  withReason?: boolean;
}) {
  const [reason, setReason] = useState('');
  const [inspectors, setInspectors] = useState<InspectorOption[] | null>(null);
  const [inspector, setInspector] = useState('');
  const [start, setStart] = useState('');
  const [address, setAddress] = useState('');
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ data: InspectorOption[] }>('/ops/verified/inspectors')
      .then((r) => setInspectors(r.data))
      .catch(() => setInspectors([]));
  }, []);
  const valid = inspector && start && new Date(start).getTime() > Date.now() && address.trim().length >= 5 && (!withReason || reason.trim().length >= 5);
  return (
    <Card className="space-y-3">
      <h2 className="font-semibold">{title}</h2>
      {withReason && (
        <Field label="Why another inspection" hint="Kept in the status history.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Odometer photo unclear" />
        </Field>
      )}
      <Field label="Inspector">
        <Select value={inspector} onChange={(e) => setInspector(e.target.value)}>
          <option value="">{inspectors === null ? 'Loading…' : inspectors.length ? 'Choose an inspector' : 'No active inspectors'}</option>
          {inspectors?.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name ?? i.phone_masked} · {i.open_jobs} open job{i.open_jobs === 1 ? '' : 's'}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Inspection date and time">
        <Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
      </Field>
      <Field label="Address">
        <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Where the car is" />
      </Field>
      <Field label="Instructions for the inspector" hint="Optional. Only the assigned inspector sees these.">
        <textarea className={textareaClass} rows={3} maxLength={2000} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
      </Field>
      <Button
        className="w-full"
        disabled={busy || !valid}
        onClick={async () => {
          setBusy(true);
          await onAssign({
            inspector_id: inspector,
            scheduled_start: new Date(start).toISOString(),
            address: address.trim(),
            ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
            ...(withReason ? { reason: reason.trim() } : {}),
          });
          setBusy(false);
        }}
      >
        {button}
      </Button>
    </Card>
  );
}

function NoteAction({
  title,
  hint,
  button,
  danger = false,
  confirmText,
  onSend,
}: {
  title: string;
  hint: string;
  button: string;
  danger?: boolean;
  confirmText?: string;
  onSend: (note: string) => Promise<boolean>;
}) {
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    if (await onSend(note.trim())) setNote('');
    setBusy(false);
    setConfirming(false);
  };
  return (
    <Card className="space-y-2">
      <h2 className="font-semibold">{title}</h2>
      <p className="text-xs text-muted">{hint}</p>
      <textarea className={textareaClass} rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} aria-label={title} />
      {confirming ? (
        <div className="space-y-2 rounded-xl bg-red-50 p-3">
          <p className="text-sm text-red-800">{confirmText}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="danger" disabled={busy} onClick={send}>
              Yes, reject
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button className="w-full" variant={danger ? 'danger' : 'secondary'} disabled={busy || note.trim().length < 5} onClick={() => (confirmText ? setConfirming(true) : void send())}>
          {button}
        </Button>
      )}
    </Card>
  );
}

function PriceHistory({ s }: { s: AdminSubmissionView }) {
  return (
    <Card className="space-y-2">
      <h2 className="font-semibold">Price history</h2>
      <ol className="space-y-2 text-sm">
        {[...s.price_history].reverse().map((p, i) => (
          <li key={`${p.at}-${i}`} className="border-b border-line pb-2 last:border-0 last:pb-0">
            <p>
              <span className="font-semibold">{p.field === 'final' ? 'Final' : 'Expected'}:</span> {p.previous_paise ? `${formatINR(p.previous_paise)} → ` : ''}
              <span className="font-semibold">{formatINR(p.new_paise)}</span>
            </p>
            <p className="text-xs text-muted">
              {p.by} · {when(p.at)}
            </p>
            {p.remark && <p className="text-xs">“{p.remark}”</p>}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function History({ s }: { s: AdminSubmissionView }) {
  return (
    <Card className="space-y-2">
      <h2 className="font-semibold">Status history</h2>
      <ol className="space-y-2 text-sm">
        {[...s.history].reverse().map((h, i) => (
          <li key={`${h.at}-${i}`}>
            <p className="font-medium">{h.to_label}</p>
            <p className="text-xs text-muted">
              {h.by ?? 'System'} · {when(h.at)}
            </p>
            {h.remark && <p className="text-xs">“{h.remark}”</p>}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Photos({ photos }: { photos: AdminSubmissionView['photos'] }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    for (const p of photos) {
      api<{ data: { url: string } }>(`/media/${p.media_id}/url`)
        .then((r) => setUrls((u) => ({ ...u, [p.media_id]: r.data.url })))
        .catch(() => undefined);
    }
  }, [photos]);
  const current = photos.find((p) => p.media_id === open);
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Seller’s original photos ({photos.length})</h2>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {photos.map((p) => (
          <li key={p.media_id} className="space-y-1">
            <button type="button" onClick={() => setOpen(p.media_id)} className="block aspect-[4/3] w-full overflow-hidden rounded-xl border border-line bg-canvas" aria-label={`Open photo: ${p.label}`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed link */}
              {urls[p.media_id] && <img src={urls[p.media_id]} alt="" className="h-full w-full object-cover" />}
            </button>
            <p className="truncate text-xs">{p.label}</p>
          </li>
        ))}
      </ul>
      {current && urls[current.media_id] && (
        <div role="dialog" aria-modal="true" aria-label={current.label} className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/80 p-4" onClick={() => setOpen(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- original file, unaltered */}
          <img src={urls[current.media_id]} alt={current.label} className="max-h-[80vh] max-w-full rounded-lg object-contain" />
          <p className="text-sm text-white">
            {current.label} · uploaded {when(current.uploaded_at)} · tap to close
          </p>
        </div>
      )}
    </section>
  );
}
