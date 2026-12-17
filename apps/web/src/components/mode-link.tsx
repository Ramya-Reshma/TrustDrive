'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Mode } from '@/lib/mode';
import { useMode } from './mode';

/** A Buy or Sell button that remembers the choice; the header switch changes it later. */
export function ModeLink({ mode, className, children }: { mode: Mode; className: string; children: ReactNode }) {
  const { choose } = useMode();
  return (
    <Link href={mode === 'buy' ? '/buy' : '/sell'} onClick={() => choose(mode)} className={className}>
      {children}
    </Link>
  );
}
