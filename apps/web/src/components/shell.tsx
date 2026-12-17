'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode } from 'react';
import { Bell } from '@trust-drive/web-kit/bell';
import { useSession } from '@trust-drive/web-kit/session';
import { Logo } from '@trust-drive/web-kit/logo';
import { activeMode, tabActive, TABS, type Mode } from '@/lib/mode';
import { HomeSearch } from './home-search';
import { useMode } from './mode';


/** Mobile-first shell: compact top bar + bottom tab bar (hidden on desktop widths, where the top bar shows links). */
export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { me } = useSession();
  const { saved, choose } = useMode();
  // With no choice yet, show the Buy tabs; the home page's Buy and Sell buttons remember the answer.
  const mode: Mode = activeMode(pathname, saved) ?? 'buy';
  const tabs = TABS[mode];
  // The home page runs edge to edge and has the car search in the top bar; other pages keep a centred column.
  const isHome = pathname === '/';
  // The Sell pages also run edge to edge.
  const full = isHome || pathname === '/sell' || pathname === '/sell/car';
  // A car's page has its price panel beside the details, so it gets a wider column.
  const width = pathname.startsWith('/cars/') ? 'max-w-7xl' : 'max-w-5xl';
  // Staff work on the Admin site; this is only a way there.
  const staffHome = process.env.NEXT_PUBLIC_ADMIN_URL!;
  const showOpsLink = me?.is_staff;
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 border-b border-line bg-white print:hidden">
        {/* On a phone the logo, role badge, staff link and bell share 375px: tighter gaps and a logo that may shrink. */}
        <div className={`mx-auto flex h-14 min-w-0 items-center gap-2 px-4 sm:gap-3 ${isHome ? 'lg:h-16 lg:px-12' : width}`}>
          <Link href="/" className="flex min-w-0 shrink items-center" aria-label="Trust Drive home">
            <Logo className="h-10" />
          </Link>
          <div className="ml-auto flex shrink-0 rounded-full border border-line p-0.5 text-sm" role="group" aria-label="Buy or Sell">
            {(['buy', 'sell'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  choose(m);
                  router.push(m === 'buy' ? '/buy' : '/sell');
                }}
                aria-pressed={mode === m}
                className={`min-h-9 rounded-full px-3 font-medium ${mode === m ? 'bg-brand-600 text-white' : 'text-muted'}`}
              >
                {m === 'buy' ? 'Buy' : 'Sell'}
              </button>
            ))}
          </div>
          {isHome && <HomeSearch className="hidden w-80 min-w-0 shrink lg:flex xl:w-96" />}
          <nav className={"hidden shrink-0 items-center gap-1 whitespace-nowrap text-sm md:flex"}>
            {tabs.map((t) => (
              <Link key={t.href} href={t.href} className="rounded-lg px-3 py-2 hover:bg-canvas">
                {t.label}
              </Link>
            ))}
            {!me?.is_staff && (
              <Link href="/partners" className={`rounded-lg px-3 py-2 hover:bg-canvas ${pathname === '/partners' ? 'font-semibold text-brand-700' : 'text-muted'}`}>
                For dealers
              </Link>
            )}
            {showOpsLink && (
              <Link href={staffHome} className="rounded-lg px-3 py-2 font-medium text-brand-600 hover:bg-brand-50">
                Back office
              </Link>
            )}
          </nav>
          {showOpsLink && (
            <Link href={staffHome} className="rounded-lg px-2 py-1 text-sm font-medium text-brand-600 md:hidden">
              Back office
            </Link>
          )}
          {me && (
            <div>
              <Bell />
            </div>
          )}
        </div>
      </header>

      <main className={full ? 'flex flex-1 flex-col pb-20 md:pb-0' : `mx-auto w-full ${width} flex-1 px-4 pb-28 pt-4 md:pb-10 print:p-0`}>{children}</main>

      <nav className={`safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface md:hidden print:hidden`} aria-label="Main">
        <ul className="mx-auto grid max-w-md" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map((t) => {
            const active = tabActive(t.href, pathname);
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
