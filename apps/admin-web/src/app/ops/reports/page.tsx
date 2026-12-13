'use client';

import type { AuctionReportView, DealerPerformanceRow, ReportSummary, StockAgeingRow, VehicleMarginRow } from '@trust-drive/contracts';
import { formatINR, formatLakh } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Card, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const IST = 330 * 60_000;
const istDay = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
const monthStart = () => `${istDay(new Date()).slice(0, 8)}01`;

/** Headline figure: a number, not a chart. */
function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card className="space-y-0.5">
      <p className="text-xs text-muted">{label}</p>
      <p className="text-xl font-bold tabular-nums">{value}</p>
      {sub && <p className="text-xs text-muted">{sub}</p>}
    </Card>
  );
}

/**
 * Single-series horizontal bars: one hue (brand green), value labelled at the bar end, hover tooltip,
 * 4px rounded data end, recessive track. The label column carries identity, so no legend is needed.
 */
function Bars({ rows, format }: { rows: { label: string; value: number; tip?: string }[]; format: (v: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2" role="list">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[7.5rem_1fr] items-center gap-2 text-sm" title={r.tip ?? `${r.label}: ${format(r.value)}`}>
          <span className="truncate text-muted">{r.label}</span>
          <span className="flex items-center gap-2">
            <span className="h-3 flex-1 rounded-r bg-canvas">
              <span className="block h-3 rounded-r bg-brand-500" style={{ width: `${(r.value / max) * 100}%`, minWidth: r.value > 0 ? 3 : 0 }} />
            </span>
            <span className="w-20 text-right font-medium tabular-nums">{format(r.value)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const money = (p: number) => (Math.abs(p) >= 1_00_000_00 ? formatLakh(p) : formatINR(p));

export default function ReportsPage() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(istDay(new Date()));
  const [summary, setSummary] = useState<ReportSummary | null>(null);
  const [margins, setMargins] = useState<VehicleMarginRow[]>([]);
  const [ageing, setAgeing] = useState<StockAgeingRow[]>([]);
  const [dealers, setDealers] = useState<DealerPerformanceRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const q = `from=${from}&to=${to}`;
      const [s, m, a, d] = await Promise.all([
        api<{ data: ReportSummary }>(`/ops/reports/summary?${q}`),
        api<{ data: VehicleMarginRow[] }>(`/ops/reports/vehicle-margins?${q}`),
        api<{ data: StockAgeingRow[] }>('/ops/reports/stock-ageing'),
        api<{ data: DealerPerformanceRow[] }>('/ops/reports/dealers'),
      ]);
      setSummary(s.data);
      setMargins(m.data);
      setAgeing(a.data);
      setDealers(d.data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [from, to]);
  useEffect(() => {
    void load();
  }, [load]);

  const incomeTotal = summary?.income.reduce((s, r) => s + r.amount_paise, 0) ?? 0;
  const carsSold = summary?.sales.reduce((s, r) => s + r.cars, 0) ?? 0;
  const buckets = (['0-30', '31-60', '61-90', '90+'] as const).map((b) => ({
    label: `${b} days`,
    value: ageing.filter((u) => u.bucket === b).length,
    tip: `${ageing.filter((u) => u.bucket === b).length} car(s), ${formatINR(ageing.filter((u) => u.bucket === b).reduce((s, u) => s + u.cost_paise, 0))} tied up`,
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-xl font-bold">Reports</h1>
        <div className="flex items-center gap-2 text-sm">
          <Input type="date" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          <span className="text-muted">to</span>
          <Input type="date" aria-label="To" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      <AuctionReport from={from} to={to} />
      {!summary ? (
        <Spinner />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label="Seller leads" value={String(summary.funnel.leads)} sub={`${summary.funnel.completed} completed`} />
            <Stat label="Cars sold" value={String(carsSold)} sub="all channels" />
            <Stat label="Income" value={money(incomeTotal)} sub="sales, fees, penalties" />
            <Stat label="Contribution" value={money(summary.contribution_paise)} sub="income − cost of sales − direct costs" />
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <Card className="space-y-3">
              <h2 className="font-semibold">Seller funnel</h2>
              <Bars
                format={(v) => String(v)}
                rows={[
                  { label: 'Leads', value: summary.funnel.leads },
                  { label: 'Inspected', value: summary.funnel.inspected },
                  { label: 'Valued', value: summary.funnel.valued },
                  { label: 'Route chosen', value: summary.funnel.routed },
                  { label: 'Completed', value: summary.funnel.completed },
                ]}
              />
            </Card>
            <Card className="space-y-3">
              <h2 className="font-semibold">Cars sold by channel</h2>
              <Bars format={(v) => String(v)} rows={summary.sales.map((s) => ({ label: s.channel, value: s.cars, tip: `${s.channel}: ${s.cars} car(s), ${formatINR(s.value_paise)}` }))} />
              <p className="text-xs text-muted">
                Auctions ended {summary.auctions.ended} · sold {summary.auctions.sold} · no sale {summary.auctions.no_sale} · {summary.auctions.avg_bidders} bidders on average
              </p>
            </Card>
            <Card className="space-y-2">
              <h2 className="font-semibold">Income and costs</h2>
              <table className="w-full text-sm">
                <tbody>
                  {summary.income.map((r) => (
                    <tr key={r.code} className="border-b border-line">
                      <td className="py-1.5 text-muted">
                        {r.code} {r.name}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{formatINR(r.amount_paise)}</td>
                    </tr>
                  ))}
                  <tr className="border-b border-line">
                    <td className="py-1.5 text-muted">Cost of cars sold</td>
                    <td className="py-1.5 text-right tabular-nums">−{formatINR(summary.cost_of_sales_paise)}</td>
                  </tr>
                  <tr className="border-b border-line">
                    <td className="py-1.5 text-muted">Direct costs (inspection, logistics, RTO, fees)</td>
                    <td className="py-1.5 text-right tabular-nums">−{formatINR(summary.direct_costs_paise)}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 font-semibold">Contribution</td>
                    <td className="py-1.5 text-right font-semibold tabular-nums">{formatINR(summary.contribution_paise)}</td>
                  </tr>
                </tbody>
              </table>
              <p className="text-xs text-muted">From the ledger by accounting date. GST not included (decision D2 pending).</p>
            </Card>
            <Card className="space-y-3">
              <h2 className="font-semibold">Unsold stock by age ({ageing.length})</h2>
              <Bars format={(v) => String(v)} rows={buckets} />
              <p className="text-xs text-muted">Capital tied up: {formatINR(ageing.reduce((s, u) => s + u.cost_paise, 0))}</p>
            </Card>
          </div>

          <Card className="space-y-2 overflow-x-auto">
            <h2 className="font-semibold">Margin per car sold</h2>
            <p className="text-xs text-muted">Predicted = valuation at purchase (direct purchases only). Actual = everything posted to the car in the ledger.</p>
            {margins.length === 0 ? (
              <p className="text-sm text-muted">No cars sold in this period.</p>
            ) : (
              <table className="w-full min-w-[34rem] text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted">
                    <th className="py-1 font-medium">Car</th>
                    <th className="py-1 font-medium">Sold via</th>
                    <th className="py-1 text-right font-medium">Days</th>
                    <th className="py-1 text-right font-medium">Predicted</th>
                    <th className="py-1 text-right font-medium">Actual</th>
                    <th className="py-1 text-right font-medium">Variance</th>
                  </tr>
                </thead>
                <tbody>
                  {margins.map((m) => (
                    <tr key={m.vehicle_id + m.sold_at} className="border-t border-line">
                      <td className="py-1.5">
                        <Link href={`/ops/vehicles/${m.vehicle_id}`} className="font-medium text-brand-700">
                          {m.title}
                        </Link>
                        <span className="block font-mono text-xs text-muted">{m.registration}</span>
                      </td>
                      <td className="py-1.5">{m.sold_via}</td>
                      <td className="py-1.5 text-right tabular-nums">{m.days_in_stock ?? '—'}</td>
                      <td className="py-1.5 text-right tabular-nums">{m.predicted_margin_paise === null ? '—' : formatINR(m.predicted_margin_paise)}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatINR(m.realized_contribution_paise)}</td>
                      <td className="py-1.5 text-right tabular-nums">{m.variance_paise === null ? '—' : `${m.variance_paise >= 0 ? '+' : ''}${formatINR(m.variance_paise)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <Card className="space-y-2 overflow-x-auto">
            <h2 className="font-semibold">Dealers</h2>
            {dealers.length === 0 ? (
              <p className="text-sm text-muted">No dealers yet.</p>
            ) : (
              <table className="w-full min-w-[34rem] text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted">
                    <th className="py-1 font-medium">Dealer</th>
                    <th className="py-1 text-right font-medium">Invited</th>
                    <th className="py-1 text-right font-medium">Bid on</th>
                    <th className="py-1 text-right font-medium">Won</th>
                    <th className="py-1 text-right font-medium">Trade buys</th>
                    <th className="py-1 text-right font-medium">Strikes</th>
                    <th className="py-1 text-right font-medium">Fees billed</th>
                    <th className="py-1 text-right font-medium">Owes</th>
                  </tr>
                </thead>
                <tbody>
                  {dealers.map((d) => (
                    <tr key={d.organisation_id} className="border-t border-line">
                      <td className="py-1.5">
                        {d.dealer} <span className="text-xs text-muted">({d.status})</span>
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{d.invited}</td>
                      <td className="py-1.5 text-right tabular-nums">{d.bid_on}</td>
                      <td className="py-1.5 text-right tabular-nums">{d.won}</td>
                      <td className="py-1.5 text-right tabular-nums">{d.trade_bought}</td>
                      <td className="py-1.5 text-right tabular-nums">{d.strikes}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatINR(d.fees_billed_paise)}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatINR(d.owed_paise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

/** Dealer auctions: conversion, depth of bidding, price against reserve, re-auctions, negotiation, payment speed, top dealers. */
function AuctionReport({ from, to }: { from: string; to: string }) {
  const [r, setR] = useState<AuctionReportView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setErr(null);
    api<{ data: AuctionReportView }>(`/ops/reports/auctions?from=${from}&to=${to}`)
      .then((x) => setR(x.data))
      .catch((e) => setErr(errorMessage(e)));
  }, [from, to]);
  const pct = (n: number | null) => (n === null ? '—' : `${n}%`);
  if (err) return <Alert>{err}</Alert>;
  if (!r) return null;
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Dealer auctions</h2>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Sold / scheduled" value={`${r.sold} / ${r.scheduled}`} sub={`conversion ${pct(r.conversion_pct)}`} />
        <Stat label="Bids per car" value={r.avg_bids_per_car === null ? '—' : String(r.avg_bids_per_car)} sub={`${r.avg_dealers_per_auction ?? '—'} dealers per auction`} />
        <Stat label="Price vs reserve" value={pct(r.price_vs_reserve_pct)} sub="average sale ÷ reserve" />
        <Stat label="Re-auction rate" value={pct(r.re_auction_rate_pct)} sub="auctions that were a relaunch" />
        <Stat label="Negotiations" value={String(r.negotiation_started)} sub={`${pct(r.negotiation_success_pct)} ended in a sale`} />
        <Stat label="Time to payment" value={r.avg_hours_to_payment === null ? '—' : `${r.avg_hours_to_payment} h`} sub="after the dealer confirms" />
      </div>
      {r.top_dealers.length > 0 && (
        <div className="rounded-2xl border border-line bg-surface p-3">
          <h3 className="text-sm font-semibold">Top dealers</h3>
          <ul className="mt-1 text-sm">
            {r.top_dealers.map((d) => (
              <li key={d.dealer} className="flex justify-between py-0.5">
                <span>{d.dealer}</span>
                <span className="text-muted">
                  {d.wins} win{d.wins === 1 ? '' : 's'} · {formatINR(d.volume_paise)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
