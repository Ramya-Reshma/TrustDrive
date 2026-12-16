'use client';

import { emiPaise, formatINR } from '@trust-drive/domain';
import { Card } from '@trust-drive/web-kit/ui';
import { useId, useState } from 'react';

/** Indicative yearly rate, the same one the "EMI from" figure uses. */
const RATE_BPS = 1050;
const MIN_LOAN = 1_00_000;

function Slider({
  label,
  value,
  shown,
  min,
  max,
  step,
  minLabel,
  maxLabel,
  onChange,
}: {
  label: string;
  value: number;
  shown: string;
  min: number;
  max: number;
  step: number;
  minLabel: string;
  maxLabel: string;
  onChange: (v: number) => void;
}) {
  const id = useId();
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <output htmlFor={id} className="text-lg font-bold tabular-nums text-brand-700">
          {shown}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={shown}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 h-8 w-full cursor-pointer accent-brand-600"
      />
      <div className="flex justify-between text-xs tabular-nums text-muted">
        <span>{minLabel}</span>
        <span>{maxLabel}</span>
      </div>
    </div>
  );
}

const LOAN_COLOUR = '#1f9d3a';
const INTEREST_COLOUR = '#2a78d6';

/** Half ring: how the total repaid splits into the loan and the interest. The figures are listed under it. */
function SplitRing({ loan, interest, share }: { loan: string; interest: string; share: number }) {
  const r = 80;
  const length = Math.PI * r;
  const split = share * length;
  const arc = `M20 100 A${r} ${r} 0 0 1 180 100`;
  return (
    <svg viewBox="0 0 200 104" className="mx-auto w-full max-w-64" role="img" aria-label={`Loan ${loan}, interest ${interest}`}>
      <path d={arc} fill="none" stroke={LOAN_COLOUR} strokeWidth="22" strokeDasharray={`${Math.max(0, split - 1)} ${length * 2}`}>
        <title>{`Loan amount: ${loan}`}</title>
      </path>
      <path d={arc} fill="none" stroke={INTEREST_COLOUR} strokeWidth="22" strokeDasharray={`0 ${split + 1} ${length} ${length}`}>
        <title>{`Total interest: ${interest}`}</title>
      </path>
    </svg>
  );
}

export function EmiCalculator({ pricePaise }: { pricePaise: number }) {
  const price = Math.round(pricePaise / 100);
  const maxDown = Math.max(0, price - MIN_LOAN);
  const [down, setDown] = useState(Math.min(maxDown, Math.round(price * 0.2)));
  const [months, setMonths] = useState(60);
  const loan = price - down;
  // Whole rupees, rounded up, like everywhere else on the site.
  const emi = Math.ceil(emiPaise(loan * 100, RATE_BPS, months) / 100);
  const interest = Math.max(0, emi * months - loan);
  const rupees = (n: number) => formatINR(n * 100);

  return (
    <Card className="grid overflow-hidden !p-0 md:grid-cols-2">
      <div className="space-y-5 border-line p-5 max-md:border-b md:border-r">
        <div>
          <p className="text-sm text-muted">Your EMI</p>
          <p className="text-brand-700">
            <span className="text-4xl font-bold">{rupees(emi)}</span> <span className="font-semibold">per month</span>
          </p>
        </div>
        <SplitRing loan={rupees(loan)} interest={rupees(interest)} share={loan / (loan + interest)} />
        <dl className="space-y-2 text-sm">
          {(
            [
              ['Loan amount', loan, LOAN_COLOUR],
              ['Total interest', interest, INTEREST_COLOUR],
            ] as const
          ).map(([label, value, colour]) => (
            <div key={label} className="flex items-center justify-between">
              <dt className="flex items-center gap-2 text-muted">
                <span className="h-3 w-3 rounded-sm" style={{ background: colour }} aria-hidden />
                {label}
              </dt>
              <dd className="font-semibold tabular-nums">{rupees(value)}</dd>
            </div>
          ))}
          <div className="flex items-center justify-between border-t border-line pt-3">
            <dt className="font-medium">Total you repay</dt>
            <dd className="font-bold tabular-nums">{rupees(loan + interest)}</dd>
          </div>
        </dl>
      </div>
      <div className="flex flex-col gap-6 p-5">
        <Slider
          label="Loan amount"
          value={loan}
          shown={rupees(loan)}
          min={price - maxDown}
          max={price}
          step={1000}
          minLabel={rupees(price - maxDown)}
          maxLabel={rupees(price)}
          onChange={(v) => setDown(price - v)}
        />
        <Slider label="Down payment" value={down} shown={rupees(down)} min={0} max={maxDown} step={1000} minLabel={rupees(0)} maxLabel={rupees(maxDown)} onChange={setDown} />
        <Slider label="Loan period" value={months} shown={`${months} months`} min={12} max={84} step={6} minLabel="12 months" maxLabel="84 months" onChange={setMonths} />
        <p className="mt-auto rounded-xl bg-canvas p-3 text-xs text-muted">
          An estimate at 10.5% a year. Your bank decides the real rate and loan amount, and may add a processing fee.
        </p>
      </div>
    </Card>
  );
}
