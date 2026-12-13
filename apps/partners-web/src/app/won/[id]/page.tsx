'use client';

import type { PostWinView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';
import { api } from '@trust-drive/web-kit/api';
import { Alert, Button, Card, Field, Input } from '@trust-drive/web-kit/ui';
import { uploadFile } from '@trust-drive/web-kit/upload';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ClockIcon, TickIcon } from '@/components/icons';
import { Loading } from '@/components/loading';
import { Milestone } from '@/components/milestone';
import { useLang } from '@/i18n';
import { countdown, dateTime, named } from '@/i18n/format';
import { useNow, useSignedIn } from '@/lib/hooks';

const HOURS: Partial<Record<string, number>> = { confirm: AUCTION_POLICY.confirmHours, pdi: AUCTION_POLICY.pdiHours, payment: AUCTION_POLICY.paymentHours };
const textArea = 'block min-h-24 w-full rounded-xl border border-line bg-surface p-3 text-base outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

/** One won car, from confirming it to the RC in the dealer's name. */
export default function WonPage() {
  const { id } = useParams<{ id: string }>();
  const me = useSignedIn(`/won/${id}`);
  const { t, error } = useLang();
  const now = useNow();
  const [v, setV] = useState<PostWinView | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [windowNote, setWindowNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [claim, setClaim] = useState(false);
  const [form, setForm] = useState({ item: '', description: '', reduction: '' });
  const [photos, setPhotos] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      setV((await api<{ data: PostWinView }>(`/dealer/results/${id}`)).data);
    } catch (err) {
      setFailed(err);
    }
  }, [id]);
  useEffect(() => {
    if (!me) return;
    void load();
    const poll = setInterval(() => void load(), 15_000);
    return () => clearInterval(poll);
  }, [me, load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailed(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setFailed(err);
    } finally {
      setBusy(false);
    }
  }
  const post = (path: string, json?: unknown) => api(`/dealer/results/${id}${path}`, { method: 'POST', json, idempotencyKey: crypto.randomUUID() });

  if (!v) return failed !== null ? <Alert>{error(failed)}</Alert> : <Loading />;
  const w = t.won;
  const deadline = v.status === 'awarded' ? v.confirm_deadline : v.status === 'pdi_scheduled' ? v.pdi_deadline : v.status === 'payment_pending' ? v.payment_deadline : null;
  const due = deadline ? (
    <p className="inline-flex flex-wrap items-center gap-1.5 font-semibold text-amber-900">
      <ClockIcon />
      <span>{w.by(dateTime(deadline, t))}.</span>
      <span>{t.time.left(countdown(deadline, now, t).text)}</span>
    </p>
  ) : null;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <Link href="/home" className="inline-flex min-h-11 items-center font-semibold text-brand-700">
        ← {t.nav.home}
      </Link>
      <div>
        <h1 className="text-2xl font-extrabold leading-tight">{v.title}</h1>
        <p className="text-xl font-bold tabular-nums">
          {formatINR(v.price_paise)}
          {v.price_paise !== v.original_price_paise && <span className="text-base font-normal text-muted"> ({w.was(formatINR(v.original_price_paise))})</span>}
        </p>
        <p className="text-sm text-muted">{w.fee(formatINR(v.buyer_premium_paise))}</p>
        <p className="text-xs text-muted">{v.auction_number}</p>
      </div>

      {(v.status === 'cancelled' || v.status === 'defaulted') && <Alert kind={v.status === 'cancelled' ? 'info' : 'error'}>{v.status === 'cancelled' ? w.cancelled : w.defaulted}</Alert>}
      {failed !== null && <Alert>{error(failed)}</Alert>}

      {v.status === 'awarded' && (
        <section className="space-y-3 rounded-3xl border border-amber-300 bg-amber-50 p-4">
          <h2 className="text-xl font-extrabold">{w.confirm.title}</h2>
          <p>{w.confirm.body(formatINR(AUCTION_POLICY.defaultPenaltyPaise))}</p>
          {due}
          <Button className="min-h-12 w-full" disabled={busy} onClick={() => run(() => post('/confirm'))}>
            {w.confirm.button}
          </Button>
        </section>
      )}

      {v.status === 'pdi_scheduled' && (
        <section className="space-y-3 rounded-3xl border border-amber-300 bg-amber-50 p-4">
          <h2 className="text-xl font-extrabold">{w.check.title}</h2>
          <p>{w.check.body}</p>
          {due}
          <Button className="min-h-12 w-full" disabled={busy} onClick={() => run(() => post('/pdi', { passed: true }))}>
            {w.check.matches}
          </Button>
          <Button variant="secondary" className="min-h-12 w-full" onClick={() => setClaim((c) => !c)} aria-expanded={claim}>
            {w.check.problem}
          </Button>
          {claim && (
            <Card className="space-y-3">
              <Field label={w.check.what}>
                <Input value={form.item} onChange={(e) => setForm({ ...form, item: e.target.value })} placeholder={w.check.whatHint} />
              </Field>
              <Field label={w.check.describe} hint={w.check.describeHint}>
                <textarea className={textArea} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </Field>
              <Field label={w.check.less}>
                <Input inputMode="numeric" value={form.reduction} onChange={(e) => setForm({ ...form, reduction: e.target.value.replace(/\D/g, '') })} />
              </Field>
              <Field label={w.check.photos} hint={w.check.photosAdded(photos.length)}>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="block min-h-11 w-full text-sm"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void run(async () => setPhotos([...photos, await uploadFile(file, 'dealer_document')]));
                  }}
                />
              </Field>
              <Button
                className="min-h-12 w-full"
                disabled={busy || form.item.trim().length < 2 || form.description.trim().length < 10}
                onClick={() =>
                  run(() =>
                    post('/claims', {
                      items: [{ code: 'other', label: form.item.trim() }],
                      description: form.description.trim(),
                      ...(form.reduction ? { requested_reduction_paise: Number(form.reduction) * 100 } : {}),
                      media_ids: photos,
                    }),
                  )
                }
              >
                {w.check.send}
              </Button>
            </Card>
          )}
        </section>
      )}

      {v.status === 'mismatch_claimed' && v.claim && <Alert kind="info">{w.claim.waiting}</Alert>}
      {v.claim && v.claim.status !== 'open' && (
        <Alert kind={v.claim.status === 'rejected' ? 'error' : 'success'}>
          {v.claim.status === 'repriced' ? w.claim.repriced : v.claim.status === 'rejected' ? w.claim.rejected : w.claim.cancelled} {v.claim.decision_note}
        </Alert>
      )}

      {v.status === 'payment_pending' && (
        <section className="space-y-3 rounded-3xl border border-amber-300 bg-amber-50 p-4">
          <h2 className="text-xl font-extrabold">{w.payment.title(formatINR(v.price_paise))}</h2>
          {due}
          <p>{v.pays === 'seller' ? w.payment.toSeller : w.payment.toTrustDrive}</p>
          {v.pays !== 'seller' && v.can_pay_online && (
            <Button
              className="min-h-12 w-full"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const order = (await api<{ data: { provider: string } }>(`/dealer/results/${id}/pay`, { method: 'POST' })).data;
                  if (order.provider === 'simulated') await api(`/dealer/results/${id}/pay/simulate`, { method: 'POST' });
                  else setWindowNote(true);
                })
              }
            >
              {w.payment.online}
            </Button>
          )}
          {windowNote && <Alert kind="info">{w.payment.window}</Alert>}
        </section>
      )}

      {v.status === 'paid' && (
        <section className="space-y-2 rounded-3xl border border-emerald-200 bg-emerald-50 p-4">
          <h2 className="text-xl font-extrabold">{w.delivery.title}</h2>
          {v.delivery ? (
            <p>
              {v.delivery.mode === 'doorstep' ? w.delivery.doorstep : w.delivery.hub}
              {v.delivery.slot_at ? ` ${w.delivery.at(dateTime(v.delivery.slot_at, t))}` : ''}
              {v.delivery.address ? `, ${v.delivery.address}` : ''}.
            </p>
          ) : (
            <p>{w.delivery.arranging}</p>
          )}
        </section>
      )}

      {v.status === 'completed' && (
        <section className="space-y-2 rounded-3xl border border-emerald-200 bg-emerald-50 p-4">
          <h2 className="flex items-center gap-2 text-xl font-extrabold text-emerald-900">
            <TickIcon className="h-6 w-6 shrink-0" />
            {w.completed.title}
          </h2>
          {v.documents_handed.length > 0 && (
            <p>
              {w.completed.handed}: {v.documents_handed.map((d) => named(w.completed.documents, d)).join(', ')}
            </p>
          )}
          <p>{v.rto_transfer_id ? w.completed.rtoStarted : w.completed.rtoSoon}</p>
        </section>
      )}

      {/* The road from winning to the RC in your name: one milestone per step, with its time limit. */}
      <ol aria-label={w.progress}>
        {v.steps.map((step, i) => (
          <li key={step.key} aria-current={step.state === 'current' ? 'step' : undefined} className="relative flex gap-4 pb-5 last:pb-0">
            {i < v.steps.length - 1 && <span aria-hidden className={`absolute bottom-0 left-[1.0625rem] top-14 border-l-[3px] ${step.state === 'done' ? 'border-brand-500' : 'border-dashed border-line'}`} />}
            <Milestone n={i + 1} state={step.state} className="h-14 w-10" />
            <div className="min-w-0 pt-2">
              <p className={step.state === 'todo' ? 'text-muted' : 'font-bold'}>
                {w.steps[step.key] ?? step.label}
                <span className="sr-only">
                  {' '}
                  ({step.state === 'done' ? w.done : step.state === 'current' ? w.now : w.later})
                </span>
              </p>
              {step.state !== 'done' && HOURS[step.key] && <p className="text-sm text-muted">{w.within(HOURS[step.key]!)}</p>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
