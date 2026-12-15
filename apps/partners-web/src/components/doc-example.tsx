import type { DocType } from '@trust-drive/partners-kit/apply';

/** Printed in English on the cheque itself, so it stays English in the drawing. */
const CHEQUE_MARK = 'CANCELLED';

const paper = { fill: 'var(--color-surface)', stroke: 'var(--color-ink)', strokeOpacity: 0.35, strokeWidth: 1.5 };
const rule = { stroke: 'var(--color-ink)', strokeOpacity: 0.25, strokeWidth: 2.5, strokeLinecap: 'round' as const };

/** A small drawing of each paper, so a dealer can recognise which one to photograph. */
export function DocExample({ type, label }: { type: DocType; label: string }) {
  return (
    <svg viewBox="0 0 80 64" className="h-16 w-20 shrink-0 rounded-lg bg-canvas" role="img" aria-label={label}>
      {type === 'gstin_certificate' && (
        <>
          <rect x="20" y="5" width="40" height="54" rx="3" {...paper} />
          <rect x="25" y="10" width="30" height="7" rx="1.5" fill="var(--color-brand-500)" />
          <path d="M26 24h28M26 31h28M26 38h18" {...rule} />
          <circle cx="50" cy="48" r="6" fill="none" stroke="var(--color-brand-600)" strokeWidth="2" />
        </>
      )}
      {type === 'pan_card' && (
        <>
          <rect x="8" y="13" width="64" height="40" rx="5" {...paper} />
          <rect x="14" y="19" width="14" height="17" rx="2" fill="var(--color-brand-100)" />
          <circle cx="21" cy="25" r="3.5" fill="var(--color-brand-600)" />
          <path d="M15 35c1-6 11-6 12 0" fill="var(--color-brand-600)" />
          <path d="M34 23h30M34 31h22M14 45h40" {...rule} />
        </>
      )}
      {type === 'cancelled_cheque' && (
        <>
          <rect x="5" y="15" width="70" height="34" rx="3" {...paper} />
          <path d="M11 22h22M11 42h14M52 42h17" {...rule} />
          <path d="M14 46L52 18M30 46L68 18" stroke="var(--color-brand-600)" strokeWidth="1.5" />
          <text x="40" y="35.5" textAnchor="middle" fontSize="9" fontWeight="800" fill="var(--color-ink)" transform="rotate(-12 40 32)">
            {CHEQUE_MARK}
          </text>
        </>
      )}
      {type === 'trade_licence' && (
        <>
          <rect x="20" y="5" width="40" height="54" rx="3" {...paper} />
          <path d="M30 13h20M26 22h28M26 29h28M26 36h20" {...rule} />
          <rect x="34" y="43" width="20" height="10" rx="2" fill="none" stroke="var(--color-brand-600)" strokeWidth="2" transform="rotate(-8 44 48)" />
        </>
      )}
    </svg>
  );
}
