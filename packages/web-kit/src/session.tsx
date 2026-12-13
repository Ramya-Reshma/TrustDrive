'use client';

import type { MeView } from '@trust-drive/contracts';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiRequestError } from './api';
import { appOfPage, currentApp } from './app-area';

interface SessionState {
  me: MeView | null;
  loading: boolean;
  refresh: () => Promise<MeView | null>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionState>({
  me: null,
  loading: true,
  refresh: async () => null,
  logout: async () => {},
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeView | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const pathname = usePathname();
  const app = appOfPage(pathname, typeof window === 'undefined' ? '' : window.location.search);
  // Also loading while moving to another area, so a page never acts on the previous area's sign-in.
  const loading = loadedFor !== app;

  const refresh = useCallback(async () => {
    const forApp = currentApp();
    try {
      const res = await api<{ data: MeView }>('/me');
      setMe(res.data);
      return res.data;
    } catch (err) {
      if (!(err instanceof ApiRequestError) || err.status !== 401) console.warn(err);
      setMe(null);
      return null;
    } finally {
      setLoadedFor(forApp);
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      setMe(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, app]);

  return <SessionContext.Provider value={{ me, loading, refresh, logout }}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);
