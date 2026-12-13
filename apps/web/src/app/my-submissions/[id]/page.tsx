'use client';

import type { SellerSubmissionView } from '@trust-drive/contracts';
import { formatINR, ownerLabel } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ListingForm } from '@/components/listing-form';
import { Alert, Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/** The seller follows their verified-listing submission and fixes what the admin asked for. */
export default function MySubmissionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me, loading } = useSession();
  const [s, setS] = useState<SellerSubmissionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(() => {
    api<{ data: SellerSubmissionView }>(`/me/listing-submissions/${id}`)
      .then((r) => setS(r.data))
      .catch((e) => setError(errorMessage(e)));
  }, [id]);
  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=/my-submissions/${id}`);
    if (me) load();
  }, [loading, me, router, id, load]);

  if (error) return <Alert>{error}</Alert>;
  if (loading || !s) return <Spinner />;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/account" className="text-sm font-semibold text-brand-600">
        ← My account
      </Link>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-xl font-bold">
            {s.mfg_year} {s.make} {s.model}
          </h1>
          <p className="text-sm text-muted">
            <span className="font-mono">{s.td_number}</span> · <span className="font-mono">{s.registration}</span>
          </p>
        </div>
        <StatusBadge status={s.status} />
      </div>

      {saved && <Alert kind="success">Thanks! Your changes were sent for review.</Alert>}
      {s.live && (
        <Card className="space-y-1 text-sm">
          <p className="font-semibold">Your car is listed by TrustDrive.</p>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <Link href={s.live.car_url} className="font-semibold text-brand-600">
              See it as buyers do →
            </Link>
            {s.live.report_pdf_url && (
              <a href={s.live.report_pdf_url} download className="font-semibold text-brand-600">
                Download the report (PDF)
              </a>
            )}
          </div>
        </Card>
      )}
      {s.status === 'correction_required' && s.correction_note && (
        <Alert>
          <span className="font-semibold">TrustDrive asked for changes:</span> {s.correction_note}
        </Alert>
      )}
      {s.status === 'rejected' && s.rejection_reason && (
        <Alert>
          <span className="font-semibold">Not accepted:</span> {s.rejection_reason}
        </Alert>
      )}

      {s.can_edit ? (
        <ListingForm
          key={s.version}
          initial={s}
          submitLabel="Send my changes"
          onSubmit={async (values) => {
            const { registration: _r, ...fields } = values;
            const res = await api<{ data: SellerSubmissionView }>(`/me/listing-submissions/${s.id}`, { method: 'PUT', json: { ...fields, version: s.version } });
            setS(res.data);
            setSaved(true);
            window.scrollTo({ top: 0 });
          }}
        />
      ) : (
        <>
          <Card className="grid grid-cols-2 gap-3 text-sm">
            <Fact label="Expected amount" value={formatINR(s.expected_price_paise)} />
            <Fact label="Agreed amount" value={s.final_price_paise ? formatINR(s.final_price_paise) : 'Not agreed yet'} />
            <Fact label="Kilometres" value={s.km_driven.toLocaleString('en-IN')} />
            <Fact label="Ownership" value={ownerLabel(s.owner_number)} />
            <Fact label="Fuel" value={s.fuel.toUpperCase() === 'CNG' ? 'CNG' : s.fuel[0]!.toUpperCase() + s.fuel.slice(1)} />
            <Fact label="City" value={s.city} />
          </Card>
          <Photos photos={s.photos} />
        </>
      )}

      <section className="space-y-2">
        <h2 className="font-semibold">Progress</h2>
        <Card>
          <ol className="space-y-3">
            {[...s.history].reverse().map((h, i) => (
              <li key={`${h.at}-${i}`} className="text-sm">
                <p className="font-medium">{h.to_label}</p>
                <p className="text-xs text-muted">{when(h.at)}</p>
                {h.note && <p className="mt-1 rounded-lg bg-canvas p-2 text-xs">“{h.note}”</p>}
              </li>
            ))}
          </ol>
        </Card>
      </section>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted">{label}</p>
      <p className="font-semibold">{value}</p>
    </div>
  );
}

function Photos({ photos }: { photos: SellerSubmissionView['photos'] }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    for (const p of photos) {
      api<{ data: { url: string } }>(`/media/${p.media_id}/url`)
        .then((r) => setUrls((u) => ({ ...u, [p.media_id]: r.data.url })))
        .catch(() => undefined);
    }
  }, [photos]);
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Your photos ({photos.length})</h2>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {photos.map((p) => (
          <li key={p.media_id} className="space-y-1">
            <div className="aspect-[4/3] overflow-hidden rounded-xl border border-line bg-canvas">
              {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed link */}
              {urls[p.media_id] && <img src={urls[p.media_id]} alt={p.label} className="h-full w-full object-cover" />}
            </div>
            <p className="truncate text-xs">{p.label}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
