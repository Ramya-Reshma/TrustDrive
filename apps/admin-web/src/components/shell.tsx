'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Bell, FloatingBell } from '@trust-drive/web-kit/bell';
import { Logo } from '@trust-drive/web-kit/logo';
import { useSession } from '@trust-drive/web-kit/session';

/** The back office's five tabs (admin and other staff, not field inspectors). Each shows only with its permission. */
const adminTabs = [
  { href: '/ops', label: 'Home', perm: null, icon: 'M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  { href: '/ops/cases', label: 'Seller leads', perm: 'acquisition.case.read', icon: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 0h5m-2.5-2.5v5' },
  { href: '/ops/jobs', label: 'Inspection', perm: 'inspection.job.read', icon: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2m-6 9 2 2 4-4' },
  { href: '/ops/qc', label: 'QC', perm: 'inspection.qc.review', icon: 'M12 3 4 6v5c0 5 3.4 8.7 8 10 4.6-1.3 8-5 8-10V6zm-3 9 2 2 4-4' },
  { href: '/ops/tasks', label: 'Actions', perm: 'ops.task.read', icon: 'M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2' },
];

type Perm = string | string[];
/** Every other back-office area, in the sidebar (a drawer on a phone), grouped. Each shows only with its permission. */
const sideGroups: { title: string; links: { href: string; label: string; perm: Perm }[] }[] = [
  {
    title: 'Listings',
    links: [
      { href: '/ops/verified', label: 'Verified listings', perm: 'verified_listing.manage' },
      { href: '/ops/listings', label: 'Listings', perm: 'listing.manage' },
      { href: '/ops/new-cars', label: 'New cars', perm: 'inventory.manage' },
      { href: '/ops/inventory', label: 'Stock', perm: 'inventory.manage' },
    ],
  },
  {
    title: 'Selling',
    links: [
      { href: '/ops/test-drives', label: 'Test drives', perm: 'commerce.test_drive.manage' },
      { href: '/ops/sales', label: 'Sales', perm: ['commerce.sale.manage', 'commerce.payment.record'] },
      { href: '/ops/auctions', label: 'Auctions', perm: 'auction.manage' },
      { href: '/ops/auctions/negotiations', label: 'Negotiations', perm: 'auction.negotiate' },
      { href: '/ops/auctions/post-win', label: 'Post-win', perm: ['auction.postwin.manage', 'auction.claim.review'] },
      { href: '/ops/dealers', label: 'Dealers', perm: ['dealer.manage', 'commerce.payment.record'] },
      { href: '/ops/addons', label: 'Add-ons', perm: 'addon.manage' },
      { href: '/ops/rto', label: 'RTO', perm: 'rto.transfer.manage' },
    ],
  },
  {
    title: 'Inspection team',
    links: [
      { href: '/ops/team', label: 'Team', perm: 'identity.staff.manage' },
      { href: '/ops/devices', label: 'Phones', perm: 'identity.device.manage' },
      { href: '/ops/integrity', label: 'Integrity', perm: 'inspection.job.manage' },
      { href: '/ops/plate-masks', label: 'Plate masking', perm: 'media.plate_mask.review' },
    ],
  },
  {
    title: 'Money & reports',
    links: [
      { href: '/ops/finance', label: 'Finance', perm: 'finance.expense.create' },
      { href: '/ops/reports', label: 'Reports', perm: 'reports.read' },
      { href: '/ops/system', label: 'System', perm: 'settings.manage' },
    ],
  },
];

const OPEN_KEY = 'td_nav_open';

function SideNav({ permissions, pathname, onPick }: { permissions: string[]; pathname: string; onPick?: () => void }) {
  const groups = sideGroups
    .map((g) => ({ ...g, links: g.links.filter((l) => (Array.isArray(l.perm) ? l.perm : [l.perm]).some((p) => permissions.includes(p))) }))
    .filter((g) => g.links.length > 0);
  // Groups fold away behind a triangle. The group holding the current page is always open; the rest remember what you opened.
  const [open, setOpen] = useState<string[]>([]);
  useEffect(() => {
    try {
      setOpen(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as string[]);
    } catch {
      /* storage unavailable: start folded */
    }
  }, []);
  function toggle(title: string) {
    setOpen((cur) => {
      const next = cur.includes(title) ? cur.filter((t) => t !== title) : [...cur, title];
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }
  if (groups.length === 0) return <p className="px-3 text-sm text-muted">No other areas.</p>;
  return (
    <div className="space-y-1">
      {groups.map((g) => {
        const holdsCurrent = g.links.some((l) => pathname.startsWith(l.href));
        const expanded = holdsCurrent || open.includes(g.title);
        const panel = `nav-${g.title.replace(/\W+/g, '-').toLowerCase()}`;
        return (
          <div key={g.title}>
            <button
              type="button"
              onClick={() => toggle(g.title)}
              aria-expanded={expanded}
              aria-controls={panel}
              disabled={holdsCurrent}
              className="flex min-h-11 w-full items-center justify-between rounded-lg px-3 text-left text-sm font-semibold hover:bg-canvas disabled:cursor-default disabled:hover:bg-transparent"
            >
              <span>{g.title}</span>
              <svg aria-hidden="true" viewBox="0 0 20 20" className={`h-4 w-4 shrink-0 text-muted transition-transform ${expanded ? 'rotate-90' : ''}`} fill="currentColor">
                <path d="M7 4l8 6-8 6z" />
              </svg>
            </button>
            {expanded && (
              <ul id={panel} className="space-y-0.5 pb-2 pl-2">
                {g.links.map((l) => {
                  const active = pathname.startsWith(l.href);
                  return (
                    <li key={l.href}>
                      <Link
                        href={l.href}
                        onClick={onPick}
                        aria-current={active ? 'page' : undefined}
                        className={`block rounded-lg px-3 py-2 text-sm ${active ? 'bg-brand-50 font-semibold text-brand-700' : 'hover:bg-canvas'}`}
                      >
                        {l.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Back office: top bar, sidebar and bottom tabs. Field inspectors get a plain top bar. */
export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { me } = useSession();
  const inspectorOnly = !!me?.permissions.includes('inspection.perform') && !me.permissions.includes('acquisition.case.read');
  const myAdminTabs = me ? adminTabs.filter((t) => !t.perm || me.permissions.includes(t.perm)) : [];
  const isActive = (href: string) => (href === '/ops' ? pathname === '/ops' : pathname.startsWith(href));
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [pathname]);

  if (!me || inspectorOnly || pathname.startsWith('/login')) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
        <header className="sticky top-0 z-20 border-b border-line bg-white print:hidden">
          <div className="flex h-14 items-center gap-3 px-4">
            <Link href="/" className="flex min-w-0 items-center" aria-label="Trust Drive Admin home">
              <Logo className="h-10" />
            </Link>
            <span className="shrink-0 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">{inspectorOnly ? 'Inspector' : 'Back office'}</span>
            {me && (
              <div className="ml-auto flex items-center gap-2">
                <Link href="/account" className="rounded-lg px-3 py-2 text-sm hover:bg-canvas">
                  Account
                </Link>
                <Bell />
              </div>
            )}
          </div>
        </header>
        <main className="flex-1 px-4 pb-10 pt-4 print:p-0">{children}</main>
      </div>
    );
  }

  const perms = me?.permissions ?? [];
  return (
    <div className="mx-auto flex min-h-dvh max-w-7xl flex-col">
      <header className="sticky top-0 z-20 border-b border-line bg-white print:hidden">
        <div className="flex h-14 min-w-0 items-center gap-2 px-4 sm:gap-3">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            className="-ml-2 shrink-0 rounded-lg p-2 hover:bg-canvas md:hidden"
            aria-label="Open the menu of all areas"
            aria-expanded={menuOpen}
          >
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <Link href="/ops" className="flex min-w-0 shrink items-center" aria-label="Back office home">
            <Logo className="h-10" />
          </Link>
          <span className="shrink-0 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Back office</span>
          <nav className="ml-auto hidden items-center gap-1 text-sm md:flex" aria-label="Back office">
            {myAdminTabs.map((t) => (
              <Link
                key={t.href}
                href={t.href}
                aria-current={isActive(t.href) ? 'page' : undefined}
                className={`rounded-lg px-3 py-2 ${isActive(t.href) ? 'bg-brand-50 font-semibold text-brand-700' : 'hover:bg-canvas'}`}
              >
                {t.label}
              </Link>
            ))}
          </nav>
          <Link
            href="/account"
            className={`ml-auto flex shrink-0 items-center gap-2 rounded-full border px-2 py-1 text-sm md:ml-2 ${pathname === '/account' ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-line hover:bg-canvas'}`}
            aria-label="Account"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-ink text-xs font-bold text-white">
              {(me?.name ?? 'A').trim().charAt(0).toUpperCase()}
            </span>
            <span className="hidden max-w-[8rem] truncate lg:inline">{me?.name ?? 'Account'}</span>
          </Link>
        </div>
      </header>

      <div className="flex flex-1">
        <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-56 shrink-0 overflow-y-auto border-r border-line py-4 pr-2 pl-2 md:block print:hidden" aria-label="All areas">
          <SideNav permissions={perms} pathname={pathname} />
        </aside>
        <main className="min-w-0 flex-1 px-4 pb-32 pt-4 md:pb-24 print:p-0">
          <div className="mx-auto max-w-5xl">{children}</div>
        </main>
      </div>

      {menuOpen && (
        <div className="fixed inset-0 z-40 md:hidden print:hidden" role="dialog" aria-modal="true" aria-label="All areas">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close the menu" onClick={() => setMenuOpen(false)} />
          <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-white shadow-xl">
            <div className="flex h-14 items-center justify-between border-b border-line px-4">
              <span className="font-semibold">All areas</span>
              <button type="button" onClick={() => setMenuOpen(false)} className="-mr-2 rounded-lg p-2 hover:bg-canvas" aria-label="Close the menu">
                <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-2 py-4">
              <SideNav permissions={perms} pathname={pathname} onPick={() => setMenuOpen(false)} />
            </div>
          </div>
        </div>
      )}

      <FloatingBell />

      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface md:hidden print:hidden" aria-label="Back office">
        <ul className="mx-auto grid max-w-md" style={{ gridTemplateColumns: `repeat(${myAdminTabs.length}, minmax(0, 1fr))` }}>
          {myAdminTabs.map((t) => (
            <li key={t.href}>
              <Link
                href={t.href}
                className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${isActive(t.href) ? 'font-semibold text-brand-600' : 'text-muted'}`}
                aria-current={isActive(t.href) ? 'page' : undefined}
              >
                <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d={t.icon} />
                </svg>
                <span className="max-w-full truncate px-0.5">{t.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
