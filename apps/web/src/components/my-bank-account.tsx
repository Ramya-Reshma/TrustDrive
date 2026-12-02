'use client';

import type { BankAccountView, OtpRequestResult } from '@trust-drive/contracts';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { BankAccountForm, BankAccountStatus, type BankDetails } from './bank-account';
import { Alert, Button, Card, Field, Input } from './ui';

/** The person's own bank account for payments from Trust Drive. Changing it needs a one-time code. */
export function MyBankAccount({ name }: { name: string | null }) {
  const [acc, setAcc] = useState<BankAccountView | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [details, setDetails] = useState<BankDetails | null>(null);
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: BankAccountView | null }>('/me/bank-account')
      .then((r) => setAcc(r.data))
      .catch(() => setAcc(null));
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const reset = () => {
    setEditing(false);
    setDetails(null);
    setChallenge(null);
    setCode('');
  };

  if (acc === undefined) return null;
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Bank account for payments</h2>
      <Card className="space-y-3">
        {error && <Alert>{error}</Alert>}
        {acc && !editing && (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 text-sm">
              <p className="font-medium">{acc.holder_name}</p>
              <p className="font-mono text-muted">
                {acc.account_masked} · {acc.ifsc}
              </p>
              {acc.status === 'name_mismatch' && <p className="mt-1 text-xs text-red-700">The bank’s name for this account is {acc.registered_name}. Payments go only to an account in your own name.</p>}
              {acc.status === 'failed' && <p className="mt-1 text-xs text-red-700">{acc.failure_reason}</p>}
            </div>
            <BankAccountStatus account={acc} />
          </div>
        )}
        {!acc && !editing && <p className="text-sm text-muted">Add the account where Trust Drive should send money for your car.</p>}
        {!editing && (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            {acc ? 'Change bank account' : 'Add bank account'}
          </Button>
        )}

        {editing && !details && <BankAccountForm initialHolder={name ?? ''} busy={busy} submitLabel="Continue" onSubmit={(d) => run(async () => {
          setChallenge((await api<{ data: OtpRequestResult }>('/me/bank-account/otp', { method: 'POST' })).data);
          setDetails(d);
        })} onCancel={reset} />}

        {editing && details && challenge && (
          <div className="space-y-3">
            <p className="text-sm">
              We sent a code to your phone. Enter it to save the account ending <span className="font-mono">{details.account_number.slice(-4)}</span>.
            </p>
            {challenge.dev_code && <Alert kind="info">Development mode: your code is {challenge.dev_code}</Alert>}
            <Field label="Code">
              <Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" />
            </Field>
            <p className="text-xs text-muted">For your safety, payments wait 24 hours after a change of bank account.</p>
            <div className="flex gap-2">
              <Button
                disabled={busy || code.length !== 6}
                onClick={() =>
                  run(async () => {
                    const r = await api<{ data: BankAccountView }>('/me/bank-account', { method: 'PUT', json: { ...details, challenge_id: challenge.challenge_id, code } });
                    setAcc(r.data);
                    reset();
                  })
                }
              >
                Save account
              </Button>
              <Button variant="secondary" onClick={reset}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </Card>
    </section>
  );
}
