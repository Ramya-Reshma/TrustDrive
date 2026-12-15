import type { Locale } from '@trust-drive/contracts';
import { en, type Dictionary } from '@trust-drive/partners-kit/en';
import { initialLanguage, isLocale, languageOnSignIn } from '@trust-drive/partners-kit/language';
import { ta } from '@trust-drive/partners-kit/ta';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from './api';

const DICTIONARIES: Record<Locale, Dictionary> = { en, ta };
const CHOSEN_KEY = 'td_partner_lang';
/** Set while this phone's choice has not reached the account yet. */
const UNSAVED_KEY = 'td_partner_lang_unsaved';

/** The language to start in: an earlier choice on this phone, else a phone set to Tamil, else English. */
export async function startLanguage(): Promise<Locale> {
  const chosen = await SecureStore.getItemAsync(CHOSEN_KEY).catch(() => null);
  return initialLanguage(chosen, [Intl.DateTimeFormat().resolvedOptions().locale]);
}

/** In English the server's own message is kept, because it names amounts; Tamil says it by the kind of error. */
function describe(err: unknown, lang: Locale, t: Dictionary): string {
  const codes: Record<string, string> = t.errors;
  if (!(err instanceof ApiError)) return t.errors.other;
  if (lang === 'en') {
    const first = Array.isArray(err.details) ? (err.details[0] as { message?: string } | undefined)?.message : undefined;
    return first ?? err.message;
  }
  return codes[err.code] ?? t.errors.other;
}

interface LanguageState {
  lang: Locale;
  t: Dictionary;
  error: (err: unknown) => string;
  choose: (lang: Locale) => void;
  /** Called once the signed-in account is known: the account's language wins unless a newer choice waits here. */
  signedIn: (account: Locale | null) => Promise<void>;
  signedOut: () => void;
}
const LanguageContext = createContext<LanguageState | null>(null);

export function LanguageProvider({ initial, children }: { initial: Locale; children: ReactNode }) {
  const [lang, setLang] = useState<Locale>(initial);
  const hasAccount = useRef(false);

  const save = useCallback(async (next: Locale) => {
    await SecureStore.setItemAsync(UNSAVED_KEY, '1').catch(() => undefined);
    await api('/me', { method: 'PATCH', json: { locale: next } })
      .then(() => SecureStore.deleteItemAsync(UNSAVED_KEY))
      .catch(() => undefined);
  }, []);

  const choose = useCallback(
    (next: Locale) => {
      setLang(next);
      void SecureStore.setItemAsync(CHOSEN_KEY, next).catch(() => undefined);
      if (hasAccount.current) void save(next);
      else void SecureStore.setItemAsync(UNSAVED_KEY, '1').catch(() => undefined);
    },
    [save],
  );

  const signedIn = useCallback(
    async (account: Locale | null) => {
      hasAccount.current = true;
      const [chosen, unsaved] = await Promise.all([SecureStore.getItemAsync(CHOSEN_KEY).catch(() => null), SecureStore.getItemAsync(UNSAVED_KEY).catch(() => null)]);
      const next = languageOnSignIn(account, lang, isLocale(chosen) ? chosen : null, unsaved === '1');
      setLang(next.use);
      if (account || next.save) await SecureStore.setItemAsync(CHOSEN_KEY, next.use).catch(() => undefined);
      if (next.save) await save(next.use);
    },
    [lang, save],
  );
  const signedOut = useCallback(() => {
    hasAccount.current = false;
  }, []);

  const value = useMemo<LanguageState>(() => {
    const t = DICTIONARIES[lang];
    return { lang, t, error: (err) => describe(err, lang, t), choose, signedIn, signedOut };
  }, [lang, choose, signedIn, signedOut]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLang(): LanguageState {
  const v = useContext(LanguageContext);
  if (!v) throw new Error('useLang needs LanguageProvider');
  return v;
}
