'use client';

import { useSession } from '@trust-drive/web-kit/session';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

/** The signed-in person; sends a visitor to sign in first and back to `path` afterwards. */
export function useSignedIn(path: string) {
  const router = useRouter();
  const { me, loading } = useSession();
  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=${encodeURIComponent(path)}`);
  }, [loading, me, path, router]);
  return loading ? null : me;
}

/** The time now, updated every second, for countdowns. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}
