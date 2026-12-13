/** An Indian highway milestone: white stone, coloured dome, and a step number (or a tick) where the distance would be. */
export function Milestone({ n, state = 'current', className = 'h-16 w-12' }: { n: number; state?: 'done' | 'current' | 'todo'; className?: string }) {
  const dome = state === 'todo' ? 'var(--color-line)' : 'var(--color-brand-500)';
  return (
    <svg viewBox="0 0 48 64" className={`shrink-0 ${className}`} aria-hidden>
      <path d="M6 26a18 18 0 0 1 36 0v34H6z" fill="var(--color-surface)" />
      <path d="M6 26a18 18 0 0 1 36 0v5H6z" fill={dome} />
      <path d="M6 26a18 18 0 0 1 36 0v34H6z" fill="none" stroke="var(--color-ink)" strokeOpacity={state === 'current' ? 0.55 : 0.2} strokeWidth="2" />
      <path d="M2 61h44" stroke="var(--color-ink)" strokeOpacity="0.25" strokeWidth="2" strokeLinecap="round" />
      {state === 'done' ? (
        <path d="M16 46l6 6 11-12" fill="none" stroke="var(--color-brand-600)" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
      ) : (
        <text x="24" y="52" textAnchor="middle" fontSize="19" fontWeight="800" fill={state === 'todo' ? 'var(--color-muted)' : 'var(--color-ink)'} fontFamily="var(--font-sans)">
          {n}
        </text>
      )}
    </svg>
  );
}
