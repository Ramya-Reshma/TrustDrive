'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { Alert, Spinner } from '@trust-drive/web-kit/ui';
import { useSession } from '@trust-drive/web-kit/session';

/**
 * Back-office area. This check is only for navigation/UX: the API enforces every
 * permission, scope and MFA rule on each request.
 */
export default function OpsLayout({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (loading) return;
    if (!me) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    else if (me.mfa.required && !me.mfa.verified) router.replace(`/login/mfa?next=${encodeURIComponent(pathname)}`);
  }, [loading, me, pathname, router]);

  if (loading || !me || (me.mfa.required && !me.mfa.verified)) return <Spinner />;
  if (!me.is_staff) return <Alert>This area is for Trust Drive staff.</Alert>;

  // The five main tabs are in the header / bottom bar and every other area in the sidebar (components/shell.tsx).
  return <div className="space-y-4">{children}</div>;
}
