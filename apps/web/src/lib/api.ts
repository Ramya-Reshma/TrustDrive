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
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = (body as ApiError | null)?.error;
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
