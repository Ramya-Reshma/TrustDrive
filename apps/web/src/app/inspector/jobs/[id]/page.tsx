'use client';

import type { InspectorPortalInspection, InspectorPortalJobView } from '@trust-drive/contracts';
import { conditionLabel, ownerLabel } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PhotoGrid } from '@trust-drive/web-kit/photo-grid';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, ApiRequestError, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { uploadFile } from '@trust-drive/web-kit/upload';

type Severity = 'ok' | 'minor' | 'major' | 'na';
const SEVERITIES: { value: Severity; tone: string }[] = [
  { value: 'ok', tone: 'border-emerald-500 bg-emerald-50 text-emerald-800' },
  { value: 'minor', tone: 'border-amber-500 bg-amber-50 text-amber-800' },
  { value: 'major', tone: 'border-red-500 bg-red-50 text-red-800' },
  { value: 'na', tone: 'border-slate-400 bg-slate-100 text-slate-700' },
];
const textarea =
  'block min-h-24 w-full rounded-xl border border-line bg-surface px-3 py-2 text-base text-ink outline-none placeholder:text-muted focus:border-brand-500 focus:ring-2 focus:ring-brand-100';
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const MISSING_TEXT: Record<string, string> = {
  CHECKIN_MISSING: 'Check in at the car',
  IDENTITY_MISSING: 'Registration number seen on the car',
  ODOMETER_MISSING: 'Actual odometer reading',
  ANSWER_MISSING: 'Rating for',
  ITEM_PHOTO_MISSING: 'Close-up photo for',
  SHOT_MISSING: 'Photo:',
};

