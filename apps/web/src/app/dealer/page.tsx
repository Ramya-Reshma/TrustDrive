'use client';

import type { DealerAuctionView, DealerView, InvoiceView, PostWinView, TradeListingView, WalletView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { InvoiceList } from '@trust-drive/web-kit/invoices';
import { MyRtoTransfers } from '@trust-drive/web-kit/rto';
import { Alert, Button, Card, Field, Input, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useFeatures } from '@trust-drive/web-kit/features';
import { useSession } from '@trust-drive/web-kit/session';
import { timeLeft } from '@trust-drive/web-kit/time';
import { uploadFile } from '@trust-drive/web-kit/upload';

const DOCS = [
  { type: 'gstin_certificate', label: 'GSTIN certificate', required: true },
  { type: 'pan_card', label: 'Company PAN card', required: true },
  { type: 'cancelled_cheque', label: 'Cancelled cheque (bank account)', required: true },
  { type: 'trade_licence', label: 'Trade licence', required: false },
] as const;

/** Dealer portal home: apply → wait for KYC → bid on auctions. */
export default function DealerHome() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [dealer, setDealer] = useState<DealerView | null | undefined>(undefined);
  const [auctions, setAuctions] = useState<DealerAuctionView[] | null>(null);
  const [trade, setTrade] = useState<TradeListingView[]>([]);
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [upcoming, setUpcoming] = useState(0);
  const [purchases, setPurchases] = useState<PostWinView[]>([]);
  const features = useFeatures();
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    const d = (await api<{ data: DealerView | null }>('/me/dealer')).data;
    setDealer(d);
    if (d?.status === 'active') {
      setAuctions((await api<{ data: DealerAuctionView[] }>('/dealer/auctions?tab=live')).data);
      void api<{ data: DealerAuctionView[] }>('/dealer/auctions?tab=upcoming').then((r) => setUpcoming(r.data.length)).catch(() => undefined);
      void api<{ data: WalletView }>('/dealer/wallet').then((r) => setWallet(r.data)).catch(() => undefined);
      void api<{ data: PostWinView[] }>('/dealer/results').then((r) => setPurchases(r.data.filter((p) => !['completed', 'defaulted', 'cancelled'].includes(p.status)))).catch(() => undefined);
      if (features.trade_marketplace) setTrade((await api<{ data: TradeListingView[] }>('/dealer/trade')).data);
    }
  }, [features.trade_marketplace]);
  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/dealer');
    if (me) void load().catch(() => setDealer(null));
  }, [loading, me, router, load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  if (loading || !me || dealer === undefined) return <Spinner />;
  if (me.is_staff) return <Alert kind="info">Staff accounts cannot be dealers. Manage dealers in the back office.</Alert>;
  if (dealer === null) return <Apply onDone={load} />;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">{dealer.trade_name ?? dealer.legal_name}</h1>
        <StatusBadge status={dealer.status} />
      </div>
      {dealer.status === 'applied' && <Alert kind="info">Thanks for applying. Our team is checking your documents; this usually takes one working day.</Alert>}
      {dealer.status === 'rejected' && <Alert>Your application was not approved{dealer.status_reason ? `: ${dealer.status_reason}` : '.'}</Alert>}
      {dealer.status === 'suspended' && <Alert>Your account is suspended{dealer.status_reason ? `: ${dealer.status_reason}` : '.'} Contact your account manager.</Alert>}

      <Card className="grid grid-cols-3 gap-2 text-sm">
        <div>
          <p className="text-xs text-muted">Security deposit</p>
          <p className="font-semibold">{formatINR(dealer.deposit_held_paise)}</p>
          <p className="text-xs text-muted">of {formatINR(dealer.deposit_required_paise)}</p>
        </div>
        <div>
          <p className="text-xs text-muted">Amount due</p>
          <p className="font-semibold">{formatINR(dealer.commission_due_paise)}</p>
        </div>
        <div>
          <p className="text-xs text-muted">Strikes</p>
          <p className="font-semibold">{dealer.strikes}</p>
        </div>
      </Card>
      {dealer.status === 'active' && wallet && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Buying power</h2>
            <Link href="/dealer/wallet" className="text-sm font-semibold text-brand-600">
              Wallet →
            </Link>
          </div>
          <div className="flex justify-between text-sm">
            <span>{formatINR(wallet.exposure_paise)} in use</span>
            <span className="font-semibold">{formatINR(wallet.available_paise)} available of {formatINR(wallet.buying_limit_paise)}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-label="Buying limit used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={wallet.buying_limit_paise ? Math.min(100, Math.round((wallet.exposure_paise / wallet.buying_limit_paise) * 100)) : 0}>
            <div className="h-full bg-brand-500" style={{ width: `${wallet.buying_limit_paise ? Math.min(100, Math.round((wallet.exposure_paise / wallet.buying_limit_paise) * 100)) : 0}%` }} />
          </div>
          {wallet.kam && (
            <p className="text-sm">
              Your account manager: <span className="font-semibold">{wallet.kam.name ?? 'Trust Drive'}</span>
              {wallet.kam.phone && (
                <>
                  {' · '}
                  <a href={`tel:${wallet.kam.phone}`} className="text-brand-600">
                    {wallet.kam.phone}
                  </a>
                </>
              )}
            </p>
          )}
        </Card>
      )}
      {dealer.status === 'active' && (
        <div className="grid grid-cols-3 gap-2 text-center">
          <Link href="/dealer/auctions?tab=live" className="rounded-2xl border border-line bg-surface p-3">
            <p className="text-2xl font-bold">{auctions?.length ?? '–'}</p>
            <p className="text-xs text-muted">Live now</p>
          </Link>
          <Link href="/dealer/auctions" className="rounded-2xl border border-line bg-surface p-3">
            <p className="text-2xl font-bold">{upcoming}</p>
            <p className="text-xs text-muted">Upcoming</p>
          </Link>
          <Link href="/dealer/alerts" className="rounded-2xl border border-line bg-surface p-3">
            <p className="text-2xl font-bold">🔔</p>
            <p className="text-xs text-muted">Wanted-car alerts</p>
          </Link>
        </div>
      )}
      {purchases.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Cars to complete</h2>
          <ul className="space-y-2">
            {purchases.map((p) => (
              <li key={p.id}>
                <Link href={`/dealer/won/${p.result_id}`}>
                  <Card className="flex items-center justify-between gap-2 hover:border-brand-500">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{p.title}</p>
                      <p className="text-xs text-muted">
                        {formatINR(p.price_paise)} · next: {p.status === 'awarded' ? 'confirm' : p.status === 'pdi_scheduled' || p.status === 'mismatch_claimed' ? 'inspect the car' : p.status === 'payment_pending' ? 'pay' : 'delivery'}
                      </p>
                    </div>
                    <StatusBadge status={p.status} />
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {dealer.status === 'active' && dealer.eligible_reasons.some((r) => r.startsWith('Overdue')) && (
        <Alert>An invoice is overdue, so bidding and buying are paused. Pay it by bank transfer quoting the invoice number; access returns as soon as finance records it.</Alert>
      )}
      <DealerInvoices />
      <MyRtoTransfers uploadContext="dealer_document" />
      {dealer.status === 'active' && dealer.deposit_held_paise < dealer.deposit_required_paise && (
        <Alert kind="info">Transfer the refundable security deposit to Trust Drive&apos;s bank account to start bidding. Our finance team will record it.</Alert>
      )}

      {features.trade_marketplace && dealer.status === 'active' && trade.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Trade marketplace: buy now</h2>
          <ul className="space-y-2">
            {trade.map((l) => (
              <li key={l.id}>
                <Link href={`/dealer/trade/${l.id}`}>
                  <Card className="flex gap-3 hover:border-brand-500">
                    <div className="h-16 w-20 shrink-0 overflow-hidden rounded-lg bg-canvas">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {l.photos[0] && <img src={l.photos[0].url} alt="" className="h-full w-full object-cover" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate font-semibold">{l.title}</p>
                        {l.purchase ? <StatusBadge status="you_bought" /> : null}
                      </div>
                      <p className="text-xs text-muted">
                        {[l.km !== null ? `${l.km.toLocaleString('en-IN')} km` : null, l.fuel, l.city].filter(Boolean).join(' · ')} · score {l.report.overall_score.toFixed(1)}
                      </p>
                      <p className="text-sm font-semibold">{formatINR(l.price_paise)}</p>
                    </div>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dealer.status === 'active' && (
        <section className="space-y-2">
          <h2 className="font-semibold">Auctions for you</h2>
          {auctions === null ? (
            <Spinner />
          ) : auctions.length === 0 ? (
            <Card className="text-sm text-muted">No auctions right now. We&apos;ll notify you when new cars are up.</Card>
          ) : (
            <ul className="space-y-2">
              {auctions.map((a) => (
                <li key={a.id}>
                  <Link href={`/dealer/auctions/${a.id}`}>
                    <Card className="flex gap-3 hover:border-brand-500">
                      <div className="h-16 w-20 shrink-0 overflow-hidden rounded-lg bg-canvas">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {a.photos[0] && <img src={a.photos[0].url} alt="" className="h-full w-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="truncate font-semibold">{a.title}</p>
                          <StatusBadge status={a.status === 'completed' ? 'completed' : a.award ? (a.award.confirmed ? 'confirmed' : 'you_won') : a.status} />
                        </div>
                        <p className="text-xs text-muted">
                          {[a.km !== null ? `${a.km.toLocaleString('en-IN')} km` : null, a.fuel, a.city].filter(Boolean).join(' · ')} · score {a.report?.overall_score.toFixed(1)}
                        </p>
                        <p className="text-xs">
                          {['scheduled', 'live'].includes(a.status) ? <span className="font-semibold text-brand-700">{timeLeft(a.end_at, now)}</span> : null}
                          {a.award
                            ? ` · you won at ${formatINR(a.award.amount_paise)}`
                            : a.my_bid_paise
                              ? ` · your bid ${formatINR(a.my_bid_paise)}${a.my_rank ? ` (${a.my_rank === 'highest' ? 'highest' : 'not highest'})` : ''}`
                              : ` · from ${formatINR(a.start_price_paise)}`}
                        </p>
                      </div>
                    </Card>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

function Apply({ onDone }: { onDone: () => Promise<void> }) {
  const [f, setF] = useState({ legal_name: '', trade_name: '', gstin: '', address: '', city: 'bengaluru' });
  const [operating, setOperating] = useState<string[]>(['bengaluru']);
  const [cities, setCities] = useState<{ slug: string; name: string }[]>([]);
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  useEffect(() => {
    api<{ data: { slug: string; name: string }[] }>('/public/cities')
      .then((r) => setCities(r.data))
      .catch(() => setCities([{ slug: 'bengaluru', name: 'Bengaluru' }]));
  }, []);
  // The same rule as the API: 2 digits (state), 5 letters + 4 digits + 1 letter (PAN), 1 entity code, Z, 1 check character.
  const gstinOk = GSTIN_RE.test(f.gstin.trim());
  const missing = [
    f.legal_name.trim().length < 3 && 'your registered company name',
    !gstinOk && 'a valid 15-character GSTIN',
    f.address.trim().length < 10 && 'the business address (at least 10 characters)',
    ...DOCS.filter((d) => d.required && !files[d.type]).map((d) => d.label),
  ].filter(Boolean) as string[];
  const ready = missing.length === 0;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const documents = [];
      for (const d of DOCS) {
        const file = files[d.type];
        if (file) documents.push({ doc_type: d.type, media_id: await uploadFile(file, 'dealer_document') });
      }
      await api('/dealers/applications', {
        method: 'POST',
        json: {
          legal_name: f.legal_name.trim(),
          ...(f.trade_name.trim() ? { trade_name: f.trade_name.trim() } : {}),
          gstin: f.gstin.trim().toUpperCase(),
          city_slug: f.city,
          address: f.address.trim(),
          operating_city_slugs: [...new Set([f.city, ...operating])],
          documents,
        },
      });
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Become a Trust Drive dealer partner</h1>
        <p className="text-sm text-muted">Bid on inspected cars from verified sellers and on our own stock. Live auctions, full inspection reports, no middlemen.</p>
      </div>
      <Card className="space-y-3">
        <Field label="Registered company name">
          <Input value={f.legal_name} onChange={set('legal_name')} />
        </Field>
        <Field label="Trade name" hint="Optional: the name buyers know you by">
          <Input value={f.trade_name} onChange={set('trade_name')} />
        </Field>
        <Field
          label="GSTIN"
          hint="15 characters, for example 29ABCDE1234F1Z5"
          error={f.gstin.trim().length > 0 && !gstinOk ? `Not a valid GSTIN yet (${f.gstin.trim().length} of 15 characters). Format: 2 digits, 5 letters, 4 digits, 1 letter, 1 character, Z, 1 character.` : null}
        >
          <Input value={f.gstin} maxLength={15} autoCapitalize="characters" aria-invalid={f.gstin.trim().length > 0 && !gstinOk} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase().replace(/\s/g, '') })} />
        </Field>
        <Field label="City of your business">
          <Select
            value={f.city}
            onChange={(e) => {
              setF({ ...f, city: e.target.value });
              setOperating((o) => [...new Set([e.target.value, ...o])]);
            }}
          >
            {cities.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Business address">
          <Input value={f.address} onChange={set('address')} />
        </Field>
        {cities.length > 1 && (
          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">Cities you buy in</legend>
            <p className="text-xs text-muted">You are invited to auctions in these cities.</p>
            <div className="grid grid-cols-2 gap-1">
              {cities.map((c) => (
                <label key={c.slug} className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={operating.includes(c.slug) || c.slug === f.city}
                    disabled={c.slug === f.city}
                    onChange={(e) => setOperating((o) => (e.target.checked ? [...o, c.slug] : o.filter((x) => x !== c.slug)))}
                  />
                  {c.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {DOCS.map((d) => (
          <Field key={d.type} label={`${d.label}${d.required ? '' : ' (optional)'}`} hint="PDF or photo">
            <input type="file" accept="application/pdf,image/*" className="block w-full text-sm" onChange={(e) => setFiles({ ...files, [d.type]: e.target.files?.[0] ?? null })} />
          </Field>
        ))}
        {error && <Alert>{error}</Alert>}
        <Button className="w-full" disabled={!ready || busy} onClick={submit}>
          {busy ? 'Submitting…' : 'Submit application'}
        </Button>
        {!ready && (
          <p className="text-sm text-muted" role="status">
            To submit, add: {missing.join(', ')}.
          </p>
        )}
        <p className="text-xs text-muted">A refundable security deposit of ₹25,000 is needed before you can bid.</p>
      </Card>
    </div>
  );
}

function DealerInvoices() {
  const [invoices, setInvoices] = useState<InvoiceView[] | null>(null);
  const [showPaid, setShowPaid] = useState(false);
  useEffect(() => {
    api<{ data: InvoiceView[] }>('/me/invoices').then((r) => setInvoices(r.data)).catch(() => setInvoices([]));
  }, []);
  if (!invoices || invoices.length === 0) return null;
  const open = invoices.filter((i) => i.status === 'issued');
  const paid = invoices.filter((i) => i.status !== 'issued');
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Invoices</h2>
      <InvoiceList invoices={open} empty="Nothing to pay. Thank you." />
      {paid.length > 0 && (
        <button className="text-sm text-brand-600" onClick={() => setShowPaid(!showPaid)}>
          {showPaid ? 'Hide paid invoices' : `Show ${paid.length} paid invoice${paid.length === 1 ? '' : 's'}`}
        </button>
      )}
      {showPaid && <InvoiceList invoices={paid} />}
    </section>
  );
}
