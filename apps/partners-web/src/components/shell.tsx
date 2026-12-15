'use client';

import { Bell } from '@trust-drive/web-kit/bell';
import { useSession } from '@trust-drive/web-kit/session';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useLang } from '@/i18n';
import { LANG_NAMES } from '@/i18n/language';
import { CallLink } from './call-link';

const TABS = [
  { href: '/home', key: 'home', icon: 'M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  { href: '/auctions', key: 'auctions', icon: 'M14 4l6 6M11 7l6 6M16.5 4.5l-9 9M13 10l-8.5 8.5a1.8 1.8 0 0 0 2.5 2.5L15.5 12.5M4 21h10' },
  { href: '/wallet', key: 'money', icon: 'M7 5h10M7 9h10M15.5 5a5 5 0 0 1-5 8H7l8 7' },
  { href: '/alerts', key: 'alerts', icon: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 5 5M11 8v6M8 11h6' },
  { href: '/account', key: 'account', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0' },
] as const;

/** Phone first: brand, language switch and messages on top; five large tabs at the bottom once signed in. */
export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { me } = useSession();
  const { lang, t, choose } = useLang();
  const other = lang === 'en' ? 'ta' : 'en';
  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  // Auctions, money and alerts open only to approved dealers; before that the tabs would lead to errors.
  const tabs = me?.roles.some((r) => r.role === 'dealer_member') ? TABS : TABS.filter((x) => x.key === 'home' || x.key === 'account');

  // The sign-up and onboarding pages are full screen, with their own header.
  if (pathname === '/' || active('/partners')) return <>{children}</>;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 border-b border-line bg-surface print:hidden">
        <div className="mx-auto flex h-14 max-w-4xl items-center gap-1.5 px-3 sm:gap-2 sm:px-4">
          <Link href={me ? '/home' : '/'} className="flex min-h-11 min-w-0 items-center gap-1.5">
            <svg viewBox="0 0 24 24" className="h-6 w-6 shrink-0" aria-hidden>
              <circle cx="12" cy="12" r="11" fill="var(--color-brand-500)" />
              <path d="M6.5 12.5l3.5 3.5 7.5-8" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="truncate text-base font-extrabold text-ink sm:text-lg">{t.brand}</span>
          </Link>
          {me && (
            <nav aria-label={t.nav.menu} className="ml-auto hidden items-center gap-1 text-sm md:flex">
              {tabs.map((tab) => (
                <Link key={tab.href} href={tab.href} aria-current={active(tab.href) ? 'page' : undefined} className={`inline-flex min-h-11 items-center rounded-lg px-3 hover:bg-canvas ${active(tab.href) ? 'font-semibold text-brand-700' : ''}`}>
                  {t.nav[tab.key]}
                </Link>
              ))}
            </nav>
          )}
          <button
            type="button"
            lang={other}
            onClick={() => choose(other)}
            aria-label={`${t.switchTo}: ${LANG_NAMES[other]}`}
            className={`min-h-11 min-w-11 shrink-0 rounded-full border border-line px-2.5 text-sm font-semibold hover:bg-canvas sm:px-3 ${me ? 'ml-auto md:ml-1' : 'ml-auto'} ${other === 'ta' ? 'font-tamil' : ''}`}
          >
            {LANG_NAMES[other]}
          </button>
          {me && <Bell />}
        </div>
      </header>

      <main className={`mx-auto w-full max-w-4xl flex-1 px-4 pt-4 md:pb-10 print:p-0 ${me ? 'pb-28' : 'pb-10'}`}>
        {children}
        <div className="mt-10 flex justify-center print:hidden">
          <CallLink />
        </div>
      </main>

      {me && (
        <nav aria-label={t.nav.menu} className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface md:hidden print:hidden">
          <ul className="mx-auto grid max-w-md auto-cols-fr grid-flow-col">
            {tabs.map((tab) => (
              <li key={tab.href} className="min-w-0">
                <Link href={tab.href} aria-current={active(tab.href) ? 'page' : undefined} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 text-center text-xs leading-tight ${active(tab.href) ? 'font-semibold text-brand-700' : 'text-muted'}`}>
                  <svg viewBox="0 0 24 24" className="h-6 w-6 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d={tab.icon} />
                  </svg>
                  {t.nav[tab.key]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