/** One assigned job: identifiers, the admin's instructions, the seller's originals and the inspection report. */
export default function InspectorJobPage() {
  const { id } = useParams<{ id: string }>();
  const [job, setJob] = useState<InspectorPortalJobView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ data: InspectorPortalJobView }>(`/inspector/jobs/${id}`)
      .then((r) => setJob(r.data))
      .catch((e) => setError(errorMessage(e)));
  }, [id]);
  useEffect(load, [load]);

  if (error && !job) return <Alert>{error}</Alert>;
  if (!job) return <Spinner />;
  const v = job.vehicle;

  return (
    <div className="space-y-4">
      <Link href="/inspector" className="text-sm font-semibold text-brand-600">
        ← My inspections
      </Link>
      <div className="space-y-1">
        <div className="flex items-start justify-between gap-2">
          <h1 className="text-xl font-bold">{job.title}</h1>
          <StatusBadge status={job.status} />
        </div>
        <p className="text-sm">
          <span className="font-mono font-semibold">{job.td_number}</span>
          {job.registration && (
            <>
              {' '}
              · registration <span className="font-mono font-semibold">{job.registration}</span>
            </>
          )}
        </p>
        <p className="text-xs text-muted">
          {job.job_number} · {when(job.scheduled_start)} · {job.address}
        </p>
      </div>

      {job.instructions && (
        <Card className="border-brand-100 bg-brand-50">
          <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">Instructions from TrustDrive</p>
          <p className="text-sm">{job.instructions}</p>
        </Card>
      )}

      <Card>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <Fact label="Make and model" value={v.make && v.model ? `${v.make} ${v.model}` : '–'} />
          <Fact label="Year" value={v.mfg_year ?? '–'} />
          <Fact label="Fuel" value={v.fuel ? v.fuel[0]!.toUpperCase() + v.fuel.slice(1) : '–'} />
          <Fact label="Kilometres (seller)" value={v.km_driven !== null ? v.km_driven.toLocaleString('en-IN') : '–'} />
          <Fact label="Ownership" value={v.owner_number ? ownerLabel(v.owner_number) : '–'} />
          <Fact label="City" value={job.city} />
        </dl>
      </Card>

      {job.verified && (
        <PhotoGrid
          title="Seller’s original photos"
          photos={job.seller_photos.map((p) => ({ media_id: p.media_id, label: p.label, detail: `uploaded ${when(p.uploaded_at)}` }))}
          empty="The seller’s photos are available while the inspection is open."
        />
      )}

      {error && <Alert>{error}</Alert>}
      <Report job={job} onChange={setJob} onError={setError} />
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

function Report({ job, onChange, onError }: { job: InspectorPortalJobView; onChange: (j: InspectorPortalJobView) => void; onError: (e: string | null) => void }) {
  const insp = job.inspection;
  const [busy, setBusy] = useState(false);

  async function checkIn() {
    onError(null);
    setBusy(true);
    try {
      const pos = await currentPosition();
      const r = await api<{ data: InspectorPortalJobView }>(`/inspector/jobs/${job.id}/start`, {
        method: 'POST',
        json: { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy_m: Math.round(pos.coords.accuracy) },
      });
      onChange(r.data);
    } catch (e) {
      onError(isGeoError(e) ? geoMessage(e) : errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!job.web_supported) {
    return <Alert kind="info">Do this inspection in the Trust Drive Inspector app.</Alert>;
  }
  if (!insp) {
    if (!['assigned', 'in_progress'].includes(job.status)) return null;
    return (
      <Card className="space-y-3">
        <h2 className="font-semibold">Inspection report</h2>
        <p className="text-sm text-muted">When you reach the car, check in. Your location is recorded once, to confirm the inspection happened there.</p>
        <Button onClick={checkIn} disabled={busy} className="w-full sm:w-auto">
          {busy ? 'Getting your location…' : 'Check in and start'}
        </Button>
      </Card>
    );
  }
  if (insp.channel === 'app') {
    return (
      <Alert kind="info">
        This inspection is being done in the Trust Drive Inspector app ({insp.status.replace(/_/g, ' ')}). Continue there.
      </Alert>
    );
  }
  return <ReportForm job={job} insp={insp} onChange={onChange} onError={onError} />;
}

type Draft = {
  registration_seen: string;
  odometer_km: string;
  answers: Record<string, { severity: Severity | null; note: string }>;
  notes: string;
  public_remarks: string;
};

const draftFrom = (job: InspectorPortalJobView, insp: InspectorPortalInspection): Draft => ({
  registration_seen: insp.registration_seen ?? '',
  odometer_km: insp.odometer_km !== null ? String(insp.odometer_km) : '',
  answers: Object.fromEntries(
    job.template.items.map((i) => {
      const a = insp.answers.find((x) => x.item_code === i.code);
      return [i.code, { severity: (a?.severity ?? null) as Severity | null, note: a?.note ?? '' }];
    }),
  ),
  notes: insp.notes ?? '',
  public_remarks: insp.public_remarks ?? '',
});

function ReportForm({ job, insp, onChange, onError }: { job: InspectorPortalJobView; insp: InspectorPortalInspection; onChange: (j: InspectorPortalJobView) => void; onError: (e: string | null) => void }) {
  const { me } = useSession();
  const [draft, setDraft] = useState<Draft>(() => draftFrom(job, insp));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const editable = insp.editable;
  const redo = new Set(insp.reshoot.map((r) => `${r.target_type}:${r.target_ref}`));
  const reshooting = insp.status === 'reshoot_requested';
  const canEdit = (target: string) => editable && (!reshooting || redo.has(target));

  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setDirty(true);
    setSaved(null);
  };
  const setAnswer = (code: string, patch: Partial<Draft['answers'][string]>) =>
    update({ answers: { ...draft.answers, [code]: { ...draft.answers[code]!, ...patch } } });

  /** Sends only what this inspector may still change (during a QC redo, just the reopened items). */
  function body() {
    const answers = Object.entries(draft.answers)
      .filter(([code, a]) => a.severity && canEdit(`item:${code}`))
      .map(([item_code, a]) => ({ item_code, severity: a.severity!, note: a.note.trim() || null }));
    if (reshooting) return { answers };
    const km = draft.odometer_km.replace(/\D/g, '');
    return {
      ...(draft.registration_seen.trim().length >= 4 ? { registration_seen: draft.registration_seen.trim() } : {}),
      ...(km ? { odometer_km: Number(km) } : {}),
      answers,
      notes: draft.notes.trim() || null,
      public_remarks: draft.public_remarks.trim() || null,
    };
  }

  async function save(): Promise<InspectorPortalJobView | null> {
    onError(null);
    setBusy('save');
    try {
      const r = await api<{ data: InspectorPortalJobView }>(`/inspector/jobs/${job.id}/report`, { method: 'PUT', json: body() });
      onChange(r.data);
      setDirty(false);
      setSaved('Saved');
      return r.data;
    } catch (e) {
      onError(errorMessage(e));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function submit() {
    if (!window.confirm('Submit this report? You can’t change it afterwards unless QC asks you to redo something.')) return;
    const fresh = dirty ? await save() : job;
    if (!fresh) return;
    setBusy('submit');
    try {
      const r = await api<{ data: InspectorPortalJobView }>(`/inspector/jobs/${job.id}/submit`, { method: 'POST' });
      onChange(r.data);
    } catch (e) {
      onError(e instanceof ApiRequestError && e.code === 'INSPECTION_INCOMPLETE' ? 'Some items are still missing; see the list below.' : errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function addPhoto(file: File, target: { shot_code: string } | { item_code: string }) {
    onError(null);
    const key = 'shot_code' in target ? `shot:${target.shot_code}` : `item:${target.item_code}`;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return onError('Use a JPEG, PNG or WebP photo.');
    if (file.size > 10 * 1024 * 1024) return onError('That photo is over 10 MB.');
    setBusy(key);
    try {
      const mediaId = await uploadFile(file, 'inspection');
      const r = await api<{ data: InspectorPortalJobView }>(`/inspector/jobs/${job.id}/photos`, { method: 'POST', json: { media_id: mediaId, ...target } });
      onChange(r.data);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function removePhoto(mediaId: string) {
    onError(null);
    try {
      const r = await api<{ data: InspectorPortalJobView }>(`/inspector/jobs/${job.id}/photos/${mediaId}`, { method: 'DELETE' });
      onChange(r.data);
    } catch (e) {
      onError(errorMessage(e));
    }
  }

  const itemLabel = (code: string) => job.template.items.find((i) => i.code === code)?.label ?? code;
  const shotLabel = (code: string) => job.template.shots.find((s) => s.code === code)?.label ?? code;
  const photosFor = (pred: (p: InspectorPortalInspection['photos'][number]) => boolean, label: (p: InspectorPortalInspection['photos'][number]) => string) =>
    insp.photos.filter(pred).map((p) => ({ media_id: p.media_id, label: label(p), detail: when(p.captured_at) }));

  return (
    <div className="space-y-4">
      <Card className="space-y-1">
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-semibold">Inspection report</h2>
          <StatusBadge status={insp.status} />
        </div>
        <p className="text-xs text-muted">
          Inspector {me?.name ?? 'you'} · started {when(insp.started_at)}
          {insp.checked_in_at ? ` · checked in ${when(insp.checked_in_at)}` : ''}
          {insp.submitted_at ? ` · submitted ${when(insp.submitted_at)}` : ''}
        </p>
      </Card>

      {reshooting && (
        <Alert kind="info">
          QC asked you to redo: {insp.reshoot.map((r) => (r.target_type === 'item' ? itemLabel(r.target_ref) : shotLabel(r.target_ref))).join(', ')}. Everything else is locked.
        </Alert>
      )}
      {!editable && <Alert kind="success">Report submitted. TrustDrive QC reviews it next; the admin gives the final approval.</Alert>}

      <Card className="space-y-3">
        <h3 className="font-semibold">Vehicle identity</h3>
        <Field label="Registration number on the car" hint={job.registration ? `Booked as ${job.registration}` : undefined}>
          <Input
            value={draft.registration_seen}
            onChange={(e) => update({ registration_seen: e.target.value.toUpperCase() })}
            disabled={!canEdit('identity')}
            autoCapitalize="characters"
            placeholder="TN01AB1234"
          />
        </Field>
        <Field label="Actual odometer reading (km)" hint={job.vehicle.km_driven !== null ? `Seller said ${job.vehicle.km_driven.toLocaleString('en-IN')} km` : undefined}>
          <Input inputMode="numeric" value={draft.odometer_km} onChange={(e) => update({ odometer_km: e.target.value.replace(/\D/g, '') })} disabled={!canEdit('identity')} placeholder="41500" />
        </Field>
      </Card>

      <Card className="space-y-4">
        <h3 className="font-semibold">Checklist</h3>
        <ol className="space-y-4">
          {job.template.items.map((item, n) => {
            const a = draft.answers[item.code]!;
            const can = canEdit(`item:${item.code}`);
            const needsPhoto = !!a.severity && item.requires_photo_on.includes(a.severity);
            const itemPhotos = photosFor((p) => p.item_code === item.code, () => `${item.label} close-up`);
            return (
              <li key={item.code} className={`space-y-2 ${reshooting && redo.has(`item:${item.code}`) ? 'rounded-xl bg-amber-50 p-2' : ''}`}>
                <p className="text-sm font-medium">
                  {n + 1}. {item.label}
                </p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label={item.label}>
                  {SEVERITIES.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      role="radio"
                      aria-checked={a.severity === s.value}
                      disabled={!can}
                      onClick={() => setAnswer(item.code, { severity: s.value })}
                      className={`min-h-11 rounded-xl border px-2 text-sm font-medium transition disabled:opacity-60 ${a.severity === s.value ? s.tone : 'border-line bg-surface'}`}
                    >
                      {conditionLabel(job.template.code, s.value)}
                    </button>
                  ))}
                </div>
                <Input value={a.note} onChange={(e) => setAnswer(item.code, { note: e.target.value })} disabled={!can} placeholder="Note (optional)" aria-label={`${item.label} note`} maxLength={500} />
                {(needsPhoto || itemPhotos.length > 0) && (
                  <div className="space-y-2">
                    {needsPhoto && itemPhotos.length === 0 && <p className="text-xs text-red-600">“{conditionLabel(job.template.code, a.severity!)}” needs a close-up photo.</p>}
                    {itemPhotos.length > 0 && <PhotoGrid title="Close-ups" photos={itemPhotos} onRemove={can ? removePhoto : undefined} />}
                    {can && <PhotoButton label="Add close-up photo" busy={busy === `item:${item.code}`} onFile={(f) => addPhoto(f, { item_code: item.code })} />}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </Card>

      <Card className="space-y-4">
        <h3 className="font-semibold">Inspection photos</h3>
        <p className="text-xs text-muted">Your own photos, kept separate from the seller’s originals.</p>
        {job.template.shots.map((shot) => {
          const list = photosFor((p) => p.shot_code === shot.code, () => shot.label);
          const can = canEdit(`shot:${shot.code}`);
          const single = shot.code !== 'extra';
          return (
            <div key={shot.code} className="space-y-2">
              <PhotoGrid title={`${shot.label}${shot.required ? ' (required)' : ''}`} photos={list} onRemove={can ? removePhoto : undefined} />
              {can && (!single || list.length === 0) && (
                <PhotoButton label={single ? `Add ${shot.label.toLowerCase()}` : 'Add photo'} busy={busy === `shot:${shot.code}`} onFile={(f) => addPhoto(f, { shot_code: shot.code })} />
              )}
            </div>
          );
        })}
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Remarks</h3>
        <Field label="Inspector remarks (private)" hint="Seen by TrustDrive staff only.">
          <textarea className={textarea} value={draft.notes} onChange={(e) => update({ notes: e.target.value })} disabled={!canEdit('notes')} maxLength={2000} />
        </Field>
        <Field label="Remarks for buyers" hint="May appear on the listing and its report once the admin approves them. No names, phone numbers or registration.">
          <textarea className={textarea} value={draft.public_remarks} onChange={(e) => update({ public_remarks: e.target.value })} disabled={!canEdit('notes')} maxLength={1000} />
        </Field>
      </Card>

      {editable && (
        <>
          {insp.missing.length > 0 && (
            <Card className="space-y-1">
              <p className="text-sm font-semibold">Still needed before you can submit</p>
              <ul className="list-disc space-y-0.5 pl-5 text-sm">
                {insp.missing.map((m) => (
                  <li key={`${m.code}:${m.ref ?? ''}`}>
                    {MISSING_TEXT[m.code] ?? m.code}
                    {m.ref ? ` ${m.code === 'SHOT_MISSING' ? shotLabel(m.ref) : itemLabel(m.ref)}` : ''}
                  </li>
                ))}
              </ul>
              {dirty && <p className="text-xs text-muted">Save to update this list.</p>}
            </Card>
          )}
          <div className="sticky bottom-20 z-10 flex gap-2 rounded-2xl border border-line bg-white/95 p-2 md:bottom-4">
            <Button variant="secondary" onClick={save} disabled={!!busy || !dirty} className="flex-1">
              {busy === 'save' ? 'Saving…' : saved && !dirty ? saved : 'Save'}
            </Button>
            <Button onClick={submit} disabled={!!busy} className="flex-1">
              {busy === 'submit' ? 'Submitting…' : 'Submit report'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function PhotoButton({ label, busy, onFile }: { label: string; busy: boolean; onFile: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFile(f);
        }}
      />
      <Button variant="secondary" onClick={() => ref.current?.click()} disabled={busy} className="w-full sm:w-auto">
        {busy ? 'Uploading…' : label}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- check-in location
const isGeoError = (e: unknown): e is GeolocationPositionError => typeof e === 'object' && e !== null && 'code' in e && 'PERMISSION_DENIED' in e;

/**
 * The device's location for the check-in. Phones answer quickly with GPS; laptops and phones indoors often can't give
 * a high-accuracy fix, so a refused or slow high-accuracy request falls back to a normal one (Wi-Fi based).
 */
async function currentPosition(): Promise<GeolocationPosition> {
  if (!navigator.geolocation) throw new Error('This browser cannot share a location. Use Chrome, Edge or Safari, or the Trust Drive Inspector app.');
  const ask = (highAccuracy: boolean, timeout: number) =>
    new Promise<GeolocationPosition>((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: highAccuracy, timeout, maximumAge: 60_000 }),
    );
  try {
    return await ask(true, 10_000);
  } catch (e) {
    if (isGeoError(e) && e.code === e.PERMISSION_DENIED) throw e;
    return ask(false, 20_000);
  }
}

function geoMessage(e: GeolocationPositionError): string {
  if (e.code === e.PERMISSION_DENIED) {
    return 'Location is blocked for this site. Allow it (the icon at the left of the address bar, then Location: Allow), reload and check in again.';
  }
  if (e.code === e.POSITION_UNAVAILABLE) {
    return 'This device could not find its location. Turn on location services (Windows: Settings → Privacy & security → Location; phones: Location in settings), then try again.';
  }
  return 'Finding your location took too long. Check that location services are on, move near a window, and try again.';
}
