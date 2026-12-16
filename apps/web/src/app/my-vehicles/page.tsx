'use client';

import type { SellerAuctionView, SellerCaseView, SellerListingView, SellerSubmissionSummary } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';

type Data = {
  requests: SellerCaseView[];
  submissions: SellerSubmissionSummary[];
  listings: SellerListingView[];
  auctions: SellerAuctionView[];
};

/** Sell mode: every car a seller gave us, with where it is now, grouped by the way it is being sold. */
export default function MyVehiclesPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [data, setData] = useState<Data | null>(null);

  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/my-vehicles');
  }, [loading, me, router]);
  useEffect(() => {
    if (!me) return;
    const get = <T,>(path: string) => api<{ data: T[] }>(path).then((r) => r.data).catch(() => [] as T[]);
    void Promise.all([
      get<SellerCaseView>('/me/sell-requests'),
      get<SellerSubmissionSummary>('/me/listing-submissions'),
      get<SellerListingView>('/me/listings'),
      get<SellerAuctionView>('/me/auctions'),
    ]).then(([requests, submissions, listings, auctions]) => setData({ requests, submissions, listings, auctions }));
  }, [me]);

  if (loading || !me || !data) return <Spinner />;
  const none = !data.requests.length && !data.submissions.length && !data.listings.length && !data.auctions.length;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">My vehicles</h1>
      {none && (
        <Card>
          <p className="text-sm text-muted">You have not given us a car yet.</p>
          <Link href="/sell" className="mt-2 inline-block text-sm font-semibold text-brand-700">
            Sell a car
          </Link>
        </Card>
      )}

      {data.submissions.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Listed with TrustDrive</h2>
          {data.submissions.map((s) => (
            <Link key={s.id} href={`/my-submissions/${s.id}`}>
              <Card className="flex items-center justify-between gap-2 hover:border-brand-500">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{s.title}</p>
                  <p className="text-xs text-muted">
                    {s.td_number} · {s.final_price_paise ? `agreed ${formatINR(s.final_price_paise)}` : `expected ${formatINR(s.expected_price_paise)}`}
                  </p>
                  <p className="text-xs text-muted">{s.status_label}</p>
                </div>
                <StatusBadge status={s.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}

      {data.listings.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Live listings</h2>
          {data.listings.map((l) => (
            <Link key={l.id} href={`/my-listings/${l.id}`}>
              <Card className="flex items-center justify-between hover:border-brand-500">
                <div>
                  <p className="font-semibold">{l.title}</p>
                  <p className="text-xs text-muted">
                    {l.listing_number} · {formatINR(l.price_paise)} · {l.enquiries} enquiries · {l.test_drives} test drives
                    {l.agreement ? '' : ' · agreement needed'}
                  </p>
                </div>
                <StatusBadge status={!l.agreement && l.status === 'draft' ? 'your_action' : l.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}

      {data.requests.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Sell to Trust Drive</h2>
          {data.requests.map((r) => (
            <Card key={r.id} className="flex items-center justify-between">
              <div>
                <p className="font-mono font-semibold">{r.registration}</p>
                <p className="text-xs text-muted">
                  {r.case_number} · {r.city} · {new Date(r.created_at).toLocaleDateString('en-IN')}
                </p>
              </div>
              <StatusBadge status={r.status} />
            </Card>
          ))}
        </section>
      )}

      {data.auctions.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Dealer bids on my car</h2>
          {data.auctions.map((a) => (
            <Link key={a.id} href={`/auctions/${a.id}`}>
              <Card className="flex items-center justify-between hover:border-brand-500">
                <div>
                  <p className="font-mono font-semibold">{a.registration}</p>
                  <p className="text-xs text-muted">
                    {a.auction_number}
                    {a.top_bid_paise ? ` · best bid ${formatINR(a.top_bid_paise)}` : ''}
                  </p>
                </div>
                <StatusBadge status={a.status === 'awaiting_seller' ? 'your_decision' : a.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}
    </div>
  );
}
