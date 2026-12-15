'use client';

import type { DealerAuctionView, DealerVehicleInfoView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { Card } from '@trust-drive/web-kit/ui';
import { useLang } from '@/i18n';
import { day, named } from '@trust-drive/partners-kit/format';
import { historyLine } from '@trust-drive/partners-kit/history';

/** The inspection report, with the server's codes written out in the dealer's language. */
export function Report({ report, info }: { report: NonNullable<DealerAuctionView['report']>; info: DealerVehicleInfoView | null }) {
  const { t } = useLang();
  const r = t.auction.report;
  const damages = info?.report?.damages ?? [];
  const tyres = info?.report?.tyres ?? [];
  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-bold">{r.title}</h2>
      {report.red_flags.length > 0 && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-800">
          <p className="font-bold">{r.problems}</p>
          <ul className="list-disc pl-5">
            {report.red_flags.map((code) => (
              <li key={code}>{named(r.flags, code)}</li>
            ))}
          </ul>
        </div>
      )}
      <dl className="space-y-2">
        {report.sections.map((s) => (
          <div key={s.code} className="flex items-center justify-between gap-3">
            <dt className="min-w-0">{r.sections[s.code] ?? s.label}</dt>
            <dd className={`shrink-0 rounded-lg px-2 py-0.5 font-bold tabular-nums ${s.score >= 7 ? 'bg-emerald-50 text-emerald-800' : s.score >= 4 ? 'bg-amber-50 text-amber-900' : 'bg-red-50 text-red-800'}`}>{s.score.toFixed(1)}</dd>
          </div>
        ))}
      </dl>
      {damages.length > 0 && (
        <div>
          <h3 className="font-bold">{r.damages}</h3>
          <ul className="mt-1 divide-y divide-line">
            {damages.map((d, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-x-3 py-1.5">
                <span>{named(r.panel, d.panel)}</span>
                <span className="ml-auto text-right text-muted">
                  {named(r.damage, d.type)}, {named(r.severity, d.severity)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {tyres.length > 0 && (
        <div>
          <h3 className="font-bold">{r.tyres}</h3>
          <ul className="mt-1 grid grid-cols-2 gap-1.5">
            {tyres.map((tyre) => (
              <li key={tyre.position} className="rounded-lg bg-canvas px-2 py-1.5">
                <span className="block text-sm text-muted">{named(r.tyre, tyre.position)}</span>
                <span className="font-semibold">{tyre.tread_mm !== null ? r.mm(tyre.tread_mm) : r.noDepth}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {info?.report?.notes && (
        <div>
          <h3 className="font-bold">{r.notes}</h3>
          <p className="mt-1 whitespace-pre-line break-words">{info.report.notes}</p>
        </div>
      )}
    </Card>
  );
}

/** Fines, ownership, insurance, loan and the car's history. */
export function Papers({ info }: { info: DealerVehicleInfoView }) {
  const { t } = useLang();
  const p = t.auction.papers;
  const c = info.challan;
  const reg = info.registration;
  const rows = [
    [p.challans, !c ? p.notChecked : c.status === 'clear' ? p.noChallans : c.status === 'pending' ? p.challansPending(c.count, formatINR(c.total_paise)) : p.notDone],
    [p.owner, reg?.owner_serial != null ? String(reg.owner_serial) : p.notChecked],
    [p.insurance, reg?.insurance_valid_until ? day(reg.insurance_valid_until, t) : p.notChecked],
    [p.loan, reg ? (reg.hypothecated ? p.loanYes : p.loanNo) : p.notChecked],
    [p.service, info.service_history.known ? p.onFile : p.notOnFile],
  ];
  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-bold">{p.title}</h2>
      <dl className="space-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-3">
            <dt className="text-muted">{label}</dt>
            <dd className="ml-auto text-right font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {info.history.length > 0 && (
        <>
          <h3 className="font-bold">{p.timeline}</h3>
          <ol className="space-y-2 border-l-2 border-line pl-3">
            {info.history.map((h, i) => {
              const line = historyLine(h, t);
              return (
                <li key={i}>
                  <p className="font-medium">{line.title}</p>
                  <p className="text-sm text-muted">{[day(h.at, t), line.detail].filter(Boolean).join(', ')}</p>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </Card>
  );
}
