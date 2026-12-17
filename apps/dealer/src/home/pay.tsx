import type { TopUpOrderView } from '@trust-drive/contracts';
import { randomUUID } from 'expo-crypto';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Linking, Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { api } from '../shared/api';
import { useLang } from '../shared/i18n';
import { colors } from '../shared/ui';

interface Paid {
  razorpay_payment_id: string;
  razorpay_signature: string;
}
interface Pay {
  deposit: (amountPaise: number, description: string) => Promise<boolean>;
  car: (resultId: string, description: string) => Promise<boolean>;
}
const PayContext = createContext<Pay | null>(null);
export function usePay(): Pay {
  const v = useContext(PayContext);
  if (!v) throw new Error('usePay needs PayProvider');
  return v;
}

/** The gateway's own window on a blank page. Amounts and the signature are checked by the server, not here. */
function checkoutPage(order: TopUpOrderView, description: string): string {
  const options = JSON.stringify({
    key: order.key_id,
    order_id: order.provider_order_id,
    amount: order.amount_paise,
    currency: 'INR',
    name: 'Trust Drive',
    description,
    theme: { color: '#17832c' },
    webview_intent: true, // UPI apps open with their own link
  }).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
  var tell = function (m) { window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  if (!window.Razorpay) tell({ failed: true });
  else {
    var o = ${options};
    o.handler = function (r) { tell({ paid: { razorpay_payment_id: r.razorpay_payment_id, razorpay_signature: r.razorpay_signature } }); };
    o.modal = { ondismiss: function () { tell({ closed: true }); } };
    new Razorpay(o).open();
  }
</script></body></html>`;
}

/** "intent://pay?...#Intent;scheme=upi;package=...;end" is Android's way to write "upi://pay?...". */
function appLink(url: string): string {
  if (!url.startsWith('intent://')) return url;
  const scheme = url.match(/[;#]scheme=([^;]+)/)?.[1] ?? 'upi';
  return `${scheme}://${url.slice('intent://'.length).split('#Intent')[0]}`;
}

type Open = { order: TopUpOrderView; description: string; done: (paid: Paid | null) => void; fail: (e: Error) => void };

/** Pays an order: the real payment window, or straight away on the simulated gateway (development). */
export function PayProvider({ children }: { children: ReactNode }) {
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState<Open | null>(null);
  const current = useRef<Open | null>(null);
  current.current = open;

  const settle = useCallback((paid: Paid | null, failed?: Error) => {
    const o = current.current;
    if (!o) return;
    current.current = null;
    setOpen(null);
    if (failed) o.fail(failed);
    else o.done(paid);
  }, []);

  const value = useMemo<Pay>(() => {
    /** `path` is the order's address; it has /confirm and /simulate below it. False: the window was closed unpaid. */
    const pay = async (order: TopUpOrderView, path: string, description: string): Promise<boolean> => {
      if (order.provider === 'simulated') {
        await api(`${path}/simulate`, { method: 'POST' });
        return true;
      }
      const paid = await new Promise<Paid | null>((done, fail) => setOpen({ order, description, done, fail }));
      if (!paid) return false;
      await api(`${path}/confirm`, { method: 'POST', json: paid });
      return true;
    };
    return {
      deposit: async (amountPaise, description) => {
        const order = (await api<{ data: TopUpOrderView }>('/dealer/wallet/top-up', { method: 'POST', json: { amount_paise: amountPaise }, idempotencyKey: randomUUID() })).data;
        return pay(order, `/dealer/wallet/top-up/${order.topup_id}`, description);
      },
      car: async (resultId, description) => {
        const order = (await api<{ data: TopUpOrderView }>(`/dealer/results/${resultId}/pay`, { method: 'POST' })).data;
        return pay(order, `/dealer/results/${resultId}/pay`, description);
      },
    };
  }, []);

  const askToStop = () =>
    Alert.alert(t.app.stopPaying, t.app.stopPayingBody, [
      { text: t.app.keepPaying, style: 'cancel' },
      { text: t.app.stop, style: 'destructive', onPress: () => settle(null) },
    ]);

  return (
    <PayContext.Provider value={value}>
      {children}
      <Modal visible={!!open} animationType="slide" onRequestClose={askToStop}>
        <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: colors.white }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: colors.line }}>
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>{t.app.payment}</Text>
            <Pressable accessibilityRole="button" onPress={askToStop} style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 8 }}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: colors.greenDark }}>{t.app.closePayment}</Text>
            </Pressable>
          </View>
          {open && (
            <WebView
              source={{ html: checkoutPage(open.order, open.description), baseUrl: 'https://checkout.razorpay.com' }}
              originWhitelist={['*']}
              setSupportMultipleWindows={false}
              onShouldStartLoadWithRequest={({ url }) => {
                if (/^(https:|about:|data:|blob:)/.test(url)) return true;
                Linking.openURL(appLink(url)).catch(() => undefined); // that UPI app is not on the phone: the window stays open
                return false;
              }}
              onMessage={(e) => {
                let m: { paid?: Paid; closed?: boolean; failed?: boolean };
                try {
                  m = JSON.parse(e.nativeEvent.data);
                } catch {
                  return;
                }
                if (m.paid?.razorpay_payment_id && m.paid.razorpay_signature) settle(m.paid);
                else if (m.closed) settle(null);
                else if (m.failed) settle(null, new Error('checkout'));
              }}
              onError={() => settle(null, new Error('checkout'))}
            />
          )}
        </View>
      </Modal>
    </PayContext.Provider>
  );
}
