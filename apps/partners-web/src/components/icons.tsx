const line = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

export const TickIcon = ({ className = 'h-4 w-4' }: { className?: string }) => (
  <svg {...line} strokeWidth={3} className={`shrink-0 ${className}`}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

export const ClockIcon = ({ className = 'h-4 w-4' }: { className?: string }) => (
  <svg {...line} strokeWidth={2} className={`shrink-0 ${className}`}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
);

export const PhoneIcon = ({ className = 'h-5 w-5' }: { className?: string }) => (
  <svg {...line} strokeWidth={1.8} className={`shrink-0 ${className}`}>
    <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
  </svg>
);
