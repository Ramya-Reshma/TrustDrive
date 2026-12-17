import type { PostWinView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';
import { countdown, dateTime, named } from '@trust-drive/partners-kit/format';
import { randomUUID } from 'expo-crypto';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { api } from '../shared/api';
import { digits, useNow, usePolling } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { usePay } from '../home/pay';
import { PhotoSlot, type Uploaded } from '../signup/PhotoSlot';
import { Banner, Button, Card, colors, Field, Input, Loading, Screen, styles } from '../shared/ui';

const HOURS: Partial<Record<string, number>> = { confirm: AUCTION_POLICY.confirmHours, pdi: AUCTION_POLICY.pdiHours, payment: AUCTION_POLICY.paymentHours };

/** One won car, from confirming it to the RC in the dealer's name. */
export function Won({ id }: { id: string }) {
  const { t, error } = useLang();
  const nav = useNav();
  const now = useNow();
  const payment = usePay();
  const [v, setV] = useState<PostWinView | null>(null);
  const [unread, setUnread] = useState<unknown>(null); // the last reading failed
  const [failed, setFailed] = useState<unknown>(null); // the last button failed
  const [notPaid, setNotPaid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [claim, setClaim] = useState(false);
  const [form, setForm] = useState({ item: '', description: '', reduction: '' });
  const [photos, setPhotos] = useState<Uploaded[]>([]);

  const load = useCallback(async () => {
    try {
      setV((await api<{ data: PostWinView }>(`/dealer/results/${id}`)).data);
      setUnread(null);
    } catch (e) {
      setUnread(e);
    }
  }, [id]);
  usePolling(load, 15_000);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailed(null);
    try {
      await fn();
    } catch (e) {
      setFailed(e);
    } finally {
      await load();
      setBusy(false);
    }
  }
  const post = (path: string, json?: unknown) => run(() => api(`/dealer/results/${id}${path}`, { method: 'POST', json, idempotencyKey: randomUUID() }));

  const wrong = failed ?? unread;
  const problem = wrong !== null && <Banner tone="error">{error(wrong)}</Banner>;
  if (!v)
    return (
      <Screen onBack={nav.back}>
        {problem || <Loading />}
        {unread !== null && <Button label={t.app.retry} variant="secondary" onPress={() => void load()} />}
      </Screen>
    );
  const w = t.won;
  const deadline = v.status === 'awarded' ? v.confirm_deadline : v.status === 'pdi_scheduled' ? v.pdi_deadline : v.status === 'payment_pending' ? v.payment_deadline : null;
  const due = deadline && (
    <Text style={[styles.bold, { color: colors.amber }]}>
      ⏱ {w.by(dateTime(deadline, t))}. {t.time.left(countdown(deadline, now, t).text)}
    </Text>
  );

  return (
    <Screen onRefresh={load} onBack={nav.back}>
      <View style={{ gap: 4 }}>
        <Text style={styles.title}>{v.title}</Text>
        <Text style={styles.price}>{formatINR(v.price_paise)}</Text>
        {v.price_paise !== v.original_price_paise && <Text style={styles.muted}>({w.was(formatINR(v.original_price_paise))})</Text>}
        <Text style={styles.muted}>{w.fee(formatINR(v.buyer_premium_paise))}</Text>
        <Text style={styles.muted}>{v.auction_number}</Text>
      </View>
      {v.status === 'cancelled' && <Banner>{w.cancelled}</Banner>}
      {v.status === 'defaulted' && <Banner tone="error">{w.defaulted}</Banner>}
      {problem}

      {v.status === 'awarded' && (
        <Card tone="urgent">
          <Text style={styles.h2}>{w.confirm.title}</Text>
          <Text style={styles.text}>{w.confirm.body(formatINR(AUCTION_POLICY.defaultPenaltyPaise))}</Text>
          {due}
          <Button label={w.confirm.button} disabled={busy} onPress={() => void post('/confirm')} />
        </Card>
      )}

      {v.status === 'pdi_scheduled' && (
        <Card tone="urgent">
          <Text style={styles.h2}>{w.check.title}</Text>
          <Text style={styles.text}>{w.check.body}</Text>
          {due}
          <Button label={w.check.matches} disabled={busy} onPress={() => void post('/pdi', { passed: true })} />
          <Button label={w.check.problem} variant="secondary" onPress={() => setClaim(!claim)} />
          {claim && (
            <Card style={{ gap: 14 }}>
              <Field label={w.check.what}>
                <Input value={form.item} onChangeText={(item) => setForm({ ...form, item })} placeholder={w.check.whatHint} />
              </Field>
              <Field label={w.check.describe} hint={w.check.describeHint}>
                <Input multiline value={form.description} onChangeText={(description) => setForm({ ...form, description })} />
              </Field>
              <Field label={w.check.less}>
                <Input keyboardType="number-pad" value={form.reduction} onChangeText={(x) => setForm({ ...form, reduction: digits(x) })} />
              </Field>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                {[...photos, null].map((p, i) => (
                  <PhotoSlot key={i} label={t.common.photo(i + 1)} guide="free" value={p} optional allowGallery onChange={(x) => setPhotos((cur) => Object.assign([...cur], { [i]: x }))} />
                ))}
              </View>
              <Button
                label={w.check.send}
                disabled={busy || form.item.trim().length < 2 || form.description.trim().length < 10}
                onPress={() =>
                  void post('/claims', {
                    items: [{ code: 'other', label: form.item.trim() }],
                    description: form.description.trim(),
                    ...(form.reduction ? { requested_reduction_paise: Number(form.reduction) * 100 } : {}),
                    media_ids: photos.map((p) => p.mediaId),
                  })
                }
              />
            </Card>
          )}
        </Card>
      )}

      {v.status === 'mismatch_claimed' && v.claim && <Banner>{w.claim.waiting}</Banner>}
      {v.claim && v.claim.status !== 'open' && (
        <Banner tone={v.claim.status === 'rejected' ? 'error' : 'info'}>
          {v.claim.status === 'repriced' ? w.claim.repriced : v.claim.status === 'rejected' ? w.claim.rejected : w.claim.cancelled} {v.claim.decision_note}
        </Banner>
      )}

      {v.status === 'payment_pending' && (
        <Card tone="urgent">
          <Text style={styles.h2}>{w.payment.title(formatINR(v.price_paise))}</Text>
          {due}
          <Text style={styles.text}>{v.pays === 'seller' ? w.payment.toSeller : w.payment.toTrustDrive}</Text>
          {v.pays !== 'seller' && v.can_pay_online && (
            <Button
              label={w.payment.online}
              disabled={busy}
              onPress={() =>
                void run(async () => {
                  setNotPaid(false);
                  setNotPaid(!(await payment.car(id, w.payment.title(formatINR(v.price_paise)))));
                })
              }
            />
          )}
          {notPaid && <Banner tone="warn">{t.common.notPaid}</Banner>}
        </Card>
      )}

      {v.status === 'paid' && (
        <Card tone="go">
          <Text style={styles.h2}>{w.delivery.title}</Text>
          <Text style={styles.text}>
            {v.delivery ? [`${v.delivery.mode === 'doorstep' ? w.delivery.doorstep : w.delivery.hub}${v.delivery.slot_at ? ` ${w.delivery.at(dateTime(v.delivery.slot_at, t))}` : ''}`, v.delivery.address].filter(Boolean).join(', ') : w.delivery.arranging}
          </Text>
        </Card>
      )}

      {v.status === 'completed' && (
        <Card tone="go">
          <Text style={styles.h2}>✓ {w.completed.title}</Text>
          {v.documents_handed.length > 0 && (
            <Text style={styles.text}>
              {w.completed.handed}: {v.documents_handed.map((d) => named(w.completed.documents, d)).join(', ')}
            </Text>
          )}
          <Text style={styles.text}>{v.rto_transfer_id ? w.completed.rtoStarted : w.completed.rtoSoon}</Text>
        </Card>
      )}

      <Card style={{ gap: 14 }}>
        <Text style={styles.h2}>{w.progress}</Text>
        {v.steps.map((step, i) => {
          const done = step.state === 'done';
          const here = step.state === 'current';
          return (
            <View key={step.key} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
              <View style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: done || here ? colors.green : colors.line, backgroundColor: done ? colors.green : colors.white }}>
                <Text style={{ fontWeight: '800', fontSize: 16, color: done ? colors.white : here ? colors.greenDark : colors.muted }}>{done ? '✓' : i + 1}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={done || here ? styles.bold : [styles.text, { color: colors.muted }]}>
                  {w.steps[step.key] ?? step.label} ({done ? w.done : here ? w.now : w.later})
                </Text>
                {!done && HOURS[step.key] && <Text style={styles.muted}>{w.within(HOURS[step.key]!)}</Text>}
              </View>
            </View>
          );
        })}
      </Card>
    </Screen>
  );
}
