import type { WalletStatementView, WalletView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { dateTime } from '@trust-drive/partners-kit/format';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { api } from '../shared/api';
import { CallLink, digits, Manager } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { usePay } from './pay';
import { Banner, Button, Card, Chip, colors, Field, Input, Line, Loading, Screen, styles } from '../shared/ui';

const QUICK = [10_000, 25_000, 50_000];
const LEAST = 1000;
type Done = 'added' | 'unpaid' | 'refund';

/** The refundable deposit: how much, what it lets you buy, adding to it, every change, and asking for it back. */
export function Money() {
  const { t, error } = useLang();
  const pay = usePay();
  const [w, setW] = useState<WalletView | null>(null);
  const [statement, setStatement] = useState<WalletStatementView | null>(null);
  const [amount, setAmount] = useState('');
  const [failed, setFailed] = useState<unknown>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const wallet = (await api<{ data: WalletView }>('/dealer/wallet')).data;
    setW(wallet);
    // Start at what is still needed for the deposit (the amount differs by how the dealer joined).
    setAmount((cur) => cur || String(Math.max(wallet.deposit_required_paise - wallet.deposit_held_paise, 0) / 100 || wallet.deposit_required_paise / 100));
    setStatement((await api<{ data: WalletStatementView }>('/dealer/wallet/statement')).data);
  }, []);
  const reload = useCallback(
    () =>
      load().then(
        () => setFailed(null),
        (e) => setFailed(e),
      ),
    [load],
  );
  useEffect(() => void reload(), [reload]);

  async function run(fn: () => Promise<Done>) {
    setBusy(true);
    setFailed(null);
    setDone(null);
    try {
      setDone(await fn());
      await load();
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(false);
    }
  }

  const m = t.wallet;
  const problem = failed !== null && <Banner tone="error">{error(failed)}</Banner>;
  if (!w)
    return (
      <Screen onRefresh={reload}>
        <Text style={styles.title}>{m.title}</Text>
        {problem || <Loading />}
        {failed !== null && <Button label={t.app.retry} variant="secondary" onPress={() => void reload()} />}
        <CallLink />
      </Screen>
    );
  const used = w.buying_limit_paise ? Math.min(100, Math.round((w.exposure_paise / w.buying_limit_paise) * 100)) : 0;
  const waiting = w.topups.filter((x) => x.status === 'created');
  const refunding = w.refund && (w.refund.status === 'requested' || w.refund.status === 'approved') ? w.refund : null;

  return (
    <Screen onRefresh={reload}>
      <Text style={styles.title}>{m.title}</Text>
      <Card tone="go">
        <Text style={styles.text}>{m.deposit}</Text>
        <Text style={{ fontSize: 36, fontWeight: '800', color: colors.ink }}>{formatINR(w.deposit_held_paise)}</Text>
        <View style={{ backgroundColor: colors.white, borderRadius: 14, padding: 12, gap: 6 }}>
          <Line label={m.limit} value={formatINR(w.buying_limit_paise)} strong />
          <Text style={styles.muted}>{m.limitFrom(w.multiplier)}</Text>
          <View accessible accessibilityRole="progressbar" accessibilityLabel={m.usedBar} accessibilityValue={{ min: 0, max: 100, now: used }} style={{ height: 12, borderRadius: 6, backgroundColor: colors.line, overflow: 'hidden' }}>
            <View style={{ height: 12, width: `${used}%`, backgroundColor: colors.green }} />
          </View>
          <View style={styles.between}>
            <Text style={styles.muted}>{m.inUse(formatINR(w.exposure_paise))}</Text>
            <Text style={styles.bold}>{m.free(formatINR(w.available_paise))}</Text>
          </View>
          <Text style={styles.muted}>{m.counts(w.open_bids, w.open_awards)}</Text>
        </View>
        {w.deposit_held_paise < w.deposit_required_paise && <Banner tone="error">{m.low(formatINR(w.deposit_required_paise))}</Banner>}
      </Card>

      <Card style={{ gap: 14 }}>
        <Text style={styles.h2}>{m.add.title}</Text>
        <View style={styles.row}>
          {QUICK.map((rupees) => (
            <Chip key={rupees} label={formatINR(rupees * 100)} selected={amount === String(rupees)} onPress={() => setAmount(String(rupees))} />
          ))}
        </View>
        <Field label={m.add.amount} hint={m.add.hint(w.multiplier)} error={amount && Number(amount) < LEAST ? m.add.least : null}>
          <Input keyboardType="number-pad" value={amount} onChangeText={(v) => setAmount(digits(v))} />
        </Field>
        <Button label={amount ? m.add.button(formatINR(Number(amount) * 100)) : m.add.empty} disabled={busy || Number(amount) < LEAST} onPress={() => void run(async () => ((await pay.deposit(Number(amount) * 100, m.deposit)) ? 'added' : 'unpaid'))} />
        {done && <Banner tone={done === 'unpaid' ? 'warn' : 'info'}>{done === 'added' ? m.add.done : done === 'unpaid' ? t.common.notPaid : m.refund.asked}</Banner>}
        {problem}
        <Text style={styles.muted}>{m.add.bank}</Text>
      </Card>

      {waiting.length > 0 && (
        <Card>
          <Text style={styles.bold}>{m.waiting}</Text>
          {waiting.map((x) => (
            <Line key={x.id} label={x.topup_number} value={formatINR(x.amount_paise)} />
          ))}
        </Card>
      )}

      <Card>
        <Text style={styles.h2}>{m.statement.title}</Text>
        {!statement ? failed === null && <Loading /> : statement.entries.length === 0 && <Text style={styles.muted}>{m.statement.empty}</Text>}
        {statement?.entries.map((e) => (
          <View key={e.id} style={[styles.between, { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 10 }]}>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 130 }}>
              <Text style={styles.bold}>{m.statement.kinds[e.kind]}</Text>
              <Text style={styles.muted}>{dateTime(e.at, t)}</Text>
              {(e.car ?? e.reference) && <Text style={styles.muted}>{e.car ?? e.reference}</Text>}
            </View>
            <View style={{ marginLeft: 'auto', alignItems: 'flex-end' }}>
              <Text style={[styles.bold, { color: e.amount_paise < 0 ? colors.red : colors.greenDark }]}>
                {e.amount_paise < 0 ? '−' : '+'}
                {formatINR(Math.abs(e.amount_paise))}
              </Text>
              <Text style={styles.muted}>{m.statement.balance(formatINR(e.balance_paise))}</Text>
            </View>
          </View>
        ))}
      </Card>

      <Card>
        <Text style={styles.h2}>{m.refund.title}</Text>
        {refunding ? (
          <Banner>{(refunding.status === 'requested' ? m.refund.requested : m.refund.approved)(refunding.refund_number, formatINR(refunding.amount_paise))}</Banner>
        ) : (
          <>
            <Text style={styles.text}>{m.refund.body}</Text>
            {w.refund_blocked_reason && <Banner>{m.refund.blocked(w.open_bids, w.open_awards, w.unpaid_invoices)}</Banner>}
            <Button
              label={m.refund.button}
              variant="secondary"
              disabled={busy || !!w.refund_blocked_reason || w.deposit_held_paise <= 0}
              onPress={() =>
                void run(async () => {
                  await api('/dealer/wallet/refund-request', { method: 'POST', json: {}, idempotencyKey: randomUUID() });
                  return 'refund';
                })
              }
            />
          </>
        )}
      </Card>
      <Manager kam={w.kam} />
      <CallLink />
    </Screen>
  );
}
