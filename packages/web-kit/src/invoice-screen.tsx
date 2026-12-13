'use client';

import type { InvoiceView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { InvoiceStatus, invoiceDay } from './invoices';
import { Logo } from './logo';
import { Alert, Button, Spinner } from './ui';
import { api } from './api';
import { useSession } from './session';
import { useKitText } from './text';

/** Printable invoice. The shell's header and tab bar are hidden when printing. */
export function InvoiceScreen() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me, loading } = useSession();
  const text = useKitText();
  const t = text.invoices;
  const day = (iso: string) => invoiceDay(iso, text.locale);
  const [inv, setInv] = useState<InvoiceView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=/invoices/${id}`);
    if (me) api<{ data: InvoiceView }>(`/me/invoices/${id}`).then((r) => setInv(r.data)).catch((e) => setError(text.error(e)));
  }, [id, loading, me, router, text]);

  if (error) return <Alert>{error}</Alert>;
  if (!inv) return <Spinner label={text.loading} />;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button onClick={() => router.back()} className="min-h-11 whitespace-nowrap text-sm text-brand-600">
          ← {text.back}
        </button>
        <Button variant="secondary" onClick={() => window.print()}>
          {t.print}
        </Button>
      </div>

      <article className="space-y-5 rounded-2xl border border-line bg-white p-5 print:border-0 print:p-0">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <Logo className="h-10" />
            <p className="mt-1 text-xs text-muted">{t.company}</p>
          </div>
          {/* Drops under the logo when a long heading does not fit beside it (Tamil on a narrow phone). */}
          <div className="ml-auto text-right">
            <p className="text-lg font-bold">{t.heading}</p>
            <p className="font-mono text-sm">{inv.invoice_number}</p>
            <div className="mt-1">
              <InvoiceStatus invoice={inv} />
            </div>
          </div>
        </header>

        <section className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted">{t.billTo}</p>
            <p className="font-semibold">{inv.bill_to.name}</p>
            {inv.bill_to.address && <p className="text-muted">{inv.bill_to.address}</p>}
            {inv.bill_to.gstin && <p className="font-mono text-xs">GSTIN {inv.bill_to.gstin}</p>}
          </div>
          <div className="text-right">
            <p>
              <span className="text-muted">{t.issued} </span>
              {day(inv.issued_at)}
            </p>
            <p>
              <span className="text-muted">{t.due} </span>
              <span className={inv.overdue ? 'font-semibold text-red-700' : ''}>{day(inv.due_at)}</span>
            </p>
            {inv.paid_at && (
              <p>
                <span className="text-muted">{t.paid} </span>
                {day(inv.paid_at)}
              </p>
            )}
          </div>
        </section>

        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-muted">
              <th className="py-2 font-medium">{t.description}</th>
              <th className="py-2 text-right font-medium">{t.amount}</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-line align-top">
              <td className="py-2">
                <p className="font-medium">{t.kinds[inv.kind]}</p>
                <p className="text-muted">{inv.description}</p>
                {inv.vehicle && (
                  <p className="text-muted">
                    {inv.vehicle.title}
                    {inv.vehicle.registration ? <span className="font-mono"> · {inv.vehicle.registration}</span> : null}
                  </p>
                )}
              </td>
              <td className="whitespace-nowrap py-2 pl-2 text-right tabular-nums">{formatINR(inv.amount_paise)}</td>
            </tr>
            {inv.payments.map((p, i) => (
              <tr key={i} className="text-muted">
                <td className="py-1">
                  {t.paymentReceived(day(p.at))} <span className="font-mono">{p.reference}</span>
                </td>
                <td className="whitespace-nowrap py-1 pl-2 text-right tabular-nums">−{formatINR(p.amount_paise)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line font-semibold">
              <td className="py-2">{t.balanceDue}</td>
              <td className="whitespace-nowrap py-2 pl-2 text-right tabular-nums">{formatINR(inv.balance_paise)}</td>
            </tr>
          </tfoot>
        </table>

        {inv.status === 'issued' && (
          <p className="rounded-xl bg-canvas px-3 py-2 text-sm">
            {t.howToPayBefore} <span className="font-mono font-semibold">{inv.invoice_number}</span>. {t.howToPayAfter}
            {inv.kind !== 'seller_fee' && inv.overdue && ` ${t.paused}`}
          </p>
        )}
        <p className="text-xs text-muted">{inv.tax_note}</p>
      </article>
    </div>
  );
}
