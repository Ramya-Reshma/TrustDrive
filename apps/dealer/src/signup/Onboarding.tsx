import type { DealerOnboardingView, OnboardingStep } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { cleanGstin, GSTIN_EXAMPLE, gstinOk, PAN_EXAMPLE } from '@trust-drive/partners-kit/apply';
import { placeName } from '@trust-drive/partners-kit/format';
import { currentStep, hoursLeft } from '@trust-drive/partners-kit/onboarding';
import * as Location from 'expo-location';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { AgreementScreen } from './Agreement';
import { api, list } from '../shared/api';
import { CallLink, digits, useNow } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { usePay } from '../home/pay';
import { PhotoSlot, type Uploaded } from './PhotoSlot';
import { Banner, Button, Card, Chip, colors, Field, Input, Screen, styles } from '../shared/ui';

type OnSaved = (v: DealerOnboardingView) => void;

/** The five steps to join, then the agreement. Each step saves by itself, so the dealer can stop and come back. */
export function Onboarding({ view, onChange, onRefresh }: { view: DealerOnboardingView; onChange: OnSaved; onRefresh: () => Promise<unknown> }) {
  const { t, error: say } = useLang();
  const o = t.onboarding;
  const nav = useNav();
  const now = useNow(30_000);
  const [open, setOpen] = useState<OnboardingStep | null>(currentStep(view.steps));
  const [signing, setSigning] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);

  function saved(v: DealerOnboardingView) {
    onChange(v);
    setOpen(currentStep(v.steps));
  }
  async function startTrial() {
    setFailed(null);
    try {
      onChange((await api<{ data: DealerOnboardingView }>('/dealer/onboarding/trial', { method: 'POST' })).data);
      nav.open({ screen: 'auctions' });
    } catch (e) {
      setFailed(e);
    }
  }
  const trial = view.trial.active ? (
    <Button variant="secondary" label={`${o.trialLeft(hoursLeft(view.trial.ends_at, now))} · ${o.auctions}`} onPress={() => nav.open({ screen: 'auctions' })} />
  ) : view.trial.available ? (
    <Button variant="secondary" label={o.startTrial(view.trial.hours)} onPress={() => void startTrial()} />
  ) : null;

  if (signing)
    return (
      <AgreementScreen
        method={view.agreement.method}
        onClose={() => setSigning(false)}
        onSigned={(v) => {
          onChange(v);
          setSigning(false);
        }}
      />
    );

  if (view.status !== 'onboarding')
    return (
      <Screen onRefresh={onRefresh}>
        <View style={{ alignItems: 'center', gap: 10, marginTop: 24 }}>
          {view.status !== 'rejected' && <Text style={{ fontSize: 54, color: colors.green, fontWeight: '900' }}>✓</Text>}
          <Text style={[styles.title, { textAlign: 'center' }]}>{view.status === 'active' ? o.active : view.status === 'rejected' ? t.home.rejected.title : o.doneTitle}</Text>
          {view.status !== 'active' && <Text style={[styles.text, { textAlign: 'center' }]}>{view.status === 'rejected' ? o.rejected : o.sent}</Text>}
        </View>
        {failed !== null && <Banner tone="error">{say(failed)}</Banner>}
        {view.status === 'active' ? <Button label={o.auctions} onPress={() => nav.open({ screen: 'auctions' })} /> : trial}
        {!view.deposit.paid && view.status !== 'rejected' && (
          <Card style={{ gap: 14 }}>
            <DepositStep view={view} onSaved={onChange} canWait={false} />
          </Card>
        )}
        <CallLink />
      </Screen>
    );

  return (
    <Screen onRefresh={onRefresh}>
      {trial}
      {failed !== null && <Banner tone="error">{say(failed)}</Banner>}
      <Text style={styles.title}>{o.title(view.first_name)}</Text>
      <Text style={styles.text}>{o.lead}</Text>
      {view.steps.map((s, i) => (
        <Section key={s.step} place={`${i + 1}/${view.steps.length}`} title={o.steps[s.step] ?? s.step} done={s.done} deferred={s.deferred} open={open === s.step} onToggle={() => setOpen(open === s.step ? null : s.step)}>
          {s.step === 'business' && <BusinessStep view={view} onSaved={saved} />}
          {s.step === 'photos' && <PhotosStep onSaved={saved} />}
          {s.step === 'kyc' && <KycStep onSaved={saved} />}
          {s.step === 'deposit' && <DepositStep view={view} onSaved={saved} canWait />}
          {s.step === 'documents' && <DocumentsStep onSaved={saved} />}
        </Section>
      ))}
      {view.steps.every((s) => s.done) && (
        <>
          <Banner>{o.allDone}</Banner>
          <Button label={o.read} onPress={() => setSigning(true)} />
        </>
      )}
      <CallLink />
    </Screen>
  );
}

