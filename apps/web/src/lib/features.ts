'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

export interface Features {
  /** Route 4, the fixed-price dealer trade marketplace. Off by default: dealers buy only at auction. */
  trade_marketplace: boolean;
}

const OFF: Features = { trade_marketplace: false };
let cached: Promise<Features> | null = null;

/** Public feature switches from the API (cached for the page's lifetime). Everything is off until known. */
export function useFeatures(): Features {
  const [f, setF] = useState<Features>(OFF);
  useEffect(() => {
    cached ??= api<{ data: Features }>('/features')
      .then((r) => r.data)
      .catch(() => {
        cached = null;
        return OFF;
      });
    let alive = true;
    void cached.then((v) => alive && setF(v));
    return () => {
      alive = false;
    };
  }, []);
  return f;
}
