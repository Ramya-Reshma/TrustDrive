'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Logo } from './logo';

const tabs = [
  { href: '/', label: 'Home', icon: 'M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  { href: '/buy', label: 'Buy', icon: 'M5 16h14l-1.5-6.5A2 2 0 0 0 15.6 8H8.4a2 2 0 0 0-1.9 1.5zM7 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm10 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z' },
  { href: '/sell', label: 'Sell', icon: 'M12 3v12m0 0-4-4m4 4 4-4M5 21h14' },
  { href: '/account', label: 'Account', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0' },
];

/** Bell with the unread count; refreshes every minute and when the inbox marks things read. */
function Bell() {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () =>
      api<{ data: { unread: number } }>('/me/notifications/unread-count')
        .then((r) => live && setUnread(r.data.unread))
        .catch(() => {});
    void load();
    const t = setInterval(load, 60_000);
    window.addEventListener('td:notifications', load);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener('td:notifications', load);
    };
  }, []);
  return (
    <Link href="/notifications" className="relative rounded-lg p-2 hover:bg-canvas" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}>
      <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />
      </svg>
      {unread > 0 && (
        <span className="absolute right-0.5 top-0.5 min-w-[1.1rem] rounded-full bg-red-600 px-1 text-center text-[0.65rem] font-bold leading-[1.1rem] text-white">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}

/** Mobile-first shell: compact top bar + bottom tab bar (hidden on desktop widths, where the top bar shows links). */
export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { me } = useSession();
  const isOps = pathname.startsWith('/ops') || pathname.startsWith('/inspector');
  const showOpsLink = me?.is_staff;
  // Field inspectors land in their own portal; everyone else in the back office.
  const inspectorOnly = !!me?.permissions.includes('inspection.perform') && !me.permissions.includes('acquisition.case.read');
  const staffHome = inspectorOnly ? '/inspector' : '/ops/cases';
  const staffLabel = inspectorOnly ? 'Inspections' : 'Ops';

  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <header className="sticky top-0 z-20 border-b border-line bg-white print:hidden">
        {/* On a phone the logo, role badge, staff link and bell share 375px: tighter gaps and a logo that may shrink. */}
        <div className="flex h-14 min-w-0 items-center gap-2 px-4 sm:gap-3">
          <Link href="/" className="flex min-w-0 shrink items-center" aria-label="Trust Drive home">
            <Logo className="h-10" />
          </Link>
          {isOps && <span className="shrink-0 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">{pathname.startsWith('/inspector') ? 'Inspector' : 'Back office'}</span>}
          <nav className="ml-auto hidden items-center gap-1 text-sm md:flex">
            {tabs.map((t) => (
              <Link key={t.href} href={t.href} className="rounded-lg px-3 py-2 hover:bg-canvas">
                {t.label}
              </Link>
            ))}
            {showOpsLink && (
              <Link href={staffHome} className="rounded-lg px-3 py-2 font-medium text-brand-600 hover:bg-brand-50">
                {staffLabel}
              </Link>
            )}
          </nav>
          {showOpsLink && (
            <Link href={staffHome} className="ml-auto rounded-lg px-2 py-1 text-sm font-medium text-brand-600 md:hidden">
              {staffLabel}
            </Link>
          )}
          {me && (
            <div className={showOpsLink ? '' : 'ml-auto md:ml-0'}>
              <Bell />
            </div>
          )}
        </div>
      </header>

      <main className="flex-1 px-4 pb-28 pt-4 md:pb-10 print:p-0">{children}</main>

      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface md:hidden print:hidden" aria-label="Main">
        <ul className="mx-auto grid max-w-md grid-cols-4">
          {tabs.map((t) => {
            const active = t.href === '/' ? pathname === '/' : pathname.startsWith(t.href);
            return (
              <li key={t.href}>
                <Link
                  href={t.href}
                  className={`flex flex-col items-center gap-0.5 py-2 text-xs ${active ? 'font-semibold text-brand-600' : 'text-muted'}`}
                  aria-current={active ? 'page' : undefined}
                >
                  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d={t.icon} />
                  </svg>
                  {t.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
