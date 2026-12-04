import type { ListingCard } from '@trust-drive/contracts';
import { emiPaise, formatINR, formatLakh } from '@trust-drive/domain';
import Link from 'next/link';

/** Indicative EMI: 80% financed over 60 months at 10.5% p.a. (shown as "from"). */
export function indicativeEmi(pricePaise: number) {
  // Rounded up to whole rupees for display.
  return Math.ceil(emiPaise(Math.round(pricePaise * 0.8), 1050, 60) / 100) * 100;
}

export function CarCard({ car }: { car: ListingCard }) {
  return (
    <Link href={`/cars/${car.slug}`} className="group block overflow-hidden rounded-2xl border border-line bg-surface hover:border-brand-500">
      <div className="relative aspect-[4/3] bg-canvas">
        {car.cover_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={car.cover_url} alt={car.title} className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-muted">Photos coming soon</div>
        )}
        <span className="absolute left-2 top-2 rounded-full bg-brand-500 px-2 py-0.5 text-xs font-semibold text-white">✓ {car.score.toFixed(1)}/10</span>
        {car.status === 'reserved' && <span className="absolute right-2 top-2 rounded-full bg-ink px-2 py-0.5 text-xs font-semibold text-white">Reserved</span>}
        {car.channel === 'owner' && car.status !== 'reserved' && (
          <span className="absolute right-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-xs font-semibold text-ink">Sold by owner</span>
        )}
      </div>
      <div className="space-y-1 p-3">
        <p className="font-semibold group-hover:text-brand-700">{car.title}</p>
        <p className="text-xs text-muted">
          {[car.km !== null ? `${car.km.toLocaleString('en-IN')} km` : null, car.fuel, car.transmission, car.city].filter(Boolean).join(' · ')}
        </p>
        <div className="flex items-end justify-between pt-1">
          <p className="text-lg font-bold">{formatLakh(car.price_paise)}</p>
          <p className="text-xs text-muted">EMI from {formatINR(indicativeEmi(car.price_paise))}/mo</p>
        </div>
      </div>
    </Link>
  );
}
