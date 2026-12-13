'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from './api';
import { useKitText } from './text';

/** Unread notifications; refreshes every minute and when the inbox marks things read. */
function useUnread() {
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
  return unread;
}

const BELL_PATH = 'M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0';

/** Bell in the top bar (buyers, sellers, inspectors). */
export function Bell() {
  const unread = useUnread();
  const t = useKitText().notifications;
  return (
    <Link href="/notifications" className="relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg p-2 hover:bg-canvas" aria-label={t.bell(unread)}>
      <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={BELL_PATH} />
      </svg>
      {unread > 0 && (
        <span className="absolute right-0.5 top-0.5 min-w-[1.1rem] rounded-full bg-red-600 px-1 text-center text-[0.65rem] font-bold leading-[1.1rem] text-white">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}

/** Back office: notifications as a round button floating at the bottom right, above the tab bar on a phone. */
export function FloatingBell() {
  const unread = useUnread();
  const t = useKitText().notifications;
  return (
    <Link
      href="/notifications"
      className="fixed bottom-24 right-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-brand-600 text-white shadow-lg ring-4 ring-white hover:bg-brand-700 md:bottom-6 md:right-6 print:hidden"
      aria-label={t.bell(unread)}
    >
      <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={BELL_PATH} />
      </svg>
      {unread > 0 && (
        <span className="absolute -right-0.5 -top-0.5 min-w-[1.3rem] rounded-full bg-red-600 px-1 text-center text-xs font-bold leading-[1.3rem] text-white ring-2 ring-white">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
