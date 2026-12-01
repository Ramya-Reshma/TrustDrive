import Link from 'next/link';

export const metadata = { title: 'Buy a car' };

export default function BuyPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Buy a used car</h1>
      <div className="rounded-2xl border border-dashed border-line bg-surface p-6 text-center">
        <p className="font-medium">Listings are coming soon</p>
        <p className="mt-1 text-sm text-muted">
          We're inspecting our first cars. The marketplace (search, filters, test drives and reservations) opens in a later release.
        </p>
        <Link href="/sell" className="mt-4 inline-block text-sm font-semibold text-brand-600">
          Have a car to sell? Start here →
        </Link>
      </div>
    </div>
  );
}
