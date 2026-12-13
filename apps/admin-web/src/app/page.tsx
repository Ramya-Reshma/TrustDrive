'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Spinner } from '@trust-drive/web-kit/ui';
import { useSession } from '@trust-drive/web-kit/session';

/** Sends each person to their work: field inspectors to their jobs, everyone else to the back office. */
export default function Home() {
  const router = useRouter();
  const { me, loading } = useSession();
  useEffect(() => {
    if (loading) return;
    const inspectorOnly = !!me?.permissions.includes('inspection.perform') && !me.permissions.includes('acquisition.case.read');
    router.replace(!me ? '/login' : inspectorOnly ? '/inspector' : '/ops');
  }, [loading, me, router]);
  return <Spinner />;
}
