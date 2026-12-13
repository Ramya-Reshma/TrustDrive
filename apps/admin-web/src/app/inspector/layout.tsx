'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { Alert, Spinner } from '@trust-drive/web-kit/ui';
import { useSession } from '@trust-drive/web-kit/session';

/**
 * Inspector portal. This check only guides navigation: the API refuses anyone without `inspection.perform` and
 * only ever returns the inspector's own jobs.
 */
export default function InspectorLayout({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (loading) return;
    if (!me) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    else if (me.mfa.required && !me.mfa.verified) router.replace(`/login/mfa?next=${encodeURIComponent(pathname)}`);
  }, [loading, me, pathname, router]);

  if (loading || !me || (me.mfa.required && !me.mfa.verified)) return <Spinner />;
  if (!me.permissions.includes('inspection.perform')) return <Alert>This area is for Trust Drive inspectors.</Alert>;
  return <div className="space-y-4">{children}</div>;
}
