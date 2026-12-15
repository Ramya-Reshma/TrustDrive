'use client';

/**
 * Final approval of a TrustDrive verified listing (phase 5): the inspection report as the admin reviews it, the
 * seller's photos beside the inspector's, the approve-and-publish form and the live listing.
 */
import type { AdminSubmissionView, SubmissionReportView } from '@trust-drive/contracts';
import { formatINR, isOutsiderVisibleShot, needsPlateMask } from '@trust-drive/domain';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Alert, Button, Card, Field, Input } from '@trust-drive/web-kit/ui';
import { useSignedUrls } from '@trust-drive/web-kit/photo-grid';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const textareaClass = 'block w-full rounded-xl border border-line bg-surface p-3 text-base outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

const TONE: Record<string, string> = {
  ok: 'bg-emerald-50 text-emerald-800',
  minor: 'bg-amber-50 text-amber-800',
  major: 'bg-red-50 text-red-800',
  na: 'bg-canvas text-muted',
};

/** The inspector's 10-item report, with QC's changes and the checks the admin cares about. */
export function InspectionReport({ s, r }: { s: AdminSubmissionView; r: SubmissionReportView }) {
  const kmGap = r.odometer_km !== null ? r.odometer_km - s.km_driven : null;
  return (
    <Card className="space-y-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">Inspection report</h2>
          <p className="text-xs text-muted">
            {r.job_number} · {r.inspector_name ?? 'Inspector'} · {r.channel === 'web' ? 'web portal' : 'phone app'}
            {r.submitted_at ? ` · submitted ${when(r.submitted_at)}` : ' · not submitted yet'}
          </p>
        </div>
        {r.report ? (
          <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700">QC approved · {r.report.overall_score.toFixed(1)}/10</span>
        ) : (
          <span className="rounded-full bg-canvas px-2.5 py-1 text-xs font-semibold text-muted">Waiting for QC</span>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted">Registration seen</dt>
          <dd className="font-mono font-semibold">
            {r.registration_seen ?? '—'}{' '}
            {r.registration_matches === true && <span className="font-sans text-xs text-emerald-700">✓ matches</span>}
            {r.registration_matches === false && <span className="font-sans text-xs font-semibold text-red-700">✗ differs</span>}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Odometer</dt>
          <dd className="font-semibold">
            {r.odometer_km !== null ? `${r.odometer_km.toLocaleString('en-IN')} km` : '—'}
            {kmGap !== null && kmGap !== 0 && (
              <span className={`block text-xs font-normal ${kmGap < 0 ? 'text-red-700' : 'text-muted'}`}>
                {kmGap > 0 ? '+' : ''}
                {kmGap.toLocaleString('en-IN')} km vs seller
              </span>
            )}
          </dd>
        </div>
        {r.report && r.report.red_flags.length > 0 && (
          <div>
            <dt className="text-xs text-muted">Red flags</dt>
            <dd className="font-semibold text-red-700">{r.report.red_flags.map((f) => f.replace(/_/g, ' ')).join(', ')}</dd>
          </div>
        )}
      </dl>
      {r.flags.length > 0 && <Alert kind="info">Checks raised: {r.flags.map((f) => f.replace(/_/g, ' ')).join(', ')}</Alert>}

      <ul className="divide-y divide-line rounded-xl border border-line">
        {r.items.map((it) => (
          <li key={it.code} className="flex items-start justify-between gap-3 p-2.5">
            <div className="min-w-0">
              <p className="font-medium">{it.label}</p>
              {it.note && <p className="text-xs text-muted">“{it.note}”</p>}
              {it.qc_changed_from && <p className="text-xs text-amber-800">QC changed this from {it.qc_changed_from}</p>}
            </div>
            <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${it.severity ? TONE[it.severity] : 'bg-canvas text-muted'}`}>{it.condition ?? 'Not answered'}</span>
          </li>
        ))}
      </ul>

      {r.notes && (
        <div>
          <p className="text-xs text-muted">Inspector’s private notes</p>
          <p className="rounded-lg bg-canvas p-2">{r.notes}</p>
        </div>
      )}
      <div>
        <p className="text-xs text-muted">Remarks proposed for buyers</p>
        <p className="rounded-lg bg-canvas p-2">{r.public_remarks ?? 'None'}</p>
      </div>
    </Card>
  );
}

type Shot = { media_id: string; label: string; key: string | null };

/**
 * The seller's photos beside the inspector's: pick one on each side to compare them full width. Starts with the
 * odometer on both sides when there is one.
 */
export function PhotoCompare({ s, r }: { s: AdminSubmissionView; r: SubmissionReportView }) {
  const seller: Shot[] = s.photos.map((p) => ({ media_id: p.media_id, label: p.label, key: p.slot }));
  const inspector: Shot[] = r.photos.map((p) => ({ media_id: p.media_id, label: p.label, key: p.shot_code }));
  const urls = useSignedUrls([...seller, ...inspector].map((p) => p.media_id));
  const [left, setLeft] = useState(() => seller.find((p) => p.key === 'odometer')?.media_id ?? seller[0]?.media_id ?? null);
  const [right, setRight] = useState(() => inspector.find((p) => p.key === 'odometer')?.media_id ?? inspector[0]?.media_id ?? null);
  const l = seller.find((p) => p.media_id === left);
  const rr = inspector.find((p) => p.media_id === right);

  const pane = (p: Shot | undefined, who: string) => (
    <figure className="min-w-0 space-y-1">
      <div className="aspect-[4/3] overflow-hidden rounded-xl border border-line bg-canvas">
        {p && urls[p.media_id] ? (
          // eslint-disable-next-line @next/next/no-img-element -- original file via a short-lived link
          <a href={urls[p.media_id]} target="_blank" rel="noreferrer">
            <img src={urls[p.media_id]} alt={`${who}: ${p.label}`} className="h-full w-full object-contain" />
          </a>
        ) : (
          <p className="flex h-full items-center justify-center p-2 text-center text-xs text-muted">{p ? 'Loading…' : `No ${who.toLowerCase()} photo`}</p>
        )}
      </div>
      <figcaption className="truncate text-xs">
        <span className="font-semibold">{who}:</span> {p?.label ?? '—'}
      </figcaption>
    </figure>
  );

  const strip = (list: Shot[], selected: string | null, pick: (id: string) => void, who: string) => (
    <div className="space-y-1">
      <p className="text-xs font-semibold text-muted">
        {who} ({list.length})
      </p>
      <ul className="flex gap-2 overflow-x-auto pb-1">
        {list.map((p) => (
          <li key={p.media_id} className="w-20 shrink-0">
            <button
              type="button"
              onClick={() => pick(p.media_id)}
              aria-pressed={selected === p.media_id}
              aria-label={`Compare ${who.toLowerCase()} photo: ${p.label}`}
              className={`block aspect-[4/3] w-full overflow-hidden rounded-lg border-2 bg-canvas ${selected === p.media_id ? 'border-brand-500' : 'border-transparent'}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed link */}
              {urls[p.media_id] && <img src={urls[p.media_id]} alt="" className="h-full w-full object-cover" />}
            </button>
            <p className="truncate text-[11px]">{p.label}</p>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <Card className="space-y-3">
      <div>
        <h2 className="font-semibold">Compare photos</h2>
        <p className="text-xs text-muted">Seller’s originals on the left, the inspector’s on the right. Tap a photo below to compare; tap the large photo to open the original.</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {pane(l, 'Seller')}
        {pane(rr, 'Inspector')}
      </div>
      {strip(seller, left, setLeft, 'Seller')}
      {strip(inspector, right, setRight, 'Inspector')}
    </Card>
  );
}

/** Approve and publish: the photos buyers see, the remarks, highlights and the plate check. */
export function FinalDecision({ s, onApprove }: { s: AdminSubmissionView; onApprove: (b: Record<string, unknown>) => Promise<boolean> }) {
  const r = s.report;
  // Front, rear and corner views show the plate: buyers get their masked copy once it is approved under Plate masking
  // (the API refuses them before that, and never publishes the original). Documents, plates and keys are never offered.
  const offered = (shot: string | null | undefined) => isOutsiderVisibleShot(shot) || needsPlateMask(shot);
  const sellerAllowed = useMemo(() => s.photos.filter((p) => isOutsiderVisibleShot(p.slot)), [s.photos]);
  const pool = useMemo(
    () => [
      ...s.photos.filter((p) => offered(p.slot)).map((p) => ({ media_id: p.media_id, label: p.label, who: 'Seller', masked: needsPlateMask(p.slot) })),
      ...(r?.photos ?? []).filter((p) => offered(p.shot_code)).map((p) => ({ media_id: p.media_id, label: p.label, who: 'Inspector', masked: needsPlateMask(p.shot_code) })),
    ],
    [s.photos, r?.photos],
  );
  const heldBack = pool.filter((p) => p.masked).length;
  const urls = useSignedUrls(pool.map((p) => p.media_id));
  const [chosen, setChosen] = useState<string[]>(() => sellerAllowed.map((p) => p.media_id));
  const [remarks, setRemarks] = useState(r?.public_remarks ?? '');
  const [highlights, setHighlights] = useState('');
  const [plates, setPlates] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = highlights
    .split(',')
    .map((h) => h.trim())
    .filter((h) => h.length >= 2);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const blockers = [
    !s.final_price_paise && 'Set the final agreed amount first.',
    !r?.report && 'The inspection report has not passed QC.',
    chosen.length < 4 && 'Choose at least 4 photos.',
    chosen.length > 40 && 'Choose at most 40 photos.',
    list.length > 6 && 'Use at most 6 highlights.',
  ].filter(Boolean) as string[];

  const send = async () => {
    setBusy(true);
    await onApprove({ photo_media_ids: chosen, public_remarks: remarks.trim() || null, highlights: list, plates_checked: true });
    setBusy(false);
    setConfirming(false);
  };

  return (
    <Card className="space-y-3">
      <div>
        <h2 className="font-semibold">Final approval</h2>
        <p className="text-xs text-muted">
          Approving publishes the car for buyers at once as “Listed by TrustDrive” at {s.final_price_paise ? formatINR(s.final_price_paise) : 'the agreed amount'}. Buyers never see the
          registration number, the TrustDrive id or the seller.
        </p>
      </div>

      <div className="space-y-1">
        <p className="text-sm font-semibold">
          Photos for buyers ({chosen.length} chosen)
        </p>
        <p className="text-xs text-muted">The order you tap is the order buyers see; the first is the cover. Leave out any photo where the number plate is readable.</p>
        {heldBack > 0 && (
          <p className="text-xs text-muted">
            Photos marked “masked” show the plate: buyers get the masked copy, and only after it is approved under <a href="/ops/plate-masks" className="underline">Plate masking</a>.
          </p>
        )}
        <ul className="grid grid-cols-3 gap-2">
          {pool.map((p) => {
            const idx = chosen.indexOf(p.media_id);
            return (
              <li key={p.media_id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => toggle(p.media_id)}
                  aria-pressed={idx >= 0}
                  aria-label={`${idx >= 0 ? 'Leave out' : 'Use'} ${p.who.toLowerCase()} photo: ${p.label}`}
                  className={`relative block aspect-[4/3] w-full overflow-hidden rounded-lg border-2 bg-canvas ${idx >= 0 ? 'border-brand-500' : 'border-line opacity-50'}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed link */}
                  {urls[p.media_id] && <img src={urls[p.media_id]} alt="" className="h-full w-full object-cover" />}
                  {idx >= 0 && <span className="absolute left-1 top-1 rounded-full bg-brand-500 px-1.5 text-xs font-bold text-white">{idx + 1}</span>}
                </button>
                <p className="truncate text-[11px]">
                  <span className="text-muted">{p.who === 'Inspector' ? 'Insp. · ' : ''}</span>
                  {p.label}
                  {p.masked && <span className="text-muted"> · masked</span>}
                </p>
              </li>
            );
          })}
        </ul>
        <div className="flex gap-3 text-xs font-semibold text-brand-600">
          <button type="button" onClick={() => setChosen(sellerAllowed.map((p) => p.media_id))}>
            All seller photos
          </button>
          <button type="button" onClick={() => setChosen([])}>
            Clear
          </button>
        </div>
      </div>

      <Field label="Remarks for buyers" hint="Plain text, up to 1000 characters. Starts from the inspector’s proposal.">
        <textarea className={textareaClass} rows={4} maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
      </Field>
      <Field label="Highlights" hint="Optional, comma separated, up to 6 (for example: Single owner, Service records)">
        <Input value={highlights} onChange={(e) => setHighlights(e.target.value)} placeholder="Single owner, New tyres" />
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 h-4 w-4" checked={plates} onChange={(e) => setPlates(e.target.checked)} />
        <span>I checked every chosen photo: no number plate or personal document is readable.</span>
      </label>
      {blockers.length > 0 && <Alert kind="info">{blockers.join(' ')}</Alert>}

      {confirming ? (
        <div className="space-y-2 rounded-xl bg-brand-50 p-3">
          <p className="text-sm">
            Publish the {s.mfg_year} {s.make} {s.model} for buyers now, with {chosen.length} photos?
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Button disabled={busy} onClick={send}>
              {busy ? 'Publishing…' : 'Yes, publish'}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button className="w-full" disabled={busy || !plates || blockers.length > 0} onClick={() => setConfirming(true)}>
          Approve and publish
        </Button>
      )}
    </Card>
  );
}

/** The live listing made from this submission, and what was approved for it. */
export function LiveListing({
  s,
  onUnpublish,
  onPublish,
  onRegeneratePdf,
}: {
  s: AdminSubmissionView;
  onUnpublish?: (reason: string) => Promise<boolean>;
  onPublish?: () => Promise<boolean>;
  onRegeneratePdf?: () => Promise<boolean>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<boolean>) => {
    setBusy(true);
    if (await f()) setReason('');
    setBusy(false);
  };
  const a = s.approval;
  return (
    <Card className="space-y-2 text-sm">
      <h2 className="font-semibold">Listing</h2>
      {s.listing ? (
        <>
          <p>
            <Link href={`/ops/listings/${s.listing.id}`} className="font-semibold text-brand-600">
              {s.listing.listing_number}
            </Link>{' '}
            · {s.listing.status} · {formatINR(s.listing.price_paise)}
          </p>
          {s.listing.published_at && <p className="text-xs text-muted">Live since {when(s.listing.published_at)}</p>}
          {(s.listing.status === 'published' || s.listing.status === 'reserved') && (
            <Link href={`${process.env.NEXT_PUBLIC_TRUSTDRIVE_URL}/cars/${s.listing.slug}`} className="block font-semibold text-brand-600">
              View as a buyer →
            </Link>
          )}
        </>
      ) : (
        <p className="text-muted">Not listed.</p>
      )}
      {a && (
        <div className="space-y-1 border-t border-line pt-2 text-xs">
          <p className="text-muted">
            Approved by {a.approved_by ?? 'an admin'} · {when(a.approved_at)} · {a.photo_media_ids.length} photos
          </p>
          {a.highlights.length > 0 && <p>Highlights: {a.highlights.join(', ')}</p>}
          {a.public_remarks && <p>Buyer remarks: “{a.public_remarks}”</p>}
        </div>
      )}
      {s.status === 'published' && (
        <div className="space-y-1 border-t border-line pt-2 text-xs">
          {s.report_pdf ? (
            <p>
              Buyers’ PDF:{' '}
              <a href={s.report_pdf.url} className="font-semibold text-brand-600">
                {s.report_pdf.reference} v{s.report_pdf.version}
              </a>{' '}
              <span className="text-muted">
                · {s.report_pdf.reason === 'price_changed' ? 'new price' : s.report_pdf.reason} · {when(s.report_pdf.generated_at)} · {Math.round(s.report_pdf.bytes / 1024)} KB
              </span>
            </p>
          ) : (
            <p className="text-muted">Buyers’ PDF: being made (it appears within a minute of publishing).</p>
          )}
          {onRegeneratePdf && (
            <button type="button" disabled={busy} onClick={() => run(onRegeneratePdf)} className="font-semibold text-brand-600 disabled:opacity-50">
              Make the PDF again
            </button>
          )}
        </div>
      )}
      {onPublish && (
        <Button className="w-full" disabled={busy} onClick={() => run(onPublish)}>
          Publish again
        </Button>
      )}
      {onUnpublish && (
        <div className="space-y-2 border-t border-line pt-2">
          <p className="text-xs text-muted">Take the car off sale. It stays approved and can be published again.</p>
          <textarea className={textareaClass} rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Why unpublish" placeholder="Why" />
          <Button variant="danger" className="w-full" disabled={busy || reason.trim().length < 5} onClick={() => run(() => onUnpublish(reason.trim()))}>
            Unpublish
          </Button>
        </div>
      )}
    </Card>
  );
}
