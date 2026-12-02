'use client';

import type { DealerAuctionView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { timeLeft } from '@/lib/time';

export default function DealerAuctionPage() {
  const { id } = useParams<{ id: string }>();
  const [a, setA] = useState<DealerAuctionView | null>(null);
  const [photo, setPhoto] = useState(0);
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [skew, setSkew] = useState(0); // server clock − device clock
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const r = (await api<{ data: DealerAuctionView }>(`/dealer/auctions/${id}`)).data;
      setSkew(Date.parse(r.server_time) - Date.now());
      setA(r);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 15_000);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(t);
    };
  }, [load]);

  async function placeBid() {
    if (!a) return;
    const paise = Number(amount) * 100;
    if (!confirm(`Place a binding bid of ${formatINR(paise)}? It stays valid until ${new Date(a.decision_deadline).toLocaleString('en-IN')}.`)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setA((await api<{ data: DealerAuctionView }>(`/dealer/auctions/${id}/bids`, { method: 'POST', json: { amount_paise: paise }, idempotencyKey: crypto.randomUUID() })).data);
      setAmount('');
      setNotice('Bid placed.');
    } catch (err) {
      setError(errorMessage(err));
      void load();
    } finally {
      setBusy(false);
    }
  }

  async function confirmWin() {
    setBusy(true);
    try {
      setA((await api<{ data: DealerAuctionView }>(`/dealer/auctions/${id}/confirm`, { method: 'POST' })).data);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!a) return error ? <Alert>{error}</Alert> : <Spinner />;
  const serverNow = now + skew;
  const open = ['scheduled', 'live'].includes(a.status) && Date.parse(a.start_at) <= serverNow && Date.parse(a.end_at) > serverNow;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/dealer" className="text-sm text-brand-600">
        ← My auctions
      </Link>
      <div className="space-y-2">
        <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-canvas">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {a.photos[photo] && <img src={a.photos[photo]!.url} alt={a.photos[photo]!.label ?? ''} className="h-full w-full object-cover" />}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {a.photos.map((p, i) => (
            <button key={p.url} onClick={() => setPhoto(i)} className={`h-14 w-18 shrink-0 overflow-hidden rounded-lg border-2 ${i === photo ? 'border-brand-500' : 'border-transparent'}`} aria-label={p.label ?? `Photo ${i + 1}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" className="h-14 w-20 object-cover" />
            </button>
          ))}
        </div>
      </div>

      <Card className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold">{a.title}</h1>
            <p className="text-sm text-muted">
              {[a.km !== null ? `${a.km.toLocaleString('en-IN')} km` : null, a.fuel, a.transmission, a.city].filter(Boolean).join(' · ')} · {a.auction_number}
            </p>
          </div>
          {a.report && <span className="rounded-full bg-brand-500 px-3 py-1 text-sm font-bold text-white">{a.report.overall_score.toFixed(1)}/10</span>}
        </div>
        <p className="text-sm">
          {open ? (
            <span className="font-semibold text-brand-700">{timeLeft(a.end_at, serverNow)}</span>
          ) : Date.parse(a.start_at) > serverNow ? (
            <span>Bidding opens {new Date(a.start_at).toLocaleString('en-IN')}</span>
          ) : (
            <span className="text-muted">Bidding closed</span>
          )}{' '}
          · sealed bids: nobody sees your amount
        </p>
      </Card>

      {a.award ? (
        <Card className="space-y-2">
          <Alert kind="success">
            You won at {formatINR(a.award.amount_paise)}. Buyer&apos;s premium {formatINR(a.award.buyer_premium_paise)} (invoiced by Trust Drive).
          </Alert>
          {a.award.confirmed ? (
            <p className="text-sm">Confirmed. Pickup: {a.award.pickup}. Our team will contact you for payment and handover.</p>
          ) : (
            <>
              <p className="text-sm">Confirm by {new Date(a.award.confirm_deadline).toLocaleString('en-IN')}. Not confirming forfeits part of your deposit.</p>
              <Button className="w-full" disabled={busy} onClick={confirmWin}>
                Confirm purchase
              </Button>
            </>
          )}
        </Card>
      ) : (
        <Card className="space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span>Your bid</span>
            <span className="font-semibold">
              {a.my_bid_paise ? formatINR(a.my_bid_paise) : '—'}
              {a.my_rank && <span className={`ml-2 rounded-full px-2 py-0.5 text-xs ${a.my_rank === 'highest' ? 'bg-brand-50 text-brand-700' : 'bg-amber-50 text-amber-700'}`}>{a.my_rank === 'highest' ? 'highest' : 'not highest'}</span>}
            </span>
          </div>
          {open && (
            <>
              <Field label={`Bid amount (₹), at least ${formatINR(a.min_next_bid_paise)}`} hint={`Whole thousands. Binding until ${new Date(a.decision_deadline).toLocaleString('en-IN')}.`}>
                <Input inputMode="numeric" value={amount} placeholder={String(a.min_next_bid_paise / 100)} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
              </Field>
              <Button className="w-full" disabled={busy || !amount || Number(amount) * 100 < a.min_next_bid_paise} onClick={placeBid}>
                {busy ? 'Placing…' : a.my_bid_paise ? 'Raise my bid' : 'Place bid'}
              </Button>
            </>
          )}
          {notice && <Alert kind="success">{notice}</Alert>}
          {error && <Alert>{error}</Alert>}
        </Card>
      )}

      {a.report && (
        <Card className="space-y-2">
          <h2 className="font-semibold">Inspection report</h2>
          {a.report.sections.map((s) => (
            <div key={s.code} className="flex justify-between text-sm">
              <span>{s.label}</span>
              <span className="font-medium">{s.score.toFixed(1)}</span>
            </div>
          ))}
          {a.report.red_flags.length > 0 && <Alert>Red flags: {a.report.red_flags.join(', ')}</Alert>}
        </Card>
      )}
    </div>
  );
}
