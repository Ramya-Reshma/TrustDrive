'use client';

import type {
  InvoiceView,
  PreferencesView,
  ListingCard,
  ReservationView,
  SellerAuctionView,
  SellerCaseView,
  SellerListingView,
  SellerOfferView,
  SellerSubmissionSummary,
  TestDriveView,
} from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CarCard } from '@/components/car-card';
import { InvoiceList } from '@trust-drive/web-kit/invoices';
import { MyBankAccount } from '@trust-drive/web-kit/my-bank-account';
import { MyRtoTransfers } from '@trust-drive/web-kit/rto';
import { SavedSearches } from '@/components/saved-searches';
import { Button, Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

export default function AccountPage() {
  const router = useRouter();
  const { me, loading, logout } = useSession();
  const [requests, setRequests] = useState<SellerCaseView[] | null>(null);
  const [offers, setOffers] = useState<SellerOfferView[]>([]);
  const [reservations, setReservations] = useState<ReservationView[]>([]);
  const [drives, setDrives] = useState<TestDriveView[]>([]);
  const [wishlist, setWishlist] = useState<ListingCard[]>([]);
  const [auctions, setAuctions] = useState<SellerAuctionView[]>([]);
  const [myListings, setMyListings] = useState<SellerListingView[]>([]);
  const [invoices, setInvoices] = useState<InvoiceView[]>([]);
  const [prefs, setPrefs] = useState<PreferencesView | null>(null);
  const [submissions, setSubmissions] = useState<SellerSubmissionSummary[]>([]);

  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/account');
    if (me) {
      api<{ data: SellerCaseView[] }>('/me/sell-requests').then((r) => setRequests(r.data)).catch(() => setRequests([]));
      api<{ data: SellerOfferView[] }>('/me/offers').then((r) => setOffers(r.data)).catch(() => setOffers([]));
      api<{ data: ReservationView[] }>('/me/reservations').then((r) => setReservations(r.data)).catch(() => {});
      api<{ data: TestDriveView[] }>('/me/test-drives').then((r) => setDrives(r.data)).catch(() => {});
      api<{ data: ListingCard[] }>('/me/wishlist').then((r) => setWishlist(r.data)).catch(() => {});
      api<{ data: SellerAuctionView[] }>('/me/auctions').then((r) => setAuctions(r.data)).catch(() => {});
      api<{ data: SellerListingView[] }>('/me/listings').then((r) => setMyListings(r.data)).catch(() => {});
      api<{ data: InvoiceView[] }>('/me/invoices').then((r) => setInvoices(r.data)).catch(() => {});
      api<{ data: PreferencesView }>('/me/notification-preferences').then((r) => setPrefs(r.data)).catch(() => {});
      api<{ data: SellerSubmissionSummary[] }>('/me/listing-submissions').then((r) => setSubmissions(r.data)).catch(() => {});
    }
  }, [loading, me, router]);

  if (loading || !me) return <Spinner />;

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Account</h1>
      <Card className="flex items-center justify-between">
        <div>
          <p className="font-medium">{me.name ?? 'Trust Drive user'}</p>
          <p className="text-sm text-muted">{me.phone_masked}</p>
        </div>
        <Button
          variant="secondary"
          onClick={async () => {
            await logout();
            router.replace('/');
          }}
        >
          Sign out
        </Button>
      </Card>

      {submissions.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">My TrustDrive listings</h2>
          {submissions.map((s) => (
            <Link key={s.id} href={`/my-submissions/${s.id}`}>
              <Card className="flex items-center justify-between gap-2 hover:border-brand-500">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{s.title}</p>
                  <p className="text-xs text-muted">
                    {s.td_number} · {s.final_price_paise ? `agreed ${formatINR(s.final_price_paise)}` : `expected ${formatINR(s.expected_price_paise)}`}
                  </p>
                </div>
                <StatusBadge status={s.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}

      {invoices.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Invoices</h2>
          <InvoiceList invoices={invoices} />
        </section>
      )}

      {reservations.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">My reservations</h2>
          {reservations.map((r) => (
            <Link key={r.id} href={`/reservations/${r.id}`}>
              <Card className="flex items-center justify-between hover:border-brand-500">
                <div>
                  <p className="font-semibold">{r.listing_title}</p>
                  <p className="text-xs text-muted">
                    {r.reservation_number} · {formatINR(r.price_snapshot_paise)}
                  </p>
                </div>
                <StatusBadge status={r.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}

      {drives.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Test drives</h2>
          {drives.map((d) => (
            <Card key={d.id} className="flex items-center justify-between">
              <div>
                <Link href={`/cars/${d.listing_slug}`} className="font-semibold text-brand-700">
                  {d.listing_title}
                </Link>
                <p className="text-xs text-muted">
                  {new Date(d.slot_start).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
                  {d.hub ? ` · ${d.hub}` : ''}
                </p>
              </div>
              <StatusBadge status={d.status} />
            </Card>
          ))}
        </section>
      )}

      {wishlist.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Wishlist</h2>
          <ul className="grid gap-3">
            {wishlist.map((c) => (
              <li key={c.id}>
                <CarCard car={c} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {myListings.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">My car listings</h2>
          {myListings.map((l) => (
            <Link key={l.id} href={`/my-listings/${l.id}`}>
              <Card className="flex items-center justify-between hover:border-brand-500">
                <div>
                  <p className="font-semibold">{l.title}</p>
                  <p className="text-xs text-muted">
                    {l.listing_number} · {formatINR(l.price_paise)}
                    {l.agreement ? '' : ' · agreement needed'}
                  </p>
                </div>
                <StatusBadge status={!l.agreement && l.status === 'draft' ? 'your_action' : l.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}

      {auctions.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Dealer auctions for my car</h2>
          {auctions.map((a) => (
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

      <Link href="/partners">
        <Card className="text-sm hover:border-brand-500">
          <span className="font-semibold text-brand-700">Dealer partner?</span> Apply or bid on auctions →
        </Card>
      </Link>

      {offers.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Offers for my car</h2>
          {offers.map((o) => (
            <Link key={o.id} href={`/offers/${o.id}`}>
              <Card className="flex items-center justify-between hover:border-brand-500">
                <div>
                  <p className="text-lg font-bold text-brand-700">{formatINR(o.amount_paise)}</p>
                  <p className="text-xs text-muted">
                    {o.registration} · valid until {new Date(o.valid_until).toLocaleString('en-IN')}
                  </p>
                </div>
                <StatusBadge status={o.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="font-semibold">My sell requests</h2>
        {requests === null ? (
          <Spinner />
        ) : requests.length === 0 ? (
          <Card className="text-sm text-muted">
            No requests yet.{' '}
            <Link href="/sell" className="font-semibold text-brand-600">
              Sell your car
            </Link>
          </Card>
        ) : (
          requests.map((r) => (
            <Card key={r.id} className="flex items-center justify-between">
              <div>
                <p className="font-mono font-semibold">{r.registration}</p>
                <p className="text-xs text-muted">
                  {r.case_number} · {r.city} · {new Date(r.created_at).toLocaleDateString('en-IN')}
                </p>
              </div>
              <StatusBadge status={r.status} />
            </Card>
          ))
        )}
      </section>
      <p className="text-sm text-muted">
        Want buyers to see your car?{' '}
        <Link href="/sell/listing" className="font-semibold text-brand-600">
          List it with TrustDrive
        </Link>
      </p>
      <SavedSearches />

      <MyRtoTransfers uploadContext="vehicle_document" />

      <MyBankAccount name={me.name} />

      {prefs && <Preferences prefs={prefs} onChange={setPrefs} />}
    </div>
  );
}

function Preferences({ prefs, onChange }: { prefs: PreferencesView; onChange: (p: PreferencesView) => void }) {
  const [saving, setSaving] = useState(false);
  const set = async (next: { whatsapp: boolean; sms: boolean }) => {
    setSaving(true);
    try {
      onChange((await api<{ data: PreferencesView }>('/me/notification-preferences', { method: 'PUT', json: next })).data);
    } finally {
      setSaving(false);
    }
  };
  const row = (key: 'whatsapp' | 'sms', label: string, hint: string) => (
    <label className="flex items-center justify-between gap-3 py-2">
      <span>
        <span className="block font-medium">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        className="h-5 w-9 shrink-0 accent-brand-600"
        checked={prefs[key]}
        disabled={saving}
        onChange={(e) => set({ whatsapp: prefs.whatsapp, sms: prefs.sms, [key]: e.target.checked })}
      />
    </label>
  );
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">How we reach you</h2>
      <Card className="divide-y divide-line">
        <div className="flex items-center justify-between py-2">
          <span>
            <span className="block font-medium">In the app</span>
            <span className="block text-xs text-muted">Always on: everything appears under the bell.</span>
          </span>
          <span className="text-xs font-medium text-muted">Always</span>
        </div>
        {row('whatsapp', 'WhatsApp', 'Updates on offers, bookings and payments.')}
        {row('sms', 'SMS', 'Used when WhatsApp is off.')}
        <p className="pt-2 text-xs text-muted">Deadlines, confirmations and overdue payments are always also sent by SMS.</p>
      </Card>
    </section>
  );
}
