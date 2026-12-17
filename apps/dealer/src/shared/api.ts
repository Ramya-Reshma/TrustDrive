import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * API base URL. On a physical phone use your computer's LAN IP, e.g. EXPO_PUBLIC_API_URL=http://192.168.1.20:4000
 * (Android emulator: http://10.0.2.2:4000).
 */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000');

const TOKEN_KEY = 'td_partner_token';
export const API_TIMEOUT_MS = 20_000;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

let cachedToken: string | null | undefined;

export async function getToken(): Promise<string | null> {
  if (cachedToken === undefined) cachedToken = await SecureStore.getItemAsync(TOKEN_KEY);
  return cachedToken;
}
export async function setToken(token: string | null): Promise<void> {
  cachedToken = token;
  if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

export async function api<T>(path: string, init: { method?: string; json?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const token = await getToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.json !== undefined) headers['content-type'] = 'application/json';
  if (init.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), API_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${API_URL}/v1${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
      signal: abort.signal,
    });
    text = await res.text();
  } catch {
    throw new ApiError(0, 'NETWORK', 'No connection. Check your internet and try again.');
  } finally {
    clearTimeout(timer);
  }
  let body: { error?: { code?: string; message?: string; details?: unknown } } | null = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // A page from something in between (a proxy, a Wi-Fi sign-in page), not the API.
    throw new ApiError(res.ok ? 0 : res.status, 'UPSTREAM_UNAVAILABLE', 'A service is not reachable. Try again soon.');
  }
  if (!res.ok) {
    if (res.status === 401 && token && token === cachedToken) {
      await setToken(null);
      onSignedOut?.();
    }
    throw new ApiError(res.status, body?.error?.code ?? 'INTERNAL', body?.error?.message ?? `Request failed (${res.status})`, body?.error?.details);
  }
  return body as T;
}

/** Told when the server no longer accepts this sign-in, so the app can ask to sign in again. */
let onSignedOut: (() => void) | null = null;
export const whenSignedOut = (fn: (() => void) | null) => {
  onSignedOut = fn;
};

/**
 * In development the API signs links for `localhost`, which on a phone is the phone itself: ask the API this app talks
 * to instead. Real storage links (S3/R2) are used as they are.
 */
export function reachable(url: string, apiUrl = API_URL): string {
  const m = url.match(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/);
  return m ? `${apiUrl.replace(/\/+$/, '')}${m[3] ?? ''}` : url;
}

/** A list that could not be read shows as empty; the screen still works. */
export const list = <T,>(path: string): Promise<T[]> =>
  api<{ data: T[] }>(path)
    .then((r) => r.data)
    .catch(() => []);
