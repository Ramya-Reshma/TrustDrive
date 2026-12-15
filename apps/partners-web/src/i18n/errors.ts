import { ApiRequestError, errorMessage } from '@trust-drive/web-kit/api';
import type { Locale } from '@trust-drive/contracts';
import type { Dictionary } from '@trust-drive/partners-kit/en';

/**
 * What to tell the person when something fails. In English the server's own message is kept, because it is more
 * specific (it names amounts); other languages say it by the kind of error.
 */
export function describeError(err: unknown, lang: Locale, t: Dictionary): string {
  if (lang === 'en') return errorMessage(err);
  const codes: Record<string, string> = t.errors;
  return (err instanceof ApiRequestError && codes[err.code]) || t.errors.other;
}
