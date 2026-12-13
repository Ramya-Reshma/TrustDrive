'use client';

import type { BankAccountView } from '@trust-drive/contracts';
import { useState } from 'react';
import { Button, Field, Input } from './ui';

/** Account status with an icon and a word, never colour alone. */
export function BankAccountStatus({ account }: { account: Pick<BankAccountView, 'status' | 'overridden'> }) {
  const s = account.status === 'name_mismatch' && account.overridden ? 'accepted' : account.status;
  const look = {
    verified: { cls: 'bg-emerald-50 text-emerald-700', icon: 'M5 12.5 10 17l9-10', label: 'Verified' },
    accepted: { cls: 'bg-emerald-50 text-emerald-700', icon: 'M5 12.5 10 17l9-10', label: 'Name accepted' },
    pending: { cls: 'bg-amber-50 text-amber-800', icon: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', label: 'Checking' },
    name_mismatch: { cls: 'bg-red-50 text-red-700', icon: 'M12 8v5m0 3.5v.5M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z', label: 'Name differs' },
    failed: { cls: 'bg-red-50 text-red-700', icon: 'M6 6l12 12M18 6 6 18', label: 'Not valid' },
    disabled: { cls: 'bg-slate-100 text-slate-600', icon: 'M6 6l12 12M18 6 6 18', label: 'Replaced' },
  }[s];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${look.cls}`}>
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={look.icon} />
      </svg>
      {look.label}
    </span>
  );
}

export interface BankDetails {
  holder_name: string;
  ifsc: string;
  account_number: string;
  confirm_account_number: string;
}

/** Holder, IFSC and the account number typed twice (never shown back after saving). */
export function BankAccountForm({ initialHolder = '', busy, submitLabel, onSubmit, onCancel }: { initialHolder?: string; busy: boolean; submitLabel: string; onSubmit: (d: BankDetails) => void; onCancel?: () => void }) {
  const [d, setD] = useState<BankDetails>({ holder_name: initialHolder, ifsc: '', account_number: '', confirm_account_number: '' });
  const ifscOk = /^[A-Z]{4}0[A-Z0-9]{6}$/.test(d.ifsc.toUpperCase().replace(/\s/g, ''));
  const numberOk = /^\d{9,18}$/.test(d.account_number.replace(/[\s-]/g, ''));
  const same = d.account_number.replace(/[\s-]/g, '') === d.confirm_account_number.replace(/[\s-]/g, '');
  const ready = d.holder_name.trim().length >= 3 && ifscOk && numberOk && same;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSubmit(d);
      }}
    >
      <Field label="Account holder’s name" hint="As the bank has it">
        <Input value={d.holder_name} onChange={(e) => setD({ ...d, holder_name: e.target.value })} autoComplete="off" />
      </Field>
      <Field label="IFSC" hint="11 characters, on your cheque book" error={d.ifsc && !ifscOk ? 'Check the IFSC (e.g. HDFC0001234)' : null}>
        <Input value={d.ifsc} onChange={(e) => setD({ ...d, ifsc: e.target.value.toUpperCase() })} maxLength={11} autoComplete="off" />
      </Field>
      <Field label="Account number" error={d.account_number && !numberOk ? '9 to 18 digits' : null}>
        <Input value={d.account_number} onChange={(e) => setD({ ...d, account_number: e.target.value })} inputMode="numeric" autoComplete="off" />
      </Field>
      <Field label="Account number again" error={d.confirm_account_number && !same ? 'The numbers do not match' : null}>
        <Input value={d.confirm_account_number} onChange={(e) => setD({ ...d, confirm_account_number: e.target.value })} inputMode="numeric" autoComplete="off" onPaste={(e) => e.preventDefault()} />
      </Field>
      <p className="text-xs text-muted">We send ₹1 to check the account and the name on it. Only the last four digits are shown afterwards.</p>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !ready}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
