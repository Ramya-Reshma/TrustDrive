'use client';

import type { DealerAuctionView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useLang } from '@/i18n';
import { countdown, dateTime } from '@trust-drive/partners-kit/format';
import { carFacts } from '@trust-drive/partners-kit/car';
import { standing } from '@trust-drive/partners-kit/standing';
import { ClockIcon } from './icons';

/** One car in a list: photo, what it is, the price now, the time left and where the dealer stands. */
export function AuctionCard({ a, now }: { a: DealerAuctionView; now: number }) {
  const { t } = useLang();
  const running = a.status === 'scheduled' || a.status === 'live';
  const upcoming = running && Date.parse(a.start_at) > now;
  const time = countdown(a.end_at, now, t);
  const bidding = a.format === 'live' && a.current_bid_paise !== null;
  const price = a.award ? a.award.amount_paise : bidding ? a.current_bid_paise! : a.start_price_paise;
  const line = standing(a, running && (upcoming || !time.over));

  return (
    <Link href={`/auctions/${a.id}`} className="block h-full">
      <article className="h-full overflow-hidden rounded-2xl border border-line bg-surface hover:border-brand-500">
        <div className="relative aspect-[16/10] bg-canvas">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {a.photos[0] && <img src={a.photos[0].url} alt="" className="h-full w-full object-cover" />}
          {a.report && <span className="absolute right-2 top-2 rounded-full bg-brand-600 px-2 py-0.5 text-xs font-bold text-white">{t.auction.outOfTen(a.report.overall_score.toFixed(1))}</span>}
          {a.watching && <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-xs font-semibold text-white">★ {t.auctions.saved}</span>}
        </div>
        <div className="space-y-1.5 p-3">
          <h3 className="font-bold leading-snug">{a.title}</h3>
          <p className="text-sm text-muted">{carFacts(a, t)}</p>
          <p className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold ${a.format === 'live' ? 'bg-emerald-50 text-emerald-800' : 'bg-ink text-white'}`}>{t.auction.mode[a.format]}</p>
          <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
            <p>
              <span className="block text-sm text-muted">{a.award ? t.auctions.tabs.won : bidding ? t.auctions.currentBid : t.auctions.startsAt}</span>
              <span className="text-xl font-extrabold tabular-nums">{formatINR(price)}</span>
            </p>
            {!a.award && (
              <p className={`inline-flex items-center gap-1 text-sm font-semibold ${running && !upcoming && time.urgent ? 'text-red-700' : running ? 'text-brand-700' : 'text-muted'}`}>
                {running && <ClockIcon />}
                {upcoming ? t.auctions.opens(dateTime(a.start_at, t)) : running && !time.over ? t.time.left(time.text) : t.auctions.closed}
              </p>
            )}
          </div>
          {line && line !== 'notBidding' && (
            <p className={`rounded-lg px-2 py-1 text-sm font-semibold ${line === 'winning' || line === 'waiting' ? 'bg-emerald-50 text-emerald-800' : line === 'outbid' ? 'bg-amber-50 text-amber-900' : 'bg-canvas text-ink'}`}>{t.auction.standing[line]}</p>
          )}
        </div>
      </article>
    </Link>
  );
}
