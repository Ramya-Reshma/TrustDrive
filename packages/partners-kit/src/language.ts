import type { Locale } from '@trust-drive/contracts';

/** A cookie, so the server can render the chosen language on the first paint. */
export const LANG_COOKIE = 'td_partner_lang';

/** Each language named in itself, for the switch. */
export const LANG_NAMES: Record<Locale, string> = { en: 'English', ta: 'தமிழ்' };

export const htmlLang = (lang: Locale) => (lang === 'ta' ? 'ta-IN' : 'en-IN');

export const isLocale = (v: unknown): v is Locale => v === 'en' || v === 'ta';

/** Before anything is known about the account: an earlier choice, else a phone set to Tamil, else English. */
export function initialLanguage(chosen: string | null | undefined, phoneLanguages: readonly string[]): Locale {
  if (isLocale(chosen)) return chosen;
  return phoneLanguages.some((l) => l.toLowerCase().startsWith('ta')) ? 'ta' : 'en';
}

/** The language tags of an Accept-Language header, in the order asked for. */
export const headerLanguages = (header: string | null): string[] =>
  (header ?? '')
    .split(',')
    .map((part) => part.split(';')[0]!.trim())
    .filter(Boolean);

/**
 * What to do once the signed-in account is known. `chosen` is the choice made on this device; `unsaved` says the
 * account does not have that choice yet (it was made while signed out, or saving it failed).
 */
export function languageOnSignIn(account: Locale | null, current: Locale, chosen: Locale | null, unsaved: boolean): { use: Locale; save: boolean } {
  if (account && !unsaved) return { use: account, save: false };
  if (account) return { use: current, save: current !== account };
  // The account has none yet: record a choice or a Tamil phone. An untouched English default is not a choice.
  return { use: current, save: chosen !== null || current === 'ta' };
}
