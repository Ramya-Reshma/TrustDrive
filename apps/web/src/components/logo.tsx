'use client';

import { useEffect, useState } from 'react';

/** Official artwork: put the logo file at apps/web/public/brand/trust-drive-logo.png (picked up at the next build). */
const LOGO_SRC = '/brand/trust-drive-logo.png';
const HAS_LOGO_FILE = process.env.NEXT_PUBLIC_BRAND_LOGO === '1';

/**
 * Trust Drive logo. Renders a text wordmark in the logo's colours (black "TRUST", green "DRIVE",
 * green check) and swaps in the official image once it has actually loaded. Probing on mount
 * avoids a broken-image flash when the file isn't there.
 */
export function Logo({ className = 'h-9', tagline = false }: { className?: string; tagline?: boolean }) {
  const [hasImage, setHasImage] = useState(false);

  useEffect(() => {
    if (!HAS_LOGO_FILE) return;
    const probe = new Image();
    probe.onload = () => setHasImage(true);
    probe.src = LOGO_SRC;
  }, []);

  if (hasImage) {
    // eslint-disable-next-line @next/next/no-img-element -- static brand asset
    return <img src={LOGO_SRC} alt="Trust Drive: used car buy & sell" className={`${className} w-auto`} />;
  }

  return (
    <span className="inline-flex flex-col leading-none" aria-label="Trust Drive">
      <span className="flex items-center gap-1 text-xl font-black italic tracking-tight">
        <span className="text-ink">TRUST</span>
        <span className="text-brand-500">DRIVE</span>
        <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
          <circle cx="12" cy="12" r="10" fill="none" stroke="var(--color-brand-500)" strokeWidth="2.5" />
          <path d="M7 12.5l3.2 3.2L17.5 8" fill="none" stroke="var(--color-brand-600)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      {tagline && <span className="mt-0.5 text-[9px] font-bold tracking-[0.2em] text-ink">USED CAR BUY &amp; SELL</span>}
    </span>
  );
}
