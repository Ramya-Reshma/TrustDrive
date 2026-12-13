'use client';

import type { InboxItem, NotificationCategory } from '@trust-drive/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Spinner } from '@trust-drive/web-kit/ui';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

const CATEGORY: Record<NotificationCategory, string> = { selling: 'Selling', buying: 'Buying', dealer: 'Dealer', payments: 'Payments', account: 'Account' };

function ago(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

export default function NotificationsPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [box, setBox] = useState<{ items: InboxItem[]; unread: number } | null>(null);
  const [filter, setFilter] = useState<'all' | NotificationCategory>('all');

  const load = useCallback(() => api<{ data: { items: InboxItem[]; unread: number } }>('/me/notifications').then((r) => setBox(r.data)), []);
  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/notifications');
    if (me) void load();
  }, [loading, me, router, load]);

  const markRead = async (body: { ids?: string[]; all?: boolean }) => {
    await api('/me/notifications/read', { method: 'POST', json: body });
    window.dispatchEvent(new Event('td:notifications'));
    await load();
  };

  if (!box) return <Spinner />;
  const categories = [...new Set(box.items.map((i) => i.category).filter((c): c is NotificationCategory => !!c))];
  const items = box.items.filter((i) => filter === 'all' || i.category === filter);

  return (
    <div className="mx-auto max-w-md space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Notifications</h1>
        {box.unread > 0 && (
          <Button variant="secondary" onClick={() => markRead({ all: true })}>
            Mark all read
          </Button>
        )}
      </div>
      {categories.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {(['all', ...categories] as const).map((c) => (
            <button
              key={c}
              onClick={() => setFilter(c)}
              className={`rounded-full border px-3 py-1 text-sm ${filter === c ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line bg-surface'}`}
            >
              {c === 'all' ? 'All' : CATEGORY[c]}
            </button>
          ))}
        </div>
      )}
      {items.length === 0 ? (
        <Card className="text-sm text-muted">Nothing here yet. We&apos;ll tell you about offers, auctions, bookings and payments.</Card>
      ) : (
        <ul className="space-y-2">
          {items.map((n) => {
            const content = (
              <Card className={`flex gap-3 ${n.read ? '' : 'border-brand-200 bg-brand-50/40'}`}>
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.read ? 'bg-transparent' : 'bg-brand-500'}`} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className={n.read ? 'font-medium' : 'font-semibold'}>
                    {n.title}
                    {!n.read && <span className="sr-only"> (unread)</span>}
                  </p>
                  <p className="text-sm text-muted">{n.body}</p>
                  <p className="mt-1 text-xs text-muted">
                    {n.category ? `${CATEGORY[n.category]} · ` : ''}
                    {ago(n.created_at)}
                  </p>
                </div>
              </Card>
            );
            return (
              <li key={n.id}>
                {n.link ? (
                  <Link
                    href={n.link}
                    onClick={() => {
                      if (!n.read) void markRead({ ids: [n.id] });
                    }}
                    className="block"
                  >
                    {content}
                  </Link>
                ) : (
                  <button className="block w-full text-left" onClick={() => !n.read && markRead({ ids: [n.id] })}>
                    {content}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
