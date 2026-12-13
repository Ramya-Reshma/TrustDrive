'use client';

import type { AuctionOpsView, AuctionRunView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const AREAS = [
  ['/ops/auctions/negotiations', 'Negotiation desk'],
  ['/ops/auctions/post-win', 'Post-win board'],
  ['/ops/auctions/integrity', 'Integrity flags'],
] as const;

export default function AuctionsPage() {
  const [view, setView] = useState<'auctions' | 'runs'>('auctions');
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Dealer auctions</h1>
        <Link href="/ops/auctions/new" className="inline-flex min-h-11 items-center rounded-xl bg-brand-500 px-4 text-sm font-semibold text-white">
          New auction
        </Link>
      </div>
      <div className="flex flex-wrap gap-2">
        {AREAS.map(([href, label]) => (
          <Link key={href} href={href} className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-sm font-semibold">
            {label}
          </Link>
        ))}
      </div>
      <div role="tablist" className="flex gap-1">
        {(['auctions', 'runs'] as const).map((k) => (
          <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)} className={`min-h-11 rounded-full px-4 text-sm font-semibold ${view === k ? 'bg-brand-500 text-white' : 'border border-line bg-surface'}`}>
            {k === 'auctions' ? 'Auctions' : 'Runs'}
          </button>
        ))}
      </div>
      {view === 'auctions' ? <AuctionList /> : <Runs />}
    </div>
  );
}

function AuctionList() {
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<AuctionOpsView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRows(null);
    api<{ data: AuctionOpsView[] }>(`/ops/auctions${status ? `?status=${status}` : ''}`)
      .then((r) => setRows(r.data))
      .catch((err) => {
        setError(errorMessage(err));
        setRows([]);
      });
  }, [status]);
  return (
    <div className="space-y-2">
      <div className="w-48">
        <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option>
          {['draft', 'scheduled', 'live', 'closed', 'negotiation', 'awaiting_seller', 'awarded', 'completed', 'no_sale', 'cancelled'].map((s) => (
            <option key={s} value={s}>
              {s.replace('_', ' ')}
            </option>
          ))}
        </Select>
      </div>
      {error && <Alert>{error}</Alert>}
      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">No auctions.</Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((a) => {
            const top = a.bids.find((b) => b.status === 'active' || b.status === 'won');
            return (
              <li key={a.id}>
                <Link href={`/ops/auctions/${a.id}`}>
                  <Card className="space-y-1 hover:border-brand-500">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">{a.title}</span>
                      <StatusBadge status={a.status} />
                    </div>
                    <p className="text-xs text-muted">
                      {a.auction_number} · {a.registration} · {a.format} · {a.source === 'seller_case' ? 'seller car' : 'our stock'}
                      {a.attempt_number > 1 ? ` · attempt ${a.attempt_number}` : ''} · ends {when(a.end_at)}
                    </p>
                    <p className="text-sm">
                      {a.bids.length} bid{a.bids.length === 1 ? '' : 's'} · {a.invited} invited{top ? ` · top ${formatINR(top.amount_paise)}` : ''}
                    </p>
                  </Card>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Runs() {
  const [runs, setRuns] = useState<AuctionRunView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', city: '', starts: '', stagger: '120' });
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setRuns((await api<{ data: AuctionRunView[] }>('/ops/auction-runs')).data);
    } catch (err) {
      setError(errorMessage(err));
      setRuns([]);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function create() {
    setBusy(true);
    setError(null);
    try {
      await api('/ops/auction-runs', { method: 'POST', json: { name: form.name.trim(), ...(form.city ? { city_slug: form.city.trim().toLowerCase() } : {}), starts_at: new Date(form.starts).toISOString(), stagger_seconds: Number(form.stagger) } });
      setForm({ name: '', city: '', starts: '', stagger: '120' });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      <Card className="space-y-2">
        <h2 className="font-semibold">New run</h2>
        <p className="text-xs text-muted">A run groups many cars. They start together and end a couple of minutes apart so dealers can follow them one by one.</p>
        <Field label="Name">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Chennai 11 AM run" />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="City slug (empty = pan-India)">
            <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} placeholder="bengaluru" />
          </Field>
          <Field label="Seconds between ends">
            <Input inputMode="numeric" value={form.stagger} onChange={(e) => setForm({ ...form, stagger: e.target.value.replace(/\D/g, '') })} />
          </Field>
        </div>
        <Field label="Starts at">
          <Input type="datetime-local" value={form.starts} onChange={(e) => setForm({ ...form, starts: e.target.value })} />
        </Field>
        <Button disabled={busy || form.name.trim().length < 3 || !form.starts} onClick={create}>
          Create run
        </Button>
        {error && <Alert>{error}</Alert>}
      </Card>
      {runs === null ? (
        <Spinner />
      ) : (
        <ul className="space-y-2">
          {runs.map((r) => (
            <li key={r.id}>
              <Card className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">{r.name}</p>
                    <p className="text-xs text-muted">
                      {r.run_number} · {r.city ?? 'pan-India'} · {when(r.starts_at)} · {r.stagger_seconds}s apart
                    </p>
                  </div>
                  <StatusBadge status={r.status} />
                </div>
                <ul className="text-sm">
                  {r.auctions.map((a) => (
                    <li key={a.id} className="flex justify-between py-0.5">
                      <Link href={`/ops/auctions/${a.id}`} className="text-brand-600">
                        {a.title}
                      </Link>
                      <span className="text-muted">
                        ends {new Date(a.end_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} · {a.status}
                      </span>
                    </li>
                  ))}
                </ul>
                {['draft', 'scheduled'].includes(r.status) && (
                  <div className="flex gap-2">
                    {r.status === 'draft' && (
                      <Link href={`/ops/auctions/new?run=${r.id}`} className="inline-flex min-h-11 items-center rounded-xl border border-line px-4 text-sm font-semibold">
                        Add a car
                      </Link>
                    )}
                    {r.status === 'draft' && r.auctions.length > 0 && (
                      <Button
                        onClick={async () => {
                          try {
                            await api(`/ops/auction-runs/${r.id}/schedule`, { method: 'POST', json: { version: r.version } });
                            await load();
                          } catch (err) {
                            setError(errorMessage(err));
                          }
                        }}
                      >
                        Schedule all
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      onClick={async () => {
                        const why = prompt('Why cancel the whole run?');
                        if (!why || why.trim().length < 3) return;
                        try {
                          await api(`/ops/auction-runs/${r.id}/cancel`, { method: 'POST', json: { version: r.version, reason: why.trim() } });
                          await load();
                        } catch (err) {
                          setError(errorMessage(err));
                        }
                      }}
                    >
                      Cancel run
                    </Button>
                  </div>
                )}
              </Card>
            </li>
          ))}
          {runs.length === 0 && <Card className="text-sm text-muted">No runs yet.</Card>}
        </ul>
      )}
    </div>
  );
}
