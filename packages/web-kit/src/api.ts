import type { ApiError, ErrorCode } from '@trust-drive/contracts';
import { appForApiPath } from './app-area';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'NETWORK',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * Browser-side API client. Calls go to this origin's /v1/* (proxied to the API by next.config.ts),
 * so the httpOnly session cookie is sent automatically.
 */
export async function api<T>(path: string, init: RequestInit & { json?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-TD-App', appForApiPath(path));
  if (init.json !== undefined) headers.set('content-type', 'application/json');
  if (init.idempotencyKey) headers.set('Idempotency-Key', init.idempotencyKey);
  let res: Response;
  try {
    res = await fetch(`/v1${path}`, {
      ...init,
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiRequestError(0, 'NETWORK', 'No connection. Check your internet and try again.');
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // Not from the API: the proxy answers in plain text while the API is down or restarting.
    throw new ApiRequestError(res.status, 'UPSTREAM_UNAVAILABLE', 'The server is not responding right now. Please try again in a few seconds.');
  }
  if (!res.ok) {
    const err = (body as ApiError | null)?.error;
    // Money and access changes ask for a fresh authenticator code, then run again. The Admin site (Phase 1) gets a proper dialog.
    if (err?.code === 'STEP_UP_REQUIRED') {
      const code = window.prompt('Enter the 6-digit code from your authenticator app');
      if (code) {
        await api('/auth/mfa/step-up', { method: 'POST', json: { code: code.trim() } });
        return api<T>(path, init);
      }
    }
    throw new ApiRequestError(res.status, err?.code ?? 'INTERNAL', err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return body as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) {
    if (err.code === 'VALIDATION_FAILED' && Array.isArray(err.details) && err.details.length) {
      const first = err.details[0] as { path?: string; message?: string };
      return first.path ? `${first.path}: ${first.message}` : (first.message ?? err.message);
    }
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}
