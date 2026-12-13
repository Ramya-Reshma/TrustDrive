'use client';

import type { MfaEnrollResult } from '@trust-drive/contracts';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

function MfaForm() {
  const router = useRouter();
  const params = useSearchParams();
  const raw = params.get('next');
  const next = raw && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/ops/cases';
  const { me, loading, refresh } = useSession();
  const [enrollment, setEnrollment] = useState<MfaEnrollResult | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && !me) router.replace('/login');
  }, [loading, me, router]);

  if (loading || !me) return <Spinner />;

  async function startEnrollment() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: MfaEnrollResult }>('/auth/mfa/enroll', { method: 'POST' });
      setEnrollment(res.data);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/mfa/verify', { method: 'POST', json: { code } });
      await refresh();
      router.replace(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const needsEnrollment = !me.mfa.enrolled && !enrollment;

  return (
    <div className="mx-auto max-w-sm space-y-4 pt-4">
      <h1 className="text-2xl font-bold">Authenticator check</h1>
      <Card className="space-y-4">
        <p className="text-sm text-muted">
          Your account has back-office access, so it needs a second step with an authenticator app (Google Authenticator, Microsoft
          Authenticator, 1Password…).
        </p>
        {needsEnrollment ? (
          <>
            {error && <Alert>{error}</Alert>}
            <Button className="w-full" onClick={startEnrollment} disabled={busy}>
              Set up authenticator
            </Button>
          </>
        ) : (
          <form onSubmit={verify} className="space-y-4">
            {enrollment && (
              <Alert kind="info">
                <p>Add this key in your authenticator app (choose “enter a setup key”, time-based):</p>
                <p className="mt-2 break-all font-mono text-base font-semibold tracking-wider">{enrollment.secret_base32}</p>
                <a className="mt-2 block text-xs underline" href={enrollment.otpauth_uri}>
                  Open in authenticator app (on this phone)
                </a>
              </Alert>
            )}
            <Field label="6-digit code from the app">
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                required
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
              Verify
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}

export default function MfaPage() {
  return (
    <Suspense>
      <MfaForm />
    </Suspense>
  );
}
