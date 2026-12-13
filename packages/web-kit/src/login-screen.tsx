'use client';

import type { OtpRequestResult, SessionResult } from '@trust-drive/contracts';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, Input } from './ui';
import { api, errorMessage } from './api';
import { currentApp } from './app-area';
import { useSession } from './session';

/** Only allow same-site relative redirects (prevents open redirects via ?next=). */
function safeNext(raw: string | null, fallback: string): string {
  return raw && raw.startsWith('/') && !raw.startsWith('//') ? raw : fallback;
}

function LoginForm({ home }: { home: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'), home);
  const { refresh } = useSession();
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function requestCode(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: OtpRequestResult }>('/auth/otp/request', { method: 'POST', json: { phone } });
      setChallenge(res.data);
      setCode('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: SessionResult }>('/auth/otp/verify', {
        method: 'POST',
        json: { challenge_id: challenge.challenge_id, code, client: 'web', app: currentApp() },
      });
      await refresh();
      const mfa = res.data.user.mfa;
      router.replace(mfa.required && !mfa.verified ? `/login/mfa?next=${encodeURIComponent(next)}` : next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sm space-y-4 pt-4">
      <h1 className="text-2xl font-bold">Sign in</h1>
      <Card>
        {!challenge ? (
          <form onSubmit={requestCode} className="space-y-4">
            <Field label="Mobile number" hint="We'll send a 6-digit code by SMS">
              <Input
                inputMode="tel"
                autoComplete="tel-national"
                placeholder="98765 43210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" className="w-full" disabled={busy || phone.replace(/\D/g, '').length < 10}>
              {busy ? 'Sending…' : 'Send code'}
            </Button>
          </form>
        ) : (
          <form onSubmit={verify} className="space-y-4">
            <Field label="Enter the 6-digit code" hint={`Sent to ${phone}`}>
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                autoFocus
                required
              />
            </Field>
            {challenge.dev_code && (
              <Alert kind="info">
                Development mode: your code is <strong>{challenge.dev_code}</strong>
              </Alert>
            )}
            {error && <Alert>{error}</Alert>}
            <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : 'Verify and continue'}
            </Button>
            <div className="flex justify-between text-sm">
              <button type="button" className="text-brand-600" onClick={() => setChallenge(null)}>
                Change number
              </button>
              <button type="button" className="text-brand-600" onClick={() => requestCode()} disabled={busy}>
                Resend code
              </button>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}

/** Phone + OTP sign-in. `home` is where to go when no page asked for the sign-in. */
export function LoginScreen({ home = '/account' }: { home?: string }) {
  return (
    <Suspense>
      <LoginForm home={home} />
    </Suspense>
  );
}
