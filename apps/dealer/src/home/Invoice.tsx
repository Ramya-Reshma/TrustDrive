import type { InvoiceView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { day } from '@trust-drive/partners-kit/format';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { api } from '../shared/api';
import { CallLink } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { Banner, Button, Card, colors, Line, Loading, Screen, styles } from '../shared/ui';

function Status({ invoice }: { invoice: InvoiceView }) {
  const { t } = useLang();
  const s = invoice.status === 'paid' || invoice.status === 'cancelled' ? invoice.status : invoice.overdue ? 'overdue' : 'due';
  return <Text style={[styles.bold, { color: { paid: colors.greenDark, cancelled: colors.muted, overdue: colors.red, due: colors.amber }[s] }]}>{t.kit.invoices.status[s]}</Text>;
}

export function InvoiceCard({ invoice: i }: { invoice: InvoiceView }) {
  const { t } = useLang();
  const nav = useNav();
  const x = t.kit.invoices;
  return (
    <Pressable accessibilityRole="button" onPress={() => nav.open({ screen: 'invoice', id: i.id })}>
      <Card style={{ gap: 4 }}>
        <View style={styles.between}>
          <Text style={[styles.bold, { flexShrink: 1 }]}>{[x.kinds[i.kind], i.vehicle?.registration].filter(Boolean).join(' · ')}</Text>
          <Text style={[styles.bold, { marginLeft: 'auto' }]}>{formatINR(i.status === 'issued' ? i.balance_paise : i.amount_paise)}</Text>
        </View>
        <Text style={styles.muted}>
          {i.invoice_number} · {i.status === 'paid' && i.paid_at ? x.paidOn(day(i.paid_at, t)) : x.dueOn(day(i.due_at, t))}
        </Text>
        <Status invoice={i} />
      </Card>
    </Pressable>
  );
}

export function Invoice({ id }: { id: string }) {
  const { t, error } = useLang();
  const nav = useNav();
  const [i, setI] = useState<InvoiceView | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const x = t.kit.invoices;
  const load = useCallback(async () => {
    try {
      setI((await api<{ data: InvoiceView }>(`/me/invoices/${id}`)).data);
      setFailed(null);
    } catch (e) {
      setFailed(e);
    }
  }, [id]);
  useEffect(() => void load(), [load]);

  return (
    <Screen onRefresh={load} onBack={nav.back}>
      {failed !== null && (
        <>
          <Banner tone="error">{error(failed)}</Banner>
          <Button label={t.app.retry} variant="secondary" onPress={() => void load()} />
        </>
      )}
      {!i && failed === null && <Loading />}
      {i && (
        <>
          <View>
            <Text style={styles.title}>{x.heading}</Text>
            <Text style={{ fontSize: 34, fontWeight: '800', color: colors.ink }}>{formatINR(i.balance_paise)}</Text>
            <Status invoice={i} />
          </View>
          <Card>
            <Text style={styles.bold}>{i.invoice_number}</Text>
            <Text style={styles.muted}>{x.company}</Text>
            <Line label={x.billTo} value={i.bill_to.name} />
            <Line label={x.issued} value={day(i.issued_at, t)} />
            <Line label={x.due} value={day(i.due_at, t)} />
            {i.paid_at && <Line label={x.paid} value={day(i.paid_at, t)} />}
          </Card>
          <Card>
            <Text style={styles.bold}>{x.kinds[i.kind]}</Text>
            <Text style={styles.text}>{i.description}</Text>
            {i.vehicle && <Text style={styles.muted}>{[i.vehicle.title, i.vehicle.registration].filter(Boolean).join(' · ')}</Text>}
            <Line label={x.amount} value={formatINR(i.amount_paise)} />
            {i.payments.map((p, n) => (
              <Line key={n} label={`${x.paymentReceived(day(p.at, t))} ${p.reference ?? ''}`} value={`−${formatINR(p.amount_paise)}`} />
            ))}
            <Line label={x.balanceDue} value={formatINR(i.balance_paise)} strong />
          </Card>
          {i.status === 'issued' && (
            <Card tone="urgent">
              <Text style={styles.text}>{x.howToPayBefore}</Text>
              <Text selectable style={styles.price}>
                {i.invoice_number}
              </Text>
              <Text style={styles.text}>{x.howToPayAfter}</Text>
              {i.overdue && i.kind !== 'seller_fee' && <Text style={styles.bold}>{x.paused}</Text>}
            </Card>
          )}
          <Text style={styles.muted}>{i.tax_note}</Text>
        </>
      )}
      <CallLink />
    </Screen>
  );
}
