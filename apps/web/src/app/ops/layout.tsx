'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { Alert, Spinner } from '@/components/ui';
import { useSession } from '@/lib/session';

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

  const links = [
    { href: '/ops/cases', label: 'Seller leads', perm: 'acquisition.case.read' },
    { href: '/ops/jobs', label: 'Inspections', perm: 'inspection.job.read' },
    { href: '/ops/qc', label: 'QC queue', perm: 'inspection.qc.review' },
    { href: '/ops/inventory', label: 'Stock', perm: 'inventory.manage' },
    { href: '/ops/finance', label: 'Finance', perm: 'finance.expense.create' },
    { href: '/ops/tasks', label: 'My tasks', perm: 'ops.task.read' },
  ].filter((l) => me.permissions.includes(l.perm));

  return (
    <div className="space-y-4">
      <nav className="flex gap-2 overflow-x-auto">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className={`whitespace-nowrap rounded-full border px-3 py-1.5 text-sm ${
              pathname.startsWith(l.href) ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line bg-surface'
            }`}
          >
            {l.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
