'use client';

import { useState } from 'react';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

/** A customer's masked phone number. Only an admin gets the "Show phone number" button; every look is recorded. */
export function CustomerPhone({ userId, masked }: { userId: string; masked: string }) {
  const { me } = useSession();
  const isAdmin = !!me?.roles.some((r) => r.role === 'admin');
  const [phone, setPhone] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  async function show() {
    setFailed(false);
    try {
      setPhone((await api<{ data: { phone: string } }>(`/ops/customers/${userId}/phone`, { method: 'POST' })).data.phone);
    } catch {
      setFailed(true);
    }
  }
  return (
    <span>
      {phone ?? masked}
      {isAdmin && !phone && (
        <button onClick={show} className="ml-2 text-xs font-semibold text-brand-600 underline">
          Show phone number
        </button>
      )}
      {failed && <span className="ml-2 text-xs text-red-700">Could not show it</span>}
    </span>
  );
}
