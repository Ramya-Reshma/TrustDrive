import * as Location from 'expo-location';
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { api, errorText } from './api';
import { PhotoSlot, type Uploaded } from './PhotoSlot';
import type { City, OnboardingStep, OnboardingView } from './types';
import { Banner, Button, Chip, colors, rupees, styles } from './ui';

const TITLES: Record<OnboardingStep, string> = {
  business: 'Business information',
  photos: 'Owner & dealership photo',
  kyc: 'Personal documents',
  deposit: 'Security deposit',
  documents: 'Business documents',
};

/**
 * The five onboarding steps as an accordion (one open at a time). Each step saves on "Next" and
 * opens the next one that is not done. When all are done the dealer signs the agreement.
 */
export function Onboarding({ view, onChange, onSign }: { view: OnboardingView; onChange: (v: OnboardingView) => void; onSign: () => void }) {
  const firstOpen = view.steps.find((s) => !s.done)?.step ?? null;
  const [open, setOpen] = useState<OnboardingStep | null>(firstOpen);

  function saved(v: OnboardingView) {
    onChange(v);
    setOpen(v.steps.find((s) => !s.done)?.step ?? null);
  }

  const allDone = view.steps.every((s) => s.done);
  return (
    <View style={{ gap: 12 }}>
      <Text style={styles.title}>Hi {view.first_name}, let's get you started</Text>
      <Text style={styles.muted}>Complete these steps to start buying cars at Trust Drive auctions.</Text>
      {view.steps.map((s, i) => (
        <Section key={s.step} index={i + 1} title={TITLES[s.step]} done={s.done} deferred={s.deferred} open={open === s.step} onToggle={() => setOpen(open === s.step ? null : s.step)}>
          {s.step === 'business' && <BusinessStep view={view} onSaved={saved} />}
          {s.step === 'photos' && <PhotosStep onSaved={saved} />}
          {s.step === 'kyc' && <KycStep onSaved={saved} />}
          {s.step === 'deposit' && <DepositStep view={view} onSaved={saved} />}
          {s.step === 'documents' && <DocumentsStep onSaved={saved} />}
        </Section>
      ))}
      {allDone && !view.agreement.signed && (
        <View style={{ gap: 8 }}>
          <Banner>All steps done. Last step: read and sign the dealer agreement with Aadhaar eSign (keep your Aadhaar-linked mobile handy for the OTP).</Banner>
          <Button label="Review & sign the agreement" onPress={onSign} />
        </View>
      )}
    </View>
  );
}

function Section({ index, title, done, deferred, open, onToggle, children }: { index: number; title: string; done: boolean; deferred?: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <View style={[styles.card, { padding: 0 }]}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onToggle} style={{ flexDirection: 'row', alignItems: 'center', padding: 16, gap: 8 }}>
        {done ? <Text style={{ color: colors.green, fontSize: 18, fontWeight: '900' }}>✓✓</Text> : <Text style={{ color: colors.muted, fontSize: 15, fontWeight: '700' }}>{index}/5</Text>}
        <Text style={{ flex: 1, fontSize: 18, fontWeight: '700', color: colors.ink }}>{title}</Text>
        {deferred && <Text style={{ color: colors.amber, fontSize: 12, fontWeight: '700' }}>PAY LATER</Text>}
        <Text style={{ fontSize: 18, color: colors.ink }}>{open ? '⌃' : '⌄'}</Text>
      </Pressable>
      {open && <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 12 }}>{children}</View>}
    </View>
  );
}

