'use client';

import type { TopUpOrderView, WalletStatementView, WalletView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { api } from '@trust-drive/web-kit/api';
import { Alert, Button, Card, Field, Input } from '@trust-drive/web-kit/ui';
import { useCallback, useEffect, useState } from 'react';
import { Loading } from '@/components/loading';
import { useLang } from '@/i18n';
import { dateTime } from '@/i18n/format';
import { useSignedIn } from '@/lib/hooks';

const QUICK = [10_000, 25_000, 50_000];
const LEAST = 1000;

type Done = 'added' | 'pending' | 'refund';

/** The refundable deposit: how much, what it lets you buy, adding to it, every change, and asking for it back. */
export default function MoneyPage() {
  const me = useSignedIn('/wallet');
  const { t, error } = useLang();
  const [w, setW] = useState<WalletView | null>(null);
  const [statement, setStatement] = useState<WalletStatementView | null>(null);
  const [amount, setAmount] = useState('');
  const [failed, setFailed] = useState<unknown>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const wallet = (await api<{ data: WalletView }>('/dealer/wallet')).data;
      setW(wallet);
      // Start at what is still needed for the deposit (the amount differs by how the dealer joined).
      setAmount((cur) => cur || String(Math.max(wallet.deposit_required_paise - wallet.deposit_held_paise, 0) / 100 || wallet.deposit_required_paise / 100));
      setStatement((await api<{ data: WalletStatementView }>('/dealer/wallet/statement')).data);
    } catch (err) {
      setFailed(err);
    }
  }, []);
  useEffect(() => {
    if (me) void load();
  }, [me, load]);

  async function run(fn: () => Promise<Done>) {
    setBusy(true);
    setFailed(null);
    setDone(null);
    try {
      setDone(await fn());
      await load();
    } catch (err) {
      setFailed(err);
    } finally {
      setBusy(false);
    }
  }

  if (!w) return failed !== null ? <Alert>{error(failed)}</Alert> : <Loading />;
  const m = t.wallet;
  const used = w.buying_limit_paise ? Math.min(100, Math.round((w.exposure_paise / w.buying_limit_paise) * 100)) : 0;
  const waiting = w.topups.filter((x) => x.status === 'created');
  const refunding = w.refund && (w.refund.status === 'requested' || w.refund.status === 'approved') ? w.refund : null;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-2xl font-extrabold">{m.title}</h1>

      <section className="space-y-3 rounded-3xl border border-brand-200 bg-brand-50 p-5">
        <div>
          <p className="text-ink/80">{m.deposit}</p>
          <p className="text-4xl font-extrabold tabular-nums">{formatINR(w.deposit_held_paise)}</p>
        </div>
        <div className="rounded-2xl bg-surface p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <p className="font-semibold">{m.limit}</p>
            <p className="text-xl font-extrabold tabular-nums">{formatINR(w.buying_limit_paise)}</p>
          </div>
          <p className="text-sm text-muted">{m.limitFrom(w.multiplier)}</p>
          <div className="mt-2 h-3 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-label={m.usedBar} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used}>
            <div className="h-full bg-brand-500" style={{ width: `${used}%` }} />
          </div>
          <div className="mt-1 flex flex-wrap justify-between gap-x-3 text-sm">
            <span>{m.inUse(formatINR(w.exposure_paise))}</span>
            <span className="font-bold">{m.free(formatINR(w.available_paise))}</span>
          </div>
          <p className="mt-2 text-sm text-muted">{m.counts(w.open_bids, w.open_awards)}</p>
        </div>
        {w.deposit_held_paise < w.deposit_required_paise && <Alert>{m.low(formatINR(w.deposit_required_paise))}</Alert>}
      </section>

      <Card className="space-y-3">
        <h2 className="text-lg font-bold">{m.add.title}</h2>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label={m.add.amount}>
          {QUICK.map((rupees) => (
            <button key={rupees} type="button" aria-pressed={amount === String(rupees)} onClick={() => setAmount(String(rupees))} className={`min-h-12 rounded-xl border px-1 font-bold tabular-nums ${amount === String(rupees) ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-line bg-surface'}`}>
              {formatINR(rupees * 100)}
            </button>
          ))}
        </div>
        <Field label={m.add.amount} hint={m.add.hint(w.multiplier)} error={amount && Number(amount) < LEAST ? m.add.least : null}>
          <Input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Button
          className="min-h-12 w-full"
          disabled={busy || Number(amount) < LEAST}
          onClick={() =>
            run(async () => {
              const order = (await api<{ data: TopUpOrderView }>('/dealer/wallet/top-up', { method: 'POST', json: { amount_paise: Number(amount) * 100 }, idempotencyKey: crypto.randomUUID() })).data;
              if (order.provider !== 'simulated') return 'pending';
              await api(`/dealer/wallet/top-up/${order.topup_id}/simulate`, { method: 'POST' });
              return 'added';
            })
          }
        >
          {amount ? m.add.button(formatINR(Number(amount) * 100)) : m.add.empty}
        </Button>
        {done && <Alert kind="success">{done === 'added' ? m.add.done : done === 'pending' ? m.add.pending : m.refund.asked}</Alert>}
        {failed !== null && <Alert>{error(failed)}</Alert>}
        <p className="text-sm text-muted">{m.add.bank}</p>
      </Card>

      {waiting.length > 0 && (
        <Card className="space-y-1">
          <h2 className="font-bold">{m.waiting}</h2>
          {waiting.map((x) => (
            <p key={x.id} className="flex flex-wrap justify-between gap-x-3">
              <span className="text-muted">{x.topup_number}</span>
              <span className="ml-auto font-semibold tabular-nums">{formatINR(x.amount_paise)}</span>
            </p>
          ))}
        </Card>
      )}

      <Card className="space-y-2">
        <h2 className="text-lg font-bold">{m.statement.title}</h2>
        {!statement ? (
          <Loading />
        ) : statement.entries.length === 0 ? (
          <p className="text-muted">{m.statement.empty}</p>
        ) : (
          <ul className="divide-y divide-line">
            {statement.entries.map((e) => (
              <li key={e.id} className="flex flex-wrap justify-between gap-x-3 py-2.5">
                <div className="min-w-0 flex-[1_1_9rem]">
                  <p className="font-semibold">{m.statement.kinds[e.kind]}</p>
                  <p className="text-sm text-muted">{dateTime(e.at, t)}</p>
                  {(e.car ?? e.reference) && <p className="break-all text-sm text-muted">{e.car ?? e.reference}</p>}
                </div>
                <div className="ml-auto shrink-0 text-right">
                  <p className={`font-extrabold tabular-nums ${e.amount_paise < 0 ? 'text-red-700' : 'text-brand-700'}`}>
                    {e.amount_paise < 0 ? '−' : '+'}
                    {formatINR(Math.abs(e.amount_paise))}
                  </p>
                  <p className="text-xs text-muted">{m.statement.balance(formatINR(e.balance_paise))}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="space-y-2">
        <h2 className="text-lg font-bold">{m.refund.title}</h2>
        {refunding ? (
          <Alert kind="info">{(refunding.status === 'requested' ? m.refund.requested : m.refund.approved)(refunding.refund_number, formatINR(refunding.amount_paise))}</Alert>
        ) : (
          <>
            <p className="text-muted">{m.refund.body}</p>
            {w.refund_blocked_reason && <Alert kind="info">{m.refund.blocked(w.open_bids, w.open_awards, w.unpaid_invoices)}</Alert>}
            <Button
              variant="secondary"
              className="min-h-12 w-full"
              disabled={busy || !!w.refund_blocked_reason || w.deposit_held_paise <= 0}
              onClick={() =>
                run(async () => {
                  await api('/dealer/wallet/refund-request', { method: 'POST', json: {}, idempotencyKey: crypto.randomUUID() });
                  return 'refund';
                })
              }
            >
              {m.refund.button}
            </Button>
          </>
        )}
      </Card>

      {w.kam && (
        <Card>
          <p className="text-sm text-muted">{t.home.manager}</p>
          <p className="font-bold">{w.kam.name ?? t.home.managerFallback}</p>
          {w.kam.phone && (
            <a href={`tel:${w.kam.phone}`} className="inline-flex min-h-11 items-center font-semibold text-brand-700">
              {w.kam.phone}
            </a>
          )}
        </Card>
      )}
    </div>
  );
}
