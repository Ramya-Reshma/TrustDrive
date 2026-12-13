'use client';

import type { DealerView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';
import { api } from '@trust-drive/web-kit/api';
import { Alert, Button, Card, Field, Input, Select } from '@trust-drive/web-kit/ui';
import { uploadFile } from '@trust-drive/web-kit/upload';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { DocExample } from '@/components/doc-example';
import { Loading } from '@/components/loading';
import { Milestone } from '@/components/milestone';
import { useLang } from '@/i18n';
import { placeName } from '@/i18n/format';
import { cleanGstin, DOC_TYPES, gstinOk, papersMissing, REQUIRED_DOCS, shopMissing, type DocType, type ShopForm } from '@/lib/apply';
import { useSignedIn } from '@/lib/hooks';

type City = { slug: string; name: string };

/** Joining in three short steps: the shop, the papers, then check and send. */
export default function ApplyPage() {
  const router = useRouter();
  const me = useSignedIn('/apply');
  const { t, error } = useLang();
  const [checked, setChecked] = useState(false);
  const [step, setStep] = useState(1);
  const [f, setF] = useState<ShopForm>({ legal_name: '', trade_name: '', gstin: '', address: '', city: 'bengaluru' });
  const [operating, setOperating] = useState<string[]>([]);
  const [cities, setCities] = useState<City[]>([]);
  const [files, setFiles] = useState<Partial<Record<DocType, File>>>({});
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  // Someone who has already applied sees their home instead.
  useEffect(() => {
    if (!me || me.is_staff) return;
    api<{ data: DealerView | null }>('/me/dealer')
      .then((r) => (r.data ? router.replace('/home') : setChecked(true)))
      .catch(() => setChecked(true));
  }, [me, router]);

  useEffect(() => {
    api<{ data: City[] }>('/public/cities')
      .then((r) => {
        setCities(r.data);
        setF((cur) => (r.data.length && !r.data.some((c) => c.slug === cur.city) ? { ...cur, city: r.data[0]!.slug } : cur));
      })
      .catch(() => setCities([{ slug: 'bengaluru', name: 'Bengaluru' }]));
  }, []);

  // A new step starts at its top, not where the last button was.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [step]);

  if (me?.is_staff) return <Alert kind="info">{t.common.staff}</Alert>;
  if (!me || !checked) return <Loading />;

  const set = (k: keyof ShopForm) => (e: { target: { value: string } }) => setF((cur) => ({ ...cur, [k]: e.target.value }));
  const gstin = cleanGstin(f.gstin);
  const missing = step === 1 ? shopMissing(f, t) : step === 2 ? papersMissing(files, t) : [];
  const cityName = (slug: string) => placeName(cities.find((c) => c.slug === slug)?.name ?? slug, t);
  const buyIn = [...new Set([f.city, ...operating])];
  const steps = [t.apply.shop, t.apply.papers, t.apply.review];

  async function send() {
    setBusy(true);
    setFailed(null);
    try {
      const documents = [];
      for (const type of DOC_TYPES) {
        const file = files[type];
        if (file) documents.push({ doc_type: type, media_id: await uploadFile(file, 'dealer_document') });
      }
      await api('/dealers/applications', {
        method: 'POST',
        json: {
          legal_name: f.legal_name.trim(),
          ...(f.trade_name.trim() ? { trade_name: f.trade_name.trim() } : {}),
          gstin,
          city_slug: f.city,
          address: f.address.trim(),
          operating_city_slugs: buyIn,
          documents,
        },
      });
      router.replace('/home');
    } catch (err) {
      setFailed(err);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-extrabold">{t.apply.title}</h1>
      <ol className="grid grid-cols-3 gap-1 text-center">
        {steps.map((label, i) => (
          <li key={label} aria-current={step === i + 1 ? 'step' : undefined} className={`flex min-w-0 flex-col items-center gap-1 text-xs min-[26rem]:text-sm leading-tight [overflow-wrap:anywhere] ${step === i + 1 ? 'font-bold' : 'text-muted'}`}>
            <Milestone n={i + 1} state={i + 1 < step ? 'done' : i + 1 === step ? 'current' : 'todo'} className="h-12 w-9" />
            {label}
          </li>
        ))}
      </ol>
      <p className="sr-only" role="status">
        {t.apply.step(step, 3)}
      </p>

      {step === 1 && (
        <Card className="space-y-4">
          <Field label={t.apply.legalName}>
            <Input value={f.legal_name} onChange={set('legal_name')} autoComplete="organization" />
          </Field>
          <Field label={t.apply.tradeName} hint={t.apply.tradeHint}>
            <Input value={f.trade_name} onChange={set('trade_name')} />
          </Field>
          <Field label={t.apply.gstin} hint={t.apply.gstinHint} error={gstin.length > 0 && !gstinOk(gstin) ? t.apply.gstinBad(gstin.length) : null}>
            <Input value={f.gstin} maxLength={15} autoCapitalize="characters" autoCorrect="off" spellCheck={false} aria-invalid={gstin.length > 0 && !gstinOk(gstin)} onChange={(e) => setF({ ...f, gstin: cleanGstin(e.target.value) })} />
          </Field>
          <Field label={t.apply.city}>
            <Select value={f.city} onChange={set('city')}>
              {cities.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {placeName(c.name, t)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t.apply.address}>
            <textarea className="block min-h-24 w-full rounded-xl border border-line bg-surface p-3 text-base outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100" value={f.address} onChange={set('address')} autoComplete="street-address" />
          </Field>
          {cities.length > 1 && (
            <fieldset>
              <legend className="text-sm font-medium">{t.apply.buyCities}</legend>
              <p className="text-xs text-muted">{t.apply.buyCitiesHint}</p>
              <div className="mt-1 grid grid-cols-1 gap-x-2 min-[26rem]:grid-cols-2">
                {cities.map((c) => (
                  <label key={c.slug} className="flex min-h-11 items-center gap-2">
                    <input
                      type="checkbox"
                      className="h-5 w-5 shrink-0 accent-brand-600"
                      checked={buyIn.includes(c.slug)}
                      disabled={c.slug === f.city}
                      onChange={(e) => setOperating((o) => (e.target.checked ? [...o, c.slug] : o.filter((x) => x !== c.slug)))}
                    />
                    <span className="min-w-0">{placeName(c.name, t)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </Card>
      )}

      {step === 2 && (
        <ul className="space-y-3">
          {DOC_TYPES.map((type) => {
            const file = files[type];
            const name = t.apply.docs[type];
            return (
              <li key={type}>
                <Card className="space-y-3">
                  <div className="flex gap-3">
                    <DocExample type={type} label={t.apply.example(name)} />
                    <div className="min-w-0">
                      <p className="font-bold leading-snug">
                        {name}
                        {!REQUIRED_DOCS.includes(type) && <span className="font-normal text-muted"> ({t.common.optional})</span>}
                      </p>
                      <p className="text-sm text-muted">{t.apply.docHints[type]}</p>
                    </div>
                  </div>
                  <label className={`flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 px-3 py-2 text-center font-semibold focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-600 ${file ? 'border-line bg-surface' : 'border-dashed border-brand-200 bg-brand-50 text-brand-700'}`}>
                    {file ? t.apply.change : t.apply.choose}
                    <input
                      type="file"
                      accept="application/pdf,image/*"
                      className="sr-only"
                      onChange={(e) => {
                        const next = e.target.files?.[0];
                        if (next) setFiles((cur) => ({ ...cur, [type]: next }));
                      }}
                    />
                  </label>
                  <p className={`break-all text-sm ${file ? 'font-semibold text-brand-700' : 'text-muted'}`} role="status">
                    {file ? t.apply.chosen(file.name) : t.apply.fileTypes}
                  </p>
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      {step === 3 && (
        <>
          <Card className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold">{t.apply.shop}</h2>
              <button type="button" className="min-h-11 px-2 font-semibold text-brand-700" onClick={() => setStep(1)}>
                {t.apply.edit}
              </button>
            </div>
            <dl className="space-y-2">
              <Row label={t.apply.legalName} value={f.legal_name} />
              {f.trade_name.trim() && <Row label={t.apply.tradeName} value={f.trade_name} />}
              <Row label={t.apply.gstin} value={gstin} />
              <Row label={t.apply.city} value={cityName(f.city) ?? ''} />
              <Row label={t.apply.address} value={f.address} />
              <Row label={t.apply.buyCities} value={buyIn.map(cityName).join(', ')} />
            </dl>
          </Card>
          <Card className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold">{t.apply.papers}</h2>
              <button type="button" className="min-h-11 px-2 font-semibold text-brand-700" onClick={() => setStep(2)}>
                {t.apply.edit}
              </button>
            </div>
            <dl className="space-y-2">
              {DOC_TYPES.map((type) => (
                <Row key={type} label={t.apply.docs[type]} value={files[type]?.name ?? t.apply.notAdded} />
              ))}
            </dl>
          </Card>
          <Alert kind="info">{t.apply.depositNote(formatINR(AUCTION_POLICY.dealerDepositPaise))}</Alert>
          {failed !== null && <Alert>{error(failed)}</Alert>}
        </>
      )}

      {missing.length > 0 && (
        <p className="text-sm text-muted" role="status">
          {t.apply.toContinue(missing.join(', '))}
        </p>
      )}
      <div className="flex gap-2">
        {step > 1 && (
          <Button variant="secondary" className="min-h-12 flex-1" disabled={busy} onClick={() => setStep(step - 1)}>
            {t.apply.previous}
          </Button>
        )}
        {step < 3 ? (
          <Button className="min-h-12 flex-[2]" disabled={missing.length > 0} onClick={() => setStep(step + 1)}>
            {t.apply.next}
          </Button>
        ) : (
          <Button className="min-h-12 flex-[2]" disabled={busy} onClick={send}>
            {busy ? t.apply.sending : t.apply.send}
          </Button>
        )}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="break-words font-semibold">{value}</dd>
    </div>
  );
}
