'use client';

import type { Locale } from '@trust-drive/contracts';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { Alert, Button, Card, Field, Input } from '@trust-drive/web-kit/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Loading } from '@/components/loading';
import { useLang } from '@/i18n';
import { LANG_NAMES } from '@/i18n/language';
import { useSignedIn } from '@/lib/hooks';

export default function AccountPage() {
  const router = useRouter();
  const me = useSignedIn('/account');
  const { refresh, logout } = useSession();
  const { lang, t, error, choose } = useLang();
  const [name, setName] = useState('');
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(me?.name ?? ''), [me?.name]);

  if (!me) return <Loading />;
  const a = t.account;

  async function save() {
    setBusy(true);
    setSaved(false);
    setFailed(null);
    try {
      await api('/me', { method: 'PATCH', json: { name: name.trim() } });
      await refresh();
      setSaved(true);
    } catch (err) {
      setFailed(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-extrabold">{a.title}</h1>

      <Card className="space-y-3">
        <Field label={a.name}>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={120} />
        </Field>
        <Button className="min-h-12 w-full" disabled={busy || !name.trim() || name.trim() === (me.name ?? '')} onClick={save}>
          {a.save}
        </Button>
        {saved && <Alert kind="success">{a.saved}</Alert>}
        {failed !== null && <Alert>{error(failed)}</Alert>}
        <div>
          <p className="text-sm text-muted">{a.phone}</p>
          <p className="font-semibold">{me.phone_masked}</p>
        </div>
      </Card>

      <Card className="space-y-2">
        <h2 className="font-bold">{a.language}</h2>
        <div className="grid grid-cols-2 gap-2" role="group" aria-label={a.language}>
          {(Object.keys(LANG_NAMES) as Locale[]).map((l) => (
            <button key={l} type="button" lang={l} aria-pressed={lang === l} onClick={() => choose(l)} className={`min-h-14 rounded-xl border-2 text-lg font-bold ${lang === l ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-line bg-surface'} ${l === 'ta' ? 'font-tamil' : ''}`}>
              {LANG_NAMES[l]}
            </button>
          ))}
        </div>
      </Card>

      <nav className="divide-y divide-line rounded-2xl border border-line bg-surface">
        <Link href="/notifications" className="flex min-h-14 items-center justify-between gap-3 px-4 font-semibold">
          {a.notifications}
          <span aria-hidden>›</span>
        </Link>
        <Link href="/?about" className="flex min-h-14 items-center justify-between gap-3 px-4 font-semibold">
          {a.about}
          <span aria-hidden>›</span>
        </Link>
      </nav>

      <p className="text-sm text-muted">{a.bank}</p>
      <Button
        variant="secondary"
        className="min-h-12 w-full"
        onClick={async () => {
          await logout();
          router.replace('/');
        }}
      >
        {a.signOut}
      </Button>
    </div>
  );
}
