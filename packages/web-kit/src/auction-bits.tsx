import type { DealerAuctionView } from '@trust-drive/contracts';

/** My standing in a live auction: always words and an icon, never colour alone. */
export function StandingPill({ status }: { status: DealerAuctionView['my_status'] }) {
  const map = {
    winning: { icon: '✓', text: 'Winning', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
    outbid: { icon: '!', text: 'Outbid', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
    not_bidding: { icon: '–', text: 'Not bidding', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  }[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold ${map.cls}`}>
      <span aria-hidden="true">{map.icon}</span>
      {map.text}
    </span>
  );
}

/** "12m 05s left" from the end time and the server-corrected clock. */
export function clock(endIso: string, nowMs: number): { text: string; urgent: boolean; over: boolean } {
  const s = Math.max(0, Math.floor((Date.parse(endIso) - nowMs) / 1000));
  if (s === 0) return { text: 'Ended', urgent: false, over: true };
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const text = h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return { text, urgent: s <= 120, over: false };
}