function useSave(onSaved: (v: OnboardingView) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(path: string, json?: unknown) {
    setBusy(true);
    setError(null);
    try {
      onSaved((await api<{ data: OnboardingView }>(path, { method: 'POST', json })).data);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

// ---------------------------------------------------------------- 1. business information
function BusinessStep({ view, onSaved }: { view: OnboardingView; onSaved: (v: OnboardingView) => void }) {
  const [cities, setCities] = useState<City[]>([]);
  const [name, setName] = useState(view.business?.business_name ?? '');
  const [gstin, setGstin] = useState(view.business?.gstin ?? '');
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState('');
  const [ops, setOps] = useState<string[]>(view.business?.operating_city_slugs ?? []);
  const { busy, error, save } = useSave(onSaved);

  useEffect(() => {
    void api<{ data: City[] }>('/public/cities').then((r) => {
      setCities(r.data);
      if (!ops.length) {
        const home = r.data.find((c) => c.name === view.city);
        if (home) setOps([home.slug]);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const gstOk = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(gstin.trim().toUpperCase());
  const ok = name.trim().length >= 3 && gstOk && address.trim().length >= 10 && /^[1-9][0-9]{5}$/.test(pin) && ops.length > 0;
  return (
    <>
      <Field label="Business name">
        <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="As on your GST certificate" />
      </Field>
      <Field label="GSTIN" hint={gstin && !gstOk ? 'Enter a valid 15-character GSTIN' : undefined}>
        <TextInput style={styles.input} value={gstin} onChangeText={(v) => setGstin(v.toUpperCase())} autoCapitalize="characters" maxLength={15} placeholder="29ABCDE1234F1Z5" />
      </Field>
      <Field label="Business address">
        <TextInput style={[styles.input, { minHeight: 72, textAlignVertical: 'top', paddingTop: 10 }]} multiline value={address} onChangeText={setAddress} placeholder="Shop number, street, area" />
      </Field>
      <Field label="PIN code">
        <TextInput style={styles.input} value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, ''))} keyboardType="number-pad" maxLength={6} placeholder="560001" />
      </Field>
      <Field label="Cities you buy in">
        <View style={styles.row}>
          {cities.map((c) => (
            <Chip key={c.slug} label={c.name} selected={ops.includes(c.slug)} onPress={() => setOps(ops.includes(c.slug) ? ops.filter((s) => s !== c.slug) : [...ops, c.slug])} />
          ))}
        </View>
      </Field>
      {error && <Banner tone="error">{error}</Banner>}
      <Button label={busy ? 'Saving…' : 'Next'} disabled={busy || !ok} onPress={() => save('/dealer/onboarding/business', { business_name: name.trim(), gstin: gstin.trim().toUpperCase(), address: address.trim(), pincode: pin, operating_city_slugs: ops })} />
    </>
  );
}

// ---------------------------------------------------------------- 2. owner selfie + place of business (with location)
function PhotosStep({ onSaved }: { onSaved: (v: OnboardingView) => void }) {
  const [selfie, setSelfie] = useState<Uploaded | null>(null);
  const [shop, setShop] = useState<Uploaded | null>(null);
  const [where, setWhere] = useState<{ lat: number; lng: number; accuracy_m?: number } | null>(null);
  const [locError, setLocError] = useState<string | null>(null);
  const { busy, error, save } = useSave(onSaved);

  async function locate() {
    setLocError(null);
    const perm = await Location.requestForegroundPermissionsAsync();
    if (!perm.granted) {
      setLocError('Allow location access so we can verify your place of business.');
      return;
    }
    try {
      const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setWhere({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy ?? undefined });
    } catch {
      const last = await Location.getLastKnownPositionAsync();
      if (last) setWhere({ lat: last.coords.latitude, lng: last.coords.longitude, accuracy_m: last.coords.accuracy ?? undefined });
      else setLocError('Could not read your location. Turn on location and try again.');
    }
  }

  return (
    <>
      <Text style={styles.muted}>Take a selfie of the owner and a photo of the front of your shop. We record where the shop photo is taken.</Text>
      <View style={[styles.row, { alignItems: 'flex-start' }]}>
        <PhotoSlot label="Owner's selfie" title="Owner's selfie" guide="oval" value={selfie} onChange={setSelfie} />
        <PhotoSlot label="Place of business" title="Place of business" guide="box" value={shop} onChange={setShop} onCapturedUri={() => void locate()} />
      </View>
      {where && <Text style={styles.muted}>📍 Location recorded{where.accuracy_m ? ` (±${Math.round(where.accuracy_m)} m)` : ''}</Text>}
      {locError && (
        <View style={{ gap: 6 }}>
          <Banner tone="warn">{locError}</Banner>
          <Button label="Try location again" variant="secondary" onPress={() => void locate()} />
        </View>
      )}
      {error && <Banner tone="error">{error}</Banner>}
      <Button
        label={busy ? 'Saving…' : 'Next'}
        disabled={busy || !selfie || !shop || !where}
        onPress={() => save('/dealer/onboarding/photos', { owner_selfie_media_id: selfie!.mediaId, shop_photo_media_id: shop!.mediaId, ...where! })}
      />
    </>
  );
}

// ---------------------------------------------------------------- 3. Aadhaar + PAN
function KycStep({ onSaved }: { onSaved: (v: OnboardingView) => void }) {
  const [front, setFront] = useState<Uploaded | null>(null);
  const [back, setBack] = useState<Uploaded | null>(null);
  const [pan, setPan] = useState<Uploaded | null>(null);
  const [panNo, setPanNo] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const panOk = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNo);
  return (
    <>
      <Text style={styles.muted}>Keep your Aadhaar-registered mobile number handy for signing the agreement.</Text>
      <View style={[styles.row, { alignItems: 'flex-start' }]}>
        <PhotoSlot label="Aadhaar front" title="Aadhaar front" guide="card" value={front} onChange={setFront} allowGallery />
        <PhotoSlot label="Aadhaar back" title="Aadhaar back" guide="card" value={back} onChange={setBack} allowGallery />
      </View>
      <View style={[styles.row, { alignItems: 'flex-start' }]}>
        <PhotoSlot label="PAN card" title="PAN card" guide="card" value={pan} onChange={setPan} allowGallery />
        <View style={{ flex: 1, minWidth: 140 }} />
      </View>
      <Field label="PAN number" hint={panNo && !panOk ? 'Enter a valid 10-character PAN' : undefined}>
        <TextInput style={styles.input} value={panNo} onChangeText={(v) => setPanNo(v.toUpperCase())} autoCapitalize="characters" maxLength={10} placeholder="ABCDE1234F" />
      </Field>
      {error && <Banner tone="error">{error}</Banner>}
      <Button
        label={busy ? 'Saving…' : 'Next'}
        disabled={busy || !front || !back || !pan || !panOk}
        onPress={() => save('/dealer/onboarding/kyc', { aadhaar_front_media_id: front!.mediaId, aadhaar_back_media_id: back!.mediaId, pan_media_id: pan!.mediaId, pan: panNo })}
      />
    </>
  );
}

// ---------------------------------------------------------------- 4. security deposit
export function DepositStep({ view, onSaved }: { view: OnboardingView; onSaved: (v: OnboardingView) => void }) {
  const due = Math.max(0, view.deposit.required_paise - view.deposit.held_paise);
  const { busy, error, save } = useSave(onSaved);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  async function pay() {
    setPaying(true);
    setPayError(null);
    try {
      const order = await api<{ data: { topup_id: string; provider: string } }>('/dealer/wallet/top-up', { method: 'POST', json: { amount_paise: due }, idempotencyKey: `deposit-${view.organisation_id}-${Date.now()}` });
      if (order.data.provider !== 'simulated') {
        Alert.alert('Pay by bank transfer', 'In-app UPI payment is not switched on yet. Pay the deposit by bank transfer; our finance team records it and your wallet updates.');
        return;
      }
      // Development: the simulated gateway captures the payment straight away.
      await api(`/dealer/wallet/top-up/${order.data.topup_id}/simulate`, { method: 'POST' });
      onSaved((await api<{ data: OnboardingView }>('/dealer/onboarding')).data);
    } catch (e) {
      setPayError(errorText(e));
    } finally {
      setPaying(false);
    }
  }

  if (view.deposit.paid) return <Banner>Deposit of {rupees(view.deposit.held_paise)} received. It is added to your wallet for bidding.</Banner>;
  return (
    <>
      <View style={{ alignItems: 'center', gap: 2 }}>
        <Text style={{ fontSize: 40, fontWeight: '800', color: colors.ink }}>{rupees(due)}</Text>
        <Text style={{ color: colors.ink }}>Fully refundable</Text>
      </View>
      <Text style={{ fontSize: 15, color: colors.ink }}>
        Please deposit a <Text style={{ fontWeight: '700' }}>fully refundable amount</Text> of {rupees(due)} to start bidding after your free trial. It is <Text style={{ fontWeight: '700' }}>added to your wallet</Text> and sets your buying limit.
      </Text>
      {(error || payError) && <Banner tone="error">{error ?? payError}</Banner>}
      <Button label={paying ? 'Opening payment…' : 'Pay via UPI'} disabled={paying || busy || due <= 0} onPress={() => void pay()} />
      <Button label={busy ? 'Saving…' : "I'll pay later"} variant="secondary" disabled={busy || paying} onPress={() => save('/dealer/onboarding/deposit/later')} />
    </>
  );
}

// ---------------------------------------------------------------- 5. business documents
function DocumentsStep({ onSaved }: { onSaved: (v: OnboardingView) => void }) {
  const [gst, setGst] = useState<Uploaded | null>(null);
  const [cheque, setCheque] = useState<Uploaded | null>(null);
  const [licence, setLicence] = useState<Uploaded | null>(null);
  const { busy, error, save } = useSave(onSaved);
  return (
    <>
      <View style={[styles.row, { alignItems: 'flex-start' }]}>
        <PhotoSlot label="GST certificate" title="GST certificate" guide="card" value={gst} onChange={setGst} allowGallery />
        <PhotoSlot label="Cancelled cheque" title="Cancelled cheque" guide="card" value={cheque} onChange={setCheque} allowGallery />
      </View>
      <View style={{ gap: 4 }}>
        <Text style={styles.muted}>Trade licence (optional)</Text>
        <View style={[styles.row, { alignItems: 'flex-start' }]}>
          <PhotoSlot label="Trade licence" title="Trade licence" guide="card" value={licence} onChange={setLicence} allowGallery />
          <View style={{ flex: 1, minWidth: 140 }} />
        </View>
      </View>
      {error && <Banner tone="error">{error}</Banner>}
      <Button
        label={busy ? 'Saving…' : 'Next'}
        disabled={busy || !gst || !cheque}
        onPress={() => save('/dealer/onboarding/documents', { gstin_certificate_media_id: gst!.mediaId, cancelled_cheque_media_id: cheque!.mediaId, ...(licence ? { trade_licence_media_id: licence.mediaId } : {}) })}
      />
    </>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.label}>{label}</Text>
      {children}
      {hint && <Text style={{ color: colors.red, fontSize: 12 }}>{hint}</Text>}
    </View>
  );
}
