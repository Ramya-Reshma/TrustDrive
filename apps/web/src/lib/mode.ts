/** Buy and Sell are two journeys with their own tabs. This file holds the rules, with no screen code, so they can be tested. */
export type Mode = 'buy' | 'sell';
export type Tab = { href: string; label: string; icon: string };

export const MODE_KEY = 'td-mode';

const ICON = {
  home: 'M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  car: 'M5 16h14l-1.5-6.5A2 2 0 0 0 15.6 8H8.4a2 2 0 0 0-1.9 1.5zM7 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm10 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  sell: 'M12 3v12m0 0-4-4m4 4 4-4M5 21h14',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z',
  cal: 'M5 5h14v15H5zM5 10h14M9 3v4m6-4v4',
  offer: 'M4 12l8-8h8v8l-8 8zM15 9h.01',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0',
};

/** Tabs for each mode. Pages that do not exist yet are added in later steps of docs/plans/phase-4.md. */
export const TABS: Record<Mode, Tab[]> = {
  buy: [
    { href: '/', label: 'Home', icon: ICON.home },
    { href: '/buy', label: 'Search', icon: ICON.car },
    { href: '/saved', label: 'Saved', icon: ICON.heart },
    { href: '/bookings', label: 'Bookings', icon: ICON.cal },
    { href: '/account', label: 'Account', icon: ICON.user },
  ],
  sell: [
    { href: '/my-vehicles', label: 'My vehicles', icon: ICON.car },
    { href: '/sell', label: 'Sell', icon: ICON.sell },
    { href: '/offers', label: 'Offers', icon: ICON.offer },
    { href: '/account', label: 'Account', icon: ICON.user },
  ],
};

export function parseMode(v: string | null | undefined): Mode | null {
  return v === 'buy' || v === 'sell' ? v : null;
}

const SELL_AREAS = ['/sell', '/my-listings', '/my-submissions', '/my-vehicles', '/offers'];
const BUY_AREAS = ['/buy', '/cars', '/reservations', '/saved', '/bookings'];

/** The mode a page belongs to, or null for shared pages (home, account, notifications, invoices). */
export function modeForPath(pathname: string): Mode | null {
  const under = (a: string) => pathname === a || pathname.startsWith(a + '/');
  if (SELL_AREAS.some(under)) return 'sell';
  if (BUY_AREAS.some(under)) return 'buy';
  return null;
}

/**
 * The mode to show. A page that belongs to one mode decides it (so a link into a sell page shows the sell tabs);
 * shared pages use the saved choice; with no choice at all, the answer is null and the app asks "Buy or Sell?".
 */
export function activeMode(pathname: string, saved: Mode | null): Mode | null {
  return modeForPath(pathname) ?? saved;
}

export function tabActive(href: string, pathname: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(href + '/');
}
