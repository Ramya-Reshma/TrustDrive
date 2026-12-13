'use client';

import { useEffect, useRef, useState } from 'react';
import { appForApiPath } from './app-area';

/**
 * Follows an auction stream (Server-Sent Events). The browser reconnects by itself; on every (re)connect the server says
 * "hello" and the page re-fetches its state, so nothing missed while offline is lost. If the stream is not open, the page
 * polls every 5 seconds instead. Every event carries the server's time so the countdown can be corrected.
 */
export function useAuctionStream<E extends { type: string; server_time?: string }>(url: string | null, onEvent: (e: E) => void, resync: () => void): { live: boolean; skewMs: number } {
  const [live, setLive] = useState(false);
  const [skewMs, setSkew] = useState(0);
  const handler = useRef(onEvent);
  const sync = useRef(resync);
  handler.current = onEvent;
  sync.current = resync;

  useEffect(() => {
    if (!url || typeof EventSource === 'undefined') return;
    // EventSource cannot send headers, so the session is named in the address.
    const app = appForApiPath(url);
    const es = new EventSource(`${url}${url.includes('?') ? '&' : '?'}td_app=${app}`, { withCredentials: true });
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.onmessage = (m) => {
      try {
        const e = JSON.parse(m.data) as E;
        if (e.server_time) setSkew(Date.parse(e.server_time) - Date.now());
        if (e.type === 'hello') sync.current();
        else if (e.type !== 'ping') handler.current(e);
      } catch {
        /* ignore a malformed event */
      }
    };
    const poll = setInterval(() => {
      if (es.readyState !== 1) sync.current();
    }, 5000);
    return () => {
      clearInterval(poll);
      es.close();
      setLive(false);
    };
  }, [url]);

  return { live, skewMs };
}