function Section({ place, title, done, deferred, open, onToggle, children }: { place: string; title: string; done: boolean; deferred?: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  const { t } = useLang();
  return (
    <Card style={{ padding: 0, gap: 0 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onToggle} style={{ flexDirection: 'row', alignItems: 'center', padding: 16, gap: 10, minHeight: 60 }}>
        <Text style={{ color: done ? colors.green : colors.muted, fontSize: done ? 20 : 15, fontWeight: '800' }}>{done ? '✓' : place}</Text>
        <Text style={[styles.h2, { flex: 1 }]}>{title}</Text>
        {deferred && <Text style={{ color: colors.amber, fontSize: 14, fontWeight: '700' }}>{t.onboarding.payLater}</Text>}
        <Text style={{ fontSize: 16, color: colors.ink }}>{open ? '▴' : '▾'}</Text>
      </Pressable>
      {open && <View style={{ padding: 16, gap: 14, borderTopWidth: 1, borderTopColor: colors.line }}>{children}</View>}
    </Card>
  );
}

function useSave(onSaved: OnSaved) {
  const { t, error: say } = useLang();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  async function save(path: string, json?: unknown) {
    setBusy(true);
    setFailed(null);
    try {
      onSaved((await api<{ data: DealerOnboardingView }>(path, { method: 'POST', json })).data);
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(false);
    }
  }
  return { busy, save, problem: failed !== null ? <Banner tone="error">{say(failed)}</Banner> : null, label: busy ? t.onboarding.saving : t.onboarding.next };
}

const photos = { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' } as const;

function BusinessStep({ view, onSaved }: { view: DealerOnboardingView; onSaved: OnSaved }) {
  const { t } = useLang();
  const o = t.onboarding;
  const [cities, setCities] = useState<{ slug: string; name: string }[]>([]);
  const [name, setName] = useState(view.business?.business_name ?? '');
  const [gstin, setGstin] = useState(view.business?.gstin ?? '');
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState('');
  const [ops, setOps] = useState<string[]>(view.business?.operating_city_slugs ?? []);
  const { busy, problem, save, label } = useSave(onSaved);
  useEffect(() => {
    void list<{ slug: string; name: string }>('/public/cities').then((r) => {
      setCities(r);
      setOps((cur) => (cur.length ? cur : r.filter((c) => c.name === view.city).map((c) => c.slug)));
    });
  }, [view.city]);
  const gstOk = gstinOk(gstin);
  const ok = name.trim().length >= 3 && gstOk && address.trim().length >= 10 && /^[1-9][0-9]{5}$/.test(pin) && ops.length > 0;
  return (
    <>
      <Field label={o.businessName} hint={o.businessHint}>
        <Input value={name} onChangeText={setName} />
      </Field>
      <Field label={o.gstin} error={gstin && !gstOk ? o.gstinBad(gstin.length) : null}>
        <Input value={gstin} onChangeText={(v) => setGstin(cleanGstin(v).slice(0, 15))} autoCapitalize="characters" autoCorrect={false} placeholder={GSTIN_EXAMPLE} />
      </Field>
      <Field label={o.address}>
        <Input multiline value={address} onChangeText={setAddress} placeholder={o.addressHint} />
      </Field>
      <Field label={o.pin}>
        <Input value={pin} onChangeText={(v) => setPin(digits(v))} keyboardType="number-pad" maxLength={6} placeholder="560001" />
      </Field>
      <Field label={o.buyCities}>
        <View style={styles.row}>
          {cities.map((c) => (
            <Chip key={c.slug} label={placeName(c.name, t) ?? c.name} selected={ops.includes(c.slug)} onPress={() => setOps(ops.includes(c.slug) ? ops.filter((s) => s !== c.slug) : [...ops, c.slug])} />
          ))}
        </View>
      </Field>
      {problem}
      <Button label={label} disabled={busy || !ok} onPress={() => void save('/dealer/onboarding/business', { business_name: name.trim(), gstin, address: address.trim(), pincode: pin, operating_city_slugs: ops })} />
    </>
  );
}

function PhotosStep({ onSaved }: { onSaved: OnSaved }) {
  const { t } = useLang();
  const o = t.onboarding;
  const [selfie, setSelfie] = useState<Uploaded | null>(null);
  const [shop, setShop] = useState<Uploaded | null>(null);
  const [where, setWhere] = useState<{ lat: number; lng: number; accuracy_m?: number } | null>(null);
  const [noLocation, setNoLocation] = useState(false);
  const { busy, problem, save, label } = useSave(onSaved);

  async function locate() {
    setNoLocation(false);
    try {
      if (!(await Location.requestForegroundPermissionsAsync()).granted) throw new Error('not allowed');
      const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => Location.getLastKnownPositionAsync({ maxAge: 10 * 60_000 }));
      if (!p) throw new Error('no position');
      setWhere({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy ?? undefined });
    } catch {
      setNoLocation(true);
    }
  }

  return (
    <>
      <Text style={styles.text}>{o.photosLead}</Text>
      <View style={photos}>
        <PhotoSlot label={o.selfie} guide="oval" value={selfie} onChange={setSelfie} />
        <PhotoSlot label={o.shopPhoto} guide="box" value={shop} onChange={setShop} onTaken={() => void locate()} />
      </View>
      {where && <Text style={styles.muted}>📍 {o.located(Math.round(where.accuracy_m ?? 0))}</Text>}
      {noLocation && (
        <>
          <Banner tone="warn">{o.noLocation}</Banner>
          <Button label={o.retryLocation} variant="secondary" onPress={() => void locate()} />
        </>
      )}
      {problem}
      <Button label={label} disabled={busy || !selfie || !shop || (!where && !noLocation)} onPress={() => void save('/dealer/onboarding/photos', { owner_selfie_media_id: selfie!.mediaId, shop_photo_media_id: shop!.mediaId, ...(where ?? {}) })} />
    </>
  );
}

function KycStep({ onSaved }: { onSaved: OnSaved }) {
  const { t } = useLang();
  const o = t.onboarding;
  const [front, setFront] = useState<Uploaded | null>(null);
  const [back, setBack] = useState<Uploaded | null>(null);
  const [pan, setPan] = useState<Uploaded | null>(null);
  const [panNo, setPanNo] = useState('');
  const { busy, problem, save, label } = useSave(onSaved);
  const panOk = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNo);
  return (
    <>
      <Text style={styles.text}>{o.kycLead}</Text>
      <View style={photos}>
        <PhotoSlot label={o.aadhaarFront} guide="card" value={front} onChange={setFront} allowGallery />
        <PhotoSlot label={o.aadhaarBack} guide="card" value={back} onChange={setBack} allowGallery />
        <PhotoSlot label={o.pan} guide="card" value={pan} onChange={setPan} allowGallery />
      </View>
      <Field label={o.panNumber} error={panNo && !panOk ? o.panBad : null}>
        <Input value={panNo} onChangeText={(v) => setPanNo(v.toUpperCase().replace(/\s/g, ''))} autoCapitalize="characters" autoCorrect={false} maxLength={10} placeholder={PAN_EXAMPLE} />
      </Field>
      {problem}
      <Button label={label} disabled={busy || !front || !back || !pan || !panOk} onPress={() => void save('/dealer/onboarding/kyc', { aadhaar_front_media_id: front!.mediaId, aadhaar_back_media_id: back!.mediaId, pan_media_id: pan!.mediaId, pan: panNo })} />
    </>
  );
}

function DepositStep({ view, onSaved, canWait }: { view: DealerOnboardingView; onSaved: OnSaved; canWait: boolean }) {
  const { t, error: say } = useLang();
  const o = t.onboarding;
  const pay = usePay();
  const due = Math.max(0, view.deposit.required_paise - view.deposit.held_paise);
  const { busy, problem, save } = useSave(onSaved);
  const [paying, setPaying] = useState(false);
  const [payProblem, setPayProblem] = useState<string | null>(null);

  async function payNow() {
    setPaying(true);
    setPayProblem(null);
    try {
      if (await pay.deposit(due, o.refundable)) onSaved((await api<{ data: DealerOnboardingView }>('/dealer/onboarding')).data);
      else setPayProblem(t.common.notPaid);
    } catch (e) {
      setPayProblem(say(e));
    } finally {
      setPaying(false);
    }
  }
  if (view.deposit.paid) return <Banner>{o.paid(formatINR(view.deposit.held_paise))}</Banner>;
  return (
    <>
      <View style={{ alignItems: 'center' }}>
        <Text style={{ fontSize: 38, fontWeight: '800', color: colors.ink }}>{formatINR(due)}</Text>
        <Text style={styles.text}>{o.refundable}</Text>
      </View>
      <Text style={styles.text}>{o.depositBody}</Text>
      {payProblem && <Banner tone="warn">{payProblem}</Banner>}
      {problem}
      <Button label={paying ? o.paying : o.pay} disabled={paying || busy || due <= 0} onPress={() => void payNow()} />
      {canWait && <Button label={busy ? o.saving : o.later} variant="secondary" disabled={busy || paying} onPress={() => void save('/dealer/onboarding/deposit/later')} />}
    </>
  );
}

function DocumentsStep({ onSaved }: { onSaved: OnSaved }) {
  const { t } = useLang();
  const [gst, setGst] = useState<Uploaded | null>(null);
  const [cheque, setCheque] = useState<Uploaded | null>(null);
  const [licence, setLicence] = useState<Uploaded | null>(null);
  const { busy, problem, save, label } = useSave(onSaved);
  return (
    <>
      <View style={photos}>
        <PhotoSlot label={t.apply.docs.gstin_certificate} guide="card" value={gst} onChange={setGst} allowGallery />
        <PhotoSlot label={t.apply.docs.cancelled_cheque} guide="card" value={cheque} onChange={setCheque} allowGallery />
        <PhotoSlot label={t.apply.docs.trade_licence} guide="card" value={licence} onChange={setLicence} allowGallery optional />
      </View>
      {problem}
      <Button label={label} disabled={busy || !gst || !cheque} onPress={() => void save('/dealer/onboarding/documents', { gstin_certificate_media_id: gst!.mediaId, cancelled_cheque_media_id: cheque!.mediaId, ...(licence ? { trade_licence_media_id: licence.mediaId } : {}) })} />
    </>
  );
}
