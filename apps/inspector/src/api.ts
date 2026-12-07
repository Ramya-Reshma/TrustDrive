import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * API base URL. On a physical phone use your computer's LAN IP, e.g. EXPO_PUBLIC_API_URL=http://192.168.1.20:4000
 * (Android emulator: http://10.0.2.2:4000).
 */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000');

const TOKEN_KEY = 'td_session_token';
const FINGERPRINT_KEY = 'td_device_fingerprint';
const DEVICE_ID_KEY = 'td_device_id';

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
let cachedDeviceId: string | null | undefined;

export async function getToken(): Promise<string | null> {
  if (cachedToken === undefined) cachedToken = await SecureStore.getItemAsync(TOKEN_KEY);
  return cachedToken;
}
export async function setToken(token: string | null): Promise<void> {
  cachedToken = token;
  if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

/** Server-side id of this registered device (sent as X-Device-Id on inspector calls). */
export async function getDeviceId(): Promise<string | null> {
  if (cachedDeviceId === undefined) cachedDeviceId = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  return cachedDeviceId;
}
export async function setDeviceId(id: string | null): Promise<void> {
  cachedDeviceId = id;
  if (id) await SecureStore.setItemAsync(DEVICE_ID_KEY, id);
  else await SecureStore.deleteItemAsync(DEVICE_ID_KEY);
}

/** Stable per-install identifier stored in the Keystore/Keychain (not a hardware id). */
export async function deviceFingerprint(): Promise<string> {
  const existing = await SecureStore.getItemAsync(FINGERPRINT_KEY);
  if (existing) return existing;
  const id = `td-${Crypto.randomUUID()}`;
  await SecureStore.setItemAsync(FINGERPRINT_KEY, id);
  return id;
}

/**
 * Every call gives up after this long. Without a limit, a request whose connection silently died (server
 * restarted, Wi-Fi dropped mid-request) never settles, and since only one sync runs at a time, every later
 * sync would wait behind it forever.
 */
export const API_TIMEOUT_MS = 20_000;

export async function api<T>(path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
  const [token, deviceId] = await Promise.all([getToken(), getDeviceId()]);
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (deviceId) headers['X-Device-Id'] = deviceId;
  if (init.json !== undefined) headers['content-type'] = 'application/json';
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
    throw new ApiError(0, 'NETWORK', 'No connection. Your work is kept on the phone.');
  } finally {
    clearTimeout(timer);
  }
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new ApiError(res.status, body?.error?.code ?? 'INTERNAL', body?.error?.message ?? `Request failed (${res.status})`, body?.error?.details);
  }
  return body as T;
}
