'use client';

import type { InvoiceView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { INVOICE_KIND, InvoiceStatus, invoiceDay } from '@trust-drive/web-kit/invoices';
import { Logo } from '@trust-drive/web-kit/logo';
import { Alert, Button, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

/** Printable invoice. The shell's header and tab bar are hidden when printing. */
export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me, loading } = useSession();
  const [inv, setInv] = useState<InvoiceView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=/invoices/${id}`);
    if (me) api<{ data: InvoiceView }>(`/me/invoices/${id}`).then((r) => setInv(r.data)).catch((e) => setError(errorMessage(e)));
  }, [id, loading, me, router]);

  if (error) return <Alert>{error}</Alert>;
  if (!inv) return <Spinner />;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between print:hidden">
        <button onClick={() => router.back()} className="text-sm text-brand-600">
          ← Back
        </button>
        <Button variant="secondary" onClick={() => window.print()}>
          Print or save as PDF
        </Button>
      </div>

      <article className="space-y-5 rounded-2xl border border-line bg-white p-5 print:border-0 print:p-0">
        <header className="flex items-start justify-between gap-4">
          <div>
            <Logo className="h-10" />
            <p className="mt-1 text-xs text-muted">Trust Drive · Bengaluru</p>
          </div>
          <div className="text-right">
            <p className="text-lg font-bold">Statement of amount due</p>
            <p className="font-mono text-sm">{inv.invoice_number}</p>
            <div className="mt-1">
              <InvoiceStatus invoice={inv} />
            </div>
          </div>
        </header>

        <section className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted">Bill to</p>
            <p className="font-semibold">{inv.bill_to.name}</p>
            {inv.bill_to.address && <p className="text-muted">{inv.bill_to.address}</p>}
            {inv.bill_to.gstin && <p className="font-mono text-xs">GSTIN {inv.bill_to.gstin}</p>}
          </div>
          <div className="text-right">
            <p>
              <span className="text-muted">Issued </span>
              {invoiceDay(inv.issued_at)}
            </p>
            <p>
              <span className="text-muted">Due </span>
              <span className={inv.overdue ? 'font-semibold text-red-700' : ''}>{invoiceDay(inv.due_at)}</span>
            </p>
            {inv.paid_at && (
              <p>
                <span className="text-muted">Paid </span>
                {invoiceDay(inv.paid_at)}
              </p>
            )}
          </div>
        </section>

        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-muted">
              <th className="py-2 font-medium">Description</th>
              <th className="py-2 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-line align-top">
              <td className="py-2">
                <p className="font-medium">{INVOICE_KIND[inv.kind]}</p>
                <p className="text-muted">{inv.description}</p>
                {inv.vehicle && (
                  <p className="text-muted">
                    {inv.vehicle.title}
                    {inv.vehicle.registration ? <span className="font-mono"> · {inv.vehicle.registration}</span> : null}
                  </p>
                )}
              </td>
              <td className="py-2 text-right tabular-nums">{formatINR(inv.amount_paise)}</td>
            </tr>
            {inv.payments.map((p, i) => (
              <tr key={i} className="text-muted">
                <td className="py-1">
                  Payment received {invoiceDay(p.at)} · ref <span className="font-mono">{p.reference}</span>
                </td>
                <td className="py-1 text-right tabular-nums">−{formatINR(p.amount_paise)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line font-semibold">
              <td className="py-2">Balance due</td>
              <td className="py-2 text-right tabular-nums">{formatINR(inv.balance_paise)}</td>
            </tr>
          </tfoot>
        </table>

        {inv.status === 'issued' && (
          <p className="rounded-xl bg-canvas px-3 py-2 text-sm">
            Pay by bank transfer (NEFT/RTGS/IMPS) to the Trust Drive account in your agreement, quoting <span className="font-mono font-semibold">{inv.invoice_number}</span>. Our finance team records it against this invoice.
            {inv.kind !== 'seller_fee' && inv.overdue && ' Bidding and buying are paused until it is paid.'}
          </p>
        )}
        <p className="text-xs text-muted">{inv.tax_note}</p>
      </article>
    </div>
  );
}
