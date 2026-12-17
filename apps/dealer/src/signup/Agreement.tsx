import type { AgreementMethod, DealerAgreementView, DealerOnboardingView, EsignStartResult } from '@trust-drive/contracts';
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { api } from '../shared/api';
import { digits } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useBack } from '../shared/nav';
import { Banner, Button, Card, Checkbox, colors, Field, Input, Loading, Screen, styles, TextLink } from '../shared/ui';

/**
 * Read the dealer agreement, then sign it with a code sent to the dealer's registered number. If Aadhaar eSign is
 * switched on instead, the number goes to the eSign provider only and is cleared here as soon as it is used.
 */
export function AgreementScreen({ method, onClose, onSigned }: { method: AgreementMethod; onClose: () => void; onSigned: (v: DealerOnboardingView) => void }) {
  const { t, error: say } = useLang();
  const o = t.onboarding;
  const withAadhaar = method === 'aadhaar';
  const [doc, setDoc] = useState<DealerAgreementView | null>(null);
  const [stage, setStage] = useState<'read' | 'ask' | 'code'>('read');
  const [aadhaar, setAadhaar] = useState('');
  const [consent, setConsent] = useState(false);
  const [request, setRequest] = useState<EsignStartResult | null>(null);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);

  const back = () => (stage === 'read' ? onClose() : setStage('read'));
  useBack(() => {
    back();
    return true;
  });

  const load = useCallback(async () => {
    setFailed(null);
    try {
      setDoc((await api<{ data: DealerAgreementView }>('/dealer/onboarding/agreement')).data);
    } catch (e) {
      setFailed(e);
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setFailed(null);
    try {
      await fn();
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(false);
    }
  }
  const send = () =>
    run(async () => {
      setRequest((await api<{ data: EsignStartResult }>('/dealer/onboarding/esign', { method: 'POST', json: { consent: true, ...(withAadhaar ? { aadhaar_or_vid: aadhaar } : {}) } })).data);
      setOtp('');
      setStage('code');
    });
  const verify = () =>
    run(async () => {
      const v = (await api<{ data: DealerOnboardingView }>('/dealer/onboarding/esign/verify', { method: 'POST', json: { request_id: request!.request_id, otp } })).data;
      setAadhaar('');
      onSigned(v);
    });

  const problem = failed !== null && <Banner tone="error">{say(failed)}</Banner>;
  return (
    <Screen onBack={back}>
      <Text style={styles.title}>{o.agreement}</Text>
      <Banner>{stage === 'read' ? o.readStep : o.signStep}</Banner>
      {stage === 'read' ? (
        !doc ? (
          failed !== null ? (
            <>
              {problem}
              <Button label={t.app.retry} variant="secondary" onPress={() => void load()} />
            </>
          ) : (
            <Loading />
          )
        ) : (
          <>
            <Text style={styles.muted}>{o.agreementNote}</Text>
            <Card>
              <Text style={[styles.h2, { textAlign: 'center' }]}>{doc.title}</Text>
              <Text style={[styles.muted, { textAlign: 'center' }]}>{o.version(String(doc.version))}</Text>
              {doc.sections.map((s) => (
                <View key={s.heading} style={{ gap: 4 }}>
                  <Text style={styles.bold}>{s.heading}</Text>
                  {s.body.map((p, i) => (
                    <Text key={i} style={{ color: colors.ink, fontSize: 15, lineHeight: 22 }}>
                      {p}
                    </Text>
                  ))}
                </View>
              ))}
              <View style={{ borderWidth: 1, borderStyle: 'dashed', borderColor: colors.muted, borderRadius: 8, padding: 10, alignSelf: 'flex-start' }}>
                <Text style={styles.bold}>{o.signature}</Text>
                <Text style={styles.muted}>{doc.party.dealer_name}</Text>
              </View>
            </Card>
            <Button label={o.sign} onPress={() => setStage('ask')} />
          </>
        )
      ) : (
        <Card style={{ gap: 14 }}>
          {stage === 'ask' ? (
            <>
              <Checkbox checked={consent} onChange={setConsent} label={withAadhaar ? o.consentAadhaar : o.consent} />
              {withAadhaar && (
                <Field label={o.aadhaarNumber}>
                  <Input value={aadhaar} onChangeText={(v) => setAadhaar(digits(v))} keyboardType="number-pad" maxLength={16} secureTextEntry autoComplete="off" />
                </Field>
              )}
              {problem}
              <Button label={busy ? o.sending : o.sendOtp} disabled={busy || !consent || (withAadhaar && !/^([0-9]{12}|[0-9]{16})$/.test(aadhaar))} onPress={() => void send()} />
            </>
          ) : (
            <>
              <Field label={(withAadhaar ? o.otpAadhaar : o.otp)(request?.sent_to_last4 ?? '')}>
                <Input value={otp} onChangeText={(v) => setOtp(digits(v))} keyboardType="number-pad" maxLength={6} autoComplete="one-time-code" autoFocus style={{ fontSize: 24, letterSpacing: 6, textAlign: 'center' }} />
              </Field>
              {request?.dev_otp && (
                <Banner>
                  {o.devOtp} {request.dev_otp}
                </Banner>
              )}
              {problem}
              <Button label={busy ? t.join.wait : o.verify} disabled={busy || otp.length !== 6} onPress={() => void verify()} />
              <TextLink label={o.resend} onPress={() => setStage('ask')} style={{ textAlign: 'center' }} />
            </>
          )}
        </Card>
      )}
    </Screen>
  );
}
