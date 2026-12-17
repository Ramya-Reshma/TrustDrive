import type { WalletStatementView, WalletView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { dateTime } from '@trust-drive/partners-kit/format';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { api } from '../shared/api';
import { CallLink, digits, Manager } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useBack } from '../shared/nav';
import { usePay } from './pay';
import { Banner, Button, Card, Chip, colors, Field, Input, Line, Loading, Screen, styles } from '../shared/ui';

const QUICK = [10_000, 25_000, 50_000];
const LEAST = 1000;
type Done = 'added' | 'unpaid' | 'refund';

type Tab = 'deposit' | 'withdraw';
type Way = 'online' | 'bank';

/** A row that opens to show one way of adding money. */
function WayRow({ label, open, onPress, children }: { label: string; open: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <Card style={{ paddingVertical: 4 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onPress} style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text style={[styles.h2, { flex: 1 }]}>{label}</Text>
        <Text style={{ fontSize: 18, color: colors.greenDark }}>{open ? '▴' : '▾'}</Text>
      </Pressable>
      {open && <View style={{ gap: 14, paddingBottom: 12 }}>{children}</View>}
    </Card>
  );
}

/** The refundable deposit, in two tabs: adding to it (with every change behind a link), and asking for it back. */
export function Money() {
  const { t, error } = useLang();
  const pay = usePay();
  const [w, setW] = useState<WalletView | null>(null);
  const [statement, setStatement] = useState<WalletStatementView | null>(null);
  const [amount, setAmount] = useState('');
  const [failed, setFailed] = useState<unknown>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('deposit');
  const [way, setWay] = useState<Way | null>(null);
  const [showStatement, setShowStatement] = useState(false);
  useBack(() => {
    if (!showStatement) return false;
    setShowStatement(false);
    return true;
  });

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
  const waiting = w.topups.filter((x) => x.status === 'created');
  const refunding = w.refund && (w.refund.status === 'requested' || w.refund.status === 'approved') ? w.refund : null;
  const message = done && <Banner tone={done === 'unpaid' ? 'warn' : 'info'}>{done === 'added' ? m.add.done : done === 'unpaid' ? t.common.notPaid : m.refund.asked}</Banner>;
  const toggle = (next: Way) => setWay((cur) => (cur === next ? null : next));

  if (showStatement)
    return (
      <Screen onRefresh={reload} onBack={() => setShowStatement(false)}>
        <Text style={styles.title}>{m.statement.title}</Text>
        {problem}
        <Card>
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
        <CallLink />
      </Screen>
    );

  return (
    <Screen onRefresh={reload}>
      <Text style={styles.title}>{m.title}</Text>
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.line, padding: 4 }}>
        {(['deposit', 'withdraw'] as const).map((key) => (
          <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: tab === key }} onPress={() => setTab(key)} style={{ flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: tab === key ? colors.greenLight : colors.white }}>
            <Text style={{ fontSize: 17, fontWeight: '700', textAlign: 'center', color: tab === key ? colors.greenDark : colors.muted }}>{key === 'deposit' ? m.depositTab : m.withdrawTab}</Text>
          </Pressable>
        ))}
      </View>

      {tab === 'deposit' ? (
        <>
          <Card style={{ gap: 14 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12 }}>
              <View style={{ flexShrink: 1 }}>
                <Text style={styles.muted}>{m.deposit}</Text>
                <Text style={{ fontSize: 32, fontWeight: '800', color: colors.greenDark }}>{formatINR(w.deposit_held_paise)}</Text>
              </View>
              <View style={{ marginLeft: 'auto', alignItems: 'flex-end', gap: 8 }}>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={styles.muted}>{m.limit}</Text>
                  <Text style={styles.bold}>{formatINR(w.buying_limit_paise)}</Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={styles.muted}>{m.freeToBid}</Text>
                  <Text style={styles.bold}>{formatINR(w.available_paise)}</Text>
                </View>
              </View>
            </View>
            <Pressable accessibilityRole="button" onPress={() => setShowStatement(true)} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center', borderTopWidth: 1, borderTopColor: colors.line }}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: colors.greenDark }}>{m.seeStatement} ›</Text>
            </Pressable>
          </Card>
          {w.deposit_held_paise < w.deposit_required_paise && <Banner tone="error">{m.low(formatINR(w.deposit_required_paise))}</Banner>}
          {waiting.length > 0 && (
            <Card tone="urgent">
              <Text style={styles.bold}>{m.waiting}</Text>
              {waiting.map((x) => (
                <Line key={x.id} label={x.topup_number} value={formatINR(x.amount_paise)} />
              ))}
            </Card>
          )}

          <Text style={styles.h2}>{m.add.title}</Text>
          {message}
          {problem}
          <WayRow label={m.online} open={way === 'online'} onPress={() => toggle('online')}>
            <View style={styles.row}>
              {QUICK.map((rupees) => (
                <Chip key={rupees} label={formatINR(rupees * 100)} selected={amount === String(rupees)} onPress={() => setAmount(String(rupees))} />
              ))}
            </View>
            <Field label={m.add.amount} hint={m.add.hint(w.multiplier)} error={amount && Number(amount) < LEAST ? m.add.least : null}>
              <Input keyboardType="number-pad" value={amount} onChangeText={(v) => setAmount(digits(v))} />
            </Field>
            <Button label={amount ? m.add.button(formatINR(Number(amount) * 100)) : m.add.empty} disabled={busy || Number(amount) < LEAST} onPress={() => void run(async () => ((await pay.deposit(Number(amount) * 100, m.deposit)) ? 'added' : 'unpaid'))} />
          </WayRow>
          <WayRow label={m.byBank} open={way === 'bank'} onPress={() => toggle('bank')}>
            <Text style={styles.text}>{m.bankSteps}</Text>
            <CallLink />
          </WayRow>
        </>
      ) : (
        <>
          {message}
          {problem}
          <Card style={{ gap: 14 }}>
            <View>
              <Text style={styles.muted}>{m.canTakeBack}</Text>
              <Text style={{ fontSize: 32, fontWeight: '800', color: colors.ink }}>{formatINR(w.refund_blocked_reason || refunding ? 0 : w.deposit_held_paise)}</Text>
            </View>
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
        </>
      )}
      <Manager kam={w.kam} />
      <CallLink />
    </Screen>
  );
}
