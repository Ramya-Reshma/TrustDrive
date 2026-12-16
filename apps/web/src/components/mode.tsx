'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { MODE_KEY, parseMode, type Mode } from '@/lib/mode';

type Ctx = { saved: Mode | null; ready: boolean; choose: (m: Mode) => void };
const ModeCtx = createContext<Ctx>({ saved: null, ready: false, choose: () => {} });

/** Remembers the visitor's Buy or Sell choice on this phone. */
export function ModeProvider({ children }: { children: ReactNode }) {
  const [saved, setSaved] = useState<Mode | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      setSaved(parseMode(window.localStorage.getItem(MODE_KEY)));
    } catch {
      /* private mode: the choice just is not remembered */
    }
    setReady(true);
  }, []);
  const choose = useCallback((m: Mode) => {
    setSaved(m);
    try {
      window.localStorage.setItem(MODE_KEY, m);
    } catch {
      /* ignore */
    }
  }, []);
  return <ModeCtx.Provider value={{ saved, ready, choose }}>{children}</ModeCtx.Provider>;
}

export const useMode = () => useContext(ModeCtx);
