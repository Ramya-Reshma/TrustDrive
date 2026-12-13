'use client';

import type { InvoiceView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { Card } from './ui';
import { useKitText } from './text';

export const INVOICE_KIND: Record<InvoiceView['kind'], string> = {
  dealer_fee: "Buyer's premium",
  seller_fee: 'Success fee',
  vehicle_sale: 'Vehicle',
};

const day = (iso: string, locale = 'en-IN') => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** Status with an icon and a word, never colour alone. */
export function InvoiceStatus({ invoice }: { invoice: Pick<InvoiceView, 'status' | 'overdue'> }) {
  const t = useKitText().invoices;
  const s = invoice.status === 'paid' ? 'paid' : invoice.status === 'cancelled' ? 'cancelled' : invoice.overdue ? 'overdue' : 'due';
  const look = {
    paid: { cls: 'bg-emerald-50 text-emerald-700', icon: 'M5 12.5 10 17l9-10' },
    due: { cls: 'bg-amber-50 text-amber-800', icon: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z' },
    overdue: { cls: 'bg-red-50 text-red-700', icon: 'M12 8v5m0 3.5v.5M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z' },
    cancelled: { cls: 'bg-slate-100 text-slate-600', icon: 'M6 6l12 12M18 6 6 18' },
  }[s];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${look.cls}`}>
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={look.icon} />
      </svg>
      {t.status[s]}
    </span>
  );
}

export function InvoiceList({ invoices, empty }: { invoices: InvoiceView[]; empty?: string }) {
  const text = useKitText();
  const t = text.invoices;
  if (!invoices.length) return empty ? <Card className="text-sm text-muted">{empty}</Card> : null;
  return (
    <div className="space-y-2">
      {invoices.map((i) => (
        <Link key={i.id} href={`/invoices/${i.id}`} className="block">
          <Card className="flex items-center justify-between gap-3 hover:border-brand-500">
            <div className="min-w-0">
              <p className="truncate font-semibold">
                {t.kinds[i.kind]}
                {i.vehicle?.registration ? <span className="font-mono font-normal text-muted"> · {i.vehicle.registration}</span> : null}
              </p>
              <p className="text-xs text-muted">
                {i.invoice_number} · {i.status === 'paid' && i.paid_at ? t.paidOn(day(i.paid_at, text.locale)) : t.dueOn(day(i.due_at, text.locale))}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-semibold tabular-nums">{formatINR(i.status === 'issued' ? i.balance_paise : i.amount_paise)}</p>
              <InvoiceStatus invoice={i} />
            </div>
          </Card>
        </Link>
      ))}
    </div>
  );
}

export { day as invoiceDay };
