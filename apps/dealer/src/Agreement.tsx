import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { api, errorText } from './api';
import type { AgreementView, OnboardingView } from './types';
import { Banner, Button, colors, styles } from './ui';

/**
 * Step 1: read the dealer agreement. Step 2: Aadhaar eSign: Aadhaar or Virtual ID with consent,
 * then the OTP sent to the Aadhaar-linked mobile. The Aadhaar number goes to the eSign provider
 * only; Trust Drive keeps its last four digits.
 */
export function AgreementScreen({ onClose, onSigned }: { onClose: () => void; onSigned: (v: OnboardingView) => void }) {
  const [doc, setDoc] = useState<AgreementView | null>(null);
  const [stage, setStage] = useState<'read' | 'aadhaar' | 'otp'>('read');
  const [aadhaar, setAadhaar] = useState('');
  const [show, setShow] = useState(false);
  const [consent, setConsent] = useState(false);
  const [request, setRequest] = useState<{ request_id: string; aadhaar_last4: string; dev_otp?: string } | null>(null);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api<{ data: AgreementView }>('/dealer/onboarding/agreement')
      .then((r) => setDoc(r.data))
      .catch((e) => setError(errorText(e)));
  }, []);

  async function sendOtp() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: { request_id: string; aadhaar_last4: string; dev_otp?: string } }>('/dealer/onboarding/esign', { method: 'POST', json: { aadhaar_or_vid: aadhaar, consent: true } });
      setRequest(r.data);
      setOtp('');
      setStage('otp');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: OnboardingView }>('/dealer/onboarding/esign/verify', { method: 'POST', json: { request_id: request.request_id, otp } });
      setAadhaar('');
      onSigned(r.data);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const aadhaarOk = /^([0-9]{12}|[0-9]{16})$/.test(aadhaar);
  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, paddingTop: 48, backgroundColor: colors.white, borderBottomWidth: 1, borderBottomColor: colors.line }}>
        <Text style={{ flex: 1, fontSize: 20, fontWeight: '800', color: colors.ink }}>✍ Onboarding document</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={12}>
          <Text style={{ fontSize: 24, color: colors.ink }}>✕</Text>
        </Pressable>
      </View>
      <View style={{ backgroundColor: colors.ink, padding: 14 }}>
        <Text style={{ color: colors.white, fontSize: 16, textAlign: 'center' }}>{stage === 'read' ? 'Step 1: Please review and sign the document.' : 'Step 2: Complete your signing.'}</Text>
      </View>

      {stage === 'read' ? (
        <>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 120 }}>
            {!doc ? (
              error ? <Banner tone="error">{error}</Banner> : <ActivityIndicator color={colors.green} />
            ) : (
              <View style={[styles.card, { gap: 10 }]}>
                <Text style={{ fontSize: 17, fontWeight: '800', textAlign: 'center', textDecorationLine: 'underline' }}>{doc.title}</Text>
                <Text style={[styles.muted, { textAlign: 'center' }]}>Version {doc.version}</Text>
                {doc.sections.map((s) => (
                  <View key={s.heading} style={{ gap: 4 }}>
                    <Text style={{ fontWeight: '700', color: colors.ink }}>{s.heading}</Text>
                    {s.body.map((p, i) => (
                      <Text key={i} style={{ color: colors.ink, fontSize: 13, lineHeight: 19 }}>
                        {p}
                      </Text>
                    ))}
                  </View>
                ))}
                <View style={{ borderWidth: 1, borderStyle: 'dashed', borderColor: colors.muted, borderRadius: 8, padding: 8, alignSelf: 'flex-start' }}>
                  <Text style={{ fontWeight: '700' }}>Signature</Text>
                  <Text style={styles.muted}>{doc.party.dealer_name}</Text>
                </View>
              </View>
            )}
          </ScrollView>
          <View style={{ position: 'absolute', left: 16, right: 16, bottom: 24 }}>
            <Button label="Sign with Aadhaar verification" disabled={!doc} onPress={() => setStage('aadhaar')} />
          </View>
        </>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
          <View style={[styles.card, { gap: 12 }]}>
            <Text style={{ fontSize: 15, fontWeight: '700', textAlign: 'center' }}>Aadhaar eSign</Text>
            <Text style={[styles.muted, { textAlign: 'center' }]}>Trust Drive has requested you to digitally sign the dealer agreement.</Text>
            {stage === 'aadhaar' ? (
              <>
                <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: consent }} onPress={() => setConsent(!consent)} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                  <View style={{ width: 22, height: 22, borderWidth: 2, borderColor: consent ? colors.green : colors.muted, backgroundColor: consent ? colors.green : colors.white, borderRadius: 4, alignItems: 'center', justifyContent: 'center' }}>
                    {consent && <Text style={{ color: colors.white, fontWeight: '900' }}>✓</Text>}
                  </View>
                  <Text style={{ flex: 1, fontSize: 13, color: colors.ink }}>
                    I authorise the eSign provider to use my Aadhaar / Virtual ID to authenticate me with UIDAI by OTP, only to electronically sign this agreement. Trust Drive does not store my Aadhaar number.
                  </Text>
                </Pressable>
                <Text style={styles.label}>VID / Aadhaar</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <TextInput
                    style={[styles.input, { flex: 1 }]}
                    value={aadhaar}
                    onChangeText={(v) => setAadhaar(v.replace(/\D/g, ''))}
                    keyboardType="number-pad"
                    maxLength={16}
                    secureTextEntry={!show}
                    placeholder="Enter VID / Aadhaar"
                    autoComplete="off"
                  />
                  <Pressable accessibilityRole="button" accessibilityLabel={show ? 'Hide number' : 'Show number'} onPress={() => setShow(!show)} hitSlop={8}>
                    <Text style={{ fontSize: 20 }}>{show ? '🙈' : '👁'}</Text>
                  </Pressable>
                </View>
                {error && <Banner tone="error">{error}</Banner>}
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <Button label={busy ? 'Sending…' : 'Send OTP'} disabled={busy || !consent || !aadhaarOk} onPress={() => void sendOtp()} style={{ flex: 1 }} />
                  <Button label="Cancel" variant="secondary" onPress={() => setStage('read')} style={{ flex: 1 }} />
                </View>
              </>
            ) : (
              <>
                <Text style={{ color: colors.ink }}>Enter the OTP sent to the mobile number linked to Aadhaar XXXX XXXX {request?.aadhaar_last4}.</Text>
                <TextInput style={styles.input} value={otp} onChangeText={(v) => setOtp(v.replace(/\D/g, ''))} keyboardType="number-pad" maxLength={6} placeholder="6-digit OTP" autoComplete="one-time-code" />
                {request?.dev_otp && <Banner>Development mode: the eSign OTP is {request.dev_otp}</Banner>}
                {error && <Banner tone="error">{error}</Banner>}
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <Button label={busy ? 'Verifying…' : 'Verify OTP'} disabled={busy || otp.length !== 6} onPress={() => void verify()} style={{ flex: 1 }} />
                  <Button label="Resend OTP" variant="secondary" disabled={busy} onPress={() => setStage('aadhaar')} style={{ flex: 1 }} />
                </View>
              </>
            )}
          </View>
          <Text style={[styles.muted, { textAlign: 'center' }]}>Please don't close the app or go back while signing.</Text>
        </ScrollView>
      )}
    </View>
  );
}
