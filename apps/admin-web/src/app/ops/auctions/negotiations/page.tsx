'use client';

import type { NegotiationView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** The negotiation desk: auctions whose top bid is below the reserve. */
export default function NegotiationDesk() {
  const [rows, setRows] = useState<NegotiationView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setRows((await api<{ data: NegotiationView[] }>('/ops/negotiations')).data);
    } catch (err) {
      setError(errorMessage(err));
      setRows([]);
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);
  return (
    <div className="space-y-3">
      <Link href="/ops/auctions" className="text-sm text-brand-600">
        ← Auctions
      </Link>
      <h1 className="text-xl font-bold">Negotiation desk</h1>
      <p className="text-sm text-muted">The top bid was below the seller’s target. Send a counter-price to one of the top three dealers, ask the seller, or end it. A deal below the target needs a second person to approve.</p>
      {error && <Alert>{error}</Alert>}
      {rows === null ? <Spinner /> : rows.length === 0 ? <Card className="text-sm text-muted">Nothing to negotiate.</Card> : rows.map((n) => <Item key={n.id} n={n} reload={load} fail={setError} />)}
    </div>
  );
}

function Item({ n, reload, fail }: { n: NegotiationView; reload: () => Promise<void>; fail: (m: string | null) => void }) {
  const [rank, setRank] = useState(1);
  const [price, setPrice] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function act(path: string, json: Record<string, unknown>) {
    setBusy(true);
    fail(null);
    try {
      await api(`/ops/negotiations/${n.auction_id}/${path}`, { method: 'POST', json: { version: n.version, ...json } });
      await reload();
    } catch (err) {
      fail(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Link href={`/ops/auctions/${n.auction_id}`} className="font-semibold text-brand-700">
          {n.title} · {n.auction_number}
        </Link>
        <StatusBadge status={n.status} />
      </div>
      <p className="text-sm">
        Top bid <strong>{formatINR(n.top_bid_paise)}</strong> · reserve <strong>{formatINR(n.reserve_price_paise)}</strong> · gap {formatINR(n.gap_paise)}
      </p>
      <p className="text-xs text-muted">Negotiation ends {when(n.deadline)}</p>
      {n.offer && (
        <Alert kind="info">
          {n.status === 'countered' ? `Counter of ${formatINR(n.offer.amount_paise)} sent to ${n.offer.dealer}${n.offer.deadline ? `, answer by ${when(n.offer.deadline)}` : ''}.` : n.status === 'seller_asked' ? `Waiting for the seller on ${n.offer.dealer}’s ${formatINR(n.offer.amount_paise)}.` : `${n.offer.dealer} at ${formatINR(n.offer.amount_paise)} is waiting for a second person to approve${n.proposed_by ? ` (proposed by ${n.proposed_by})` : ''}.`}
        </Alert>
      )}

      {n.status === 'open' && (
        <div className="space-y-2">
          <ul className="text-sm">
            {n.candidates.map((c) => (
              <li key={c.rank}>
                <label className="flex min-h-11 items-center gap-2">
                  <input type="radio" name={`rank-${n.id}`} checked={rank === c.rank} onChange={() => setRank(c.rank)} />
                  #{c.rank} {c.dealer} · {formatINR(c.amount_paise)}
                </label>
              </li>
            ))}
          </ul>
          <Field label="Counter-price (₹, above their bid, up to the reserve)">
            <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Button disabled={busy || !price} onClick={() => act('counter', { rank, amount_paise: Number(price) * 100 })}>
              Send counter-offer
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => act('ask-seller', { rank })}>
              Ask the seller
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => act('propose-accept', { rank })}>
              Accept (our stock)
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => { const why = prompt('Why end the negotiation without a sale?'); if (why && why.trim().length >= 3) void act('fail', { note: why.trim() }); }}>
              End: no sale
            </Button>
          </div>
        </div>
      )}
      {n.status === 'pending_approval' && (
        <div className="grid grid-cols-2 gap-2">
          <Button disabled={busy} onClick={() => act('approve', {})}>
            Approve the deal
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => act('reject-approval', {})}>
            Send back
          </Button>
        </div>
      )}
      <button onClick={() => setOpen(!open)} className="text-sm font-semibold text-brand-600" aria-expanded={open}>
        {open ? 'Hide' : 'Show'} the log ({n.events.length})
      </button>
      {open && (
        <ol className="space-y-1 border-l-2 border-line pl-3 text-sm">
          {n.events.map((e, i) => (
            <li key={i}>
              <span className="font-medium">{e.event.replace(/_/g, ' ')}</span>
              {e.dealer ? ` · ${e.dealer}` : ''}
              {e.amount_paise ? ` · ${formatINR(e.amount_paise)}` : ''}
              <span className="block text-xs text-muted">
                {when(e.occurred_at)} · {e.actor ?? e.actor_type}
                {e.note ? ` · ${e.note}` : ''}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
