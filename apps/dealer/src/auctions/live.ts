import { sseReader } from '@trust-drive/partners-kit/sse';
import { fetch as streamingFetch } from 'expo/fetch';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { API_URL, getToken } from '../shared/api';

/** The server pings every 15 seconds; a longer silence means the connection is gone without telling us. */
const SILENCE_MS = 40_000;
const RETRY_MS = 3_000;
const POLL_MS = 5_000;

/**
 * Follows an auction as it happens. On every connection the server says "hello" and the screen reads its state again, so
 * nothing missed is lost; while there is no connection the screen asks every 5 seconds. The stream is closed while the
 * app is in the background and opened again when it returns. `skewMs` corrects the countdown to the server's clock.
 */
export function useAuctionStream<E extends { type: string; server_time?: string }>(path: string | null, onEvent: (e: E) => void, resync: () => void): { live: boolean; skewMs: number } {
  const [live, setLive] = useState(false);
  const [skewMs, setSkew] = useState(0);
  const handler = useRef(onEvent);
  const sync = useRef(resync);
  handler.current = onEvent;
  sync.current = resync;

  useEffect(() => {
    if (!path) return;
    let stopped = false;
    let open = false;
    let heard = 0;
    let connection: AbortController | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const setOpen = (value: boolean) => {
      open = value;
      if (!stopped) setLive(value);
    };
    async function connect() {
      if (stopped || connection || AppState.currentState !== 'active') return;
      const mine = new AbortController();
      connection = mine;
      heard = Date.now();
      try {
        const token = await getToken();
        const res = await streamingFetch(`${API_URL}/v1${path}`, { headers: { Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal: mine.signal });
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        const feed = sseReader((data) => {
          try {
            const e = JSON.parse(data) as E;
            if (e.server_time) setSkew(Date.parse(e.server_time) - Date.now());
            if (e.type === 'hello') sync.current();
            else if (e.type !== 'ping') handler.current(e);
          } catch {
            /* ignore a malformed event */
          }
        });
        setOpen(true);
        for (;;) {
          const { done, value } = await reader.read();
          if (done || mine.signal.aborted) break;
          heard = Date.now();
          feed(decoder.decode(value, { stream: true }));
        }
      } catch {
        /* no connection: the poll below covers it until the next try */
      }
      if (connection === mine) connection = null;
      setOpen(false);
      if (!stopped) retry = setTimeout(() => void connect(), RETRY_MS);
    }
    const drop = () => {
      connection?.abort();
      connection = null;
      if (retry) clearTimeout(retry);
      setOpen(false);
    };

    void connect();
    const poll = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      if (open && Date.now() - heard > SILENCE_MS) {
        drop();
        void connect();
      }
      if (!open) sync.current();
    }, POLL_MS);
    const appState = AppState.addEventListener('change', (s) => {
      if (s === 'active') void connect();
      else if (s === 'background') drop();
    });
    return () => {
      stopped = true;
      clearInterval(poll);
      appState.remove();
      drop();
    };
  }, [path]);

  return { live, skewMs };
}
