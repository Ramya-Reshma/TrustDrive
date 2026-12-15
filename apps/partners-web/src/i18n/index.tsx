'use client';

import type { Locale } from '@trust-drive/contracts';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { KitTextProvider, type KitText } from '@trust-drive/web-kit/text';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { en, type Dictionary } from '@trust-drive/partners-kit/en';
import { describeError } from './errors';
import { htmlLang, isLocale, LANG_COOKIE, languageOnSignIn } from '@trust-drive/partners-kit/language';
import { ta } from '@trust-drive/partners-kit/ta';

const DICTIONARIES: Record<Locale, Dictionary> = { en, ta };
/** Set while this device's choice has not reached the account yet. */
const UNSAVED_KEY = 'td_partner_lang_unsaved';

interface LanguageState {
  lang: Locale;
  t: Dictionary;
  /** What to tell the person when a request fails. */
  error: (err: unknown) => string;
  choose: (lang: Locale) => void;
}

const LanguageContext = createContext<LanguageState>({ lang: 'en', t: en, error: (err) => describeError(err, 'en', en), choose: () => {} });

function chosenOnDevice(): Locale | null {
  const value = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]*)`))?.[1];
  return isLocale(value) ? value : null;
}
const remember = (lang: Locale) => {
  document.cookie = `${LANG_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
};
function unsaved(): boolean {
  try {
    return localStorage.getItem(UNSAVED_KEY) === '1';
  } catch {
    return false;
  }
}
function markUnsaved(value: boolean) {
  try {
    if (value) localStorage.setItem(UNSAVED_KEY, '1');
    else localStorage.removeItem(UNSAVED_KEY);
  } catch {
    /* storage unavailable: the account keeps its own language */
  }
}

export function LanguageProvider({ initial, children }: { initial: Locale; children: ReactNode }) {
  const [lang, setLang] = useState<Locale>(initial);
  const { me } = useSession();

  // The account remembers the language too, so another phone (and later the app) starts in it.
  const save = useCallback((next: Locale) => {
    markUnsaved(true);
    void api('/me', { method: 'PATCH', json: { locale: next } })
      .then(() => markUnsaved(false))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    document.documentElement.lang = htmlLang(lang);
  }, [lang]);

  useEffect(() => {
    if (!me) return;
    const next = languageOnSignIn(me.locale, lang, chosenOnDevice(), unsaved());
    setLang(next.use);
    if (me.locale || next.save) remember(next.use);
    if (next.save) save(next.use);
    else markUnsaved(false);
    // Once per sign-in: later changes go through choose().
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = useCallback(
    (next: Locale) => {
      setLang(next);
      remember(next);
      if (me) save(next);
      else markUnsaved(true);
    },
    [me, save],
  );

  const kit = useMemo<KitText>(() => ({ ...DICTIONARIES[lang].kit, error: (err) => describeError(err, lang, DICTIONARIES[lang]) }), [lang]);
  const value = useMemo(() => ({ lang, t: DICTIONARIES[lang], error: kit.error, choose }), [lang, kit, choose]);

  return (
    <LanguageContext.Provider value={value}>
      <KitTextProvider text={kit}>{children}</KitTextProvider>
    </LanguageContext.Provider>
  );
}

export const useLang = () => useContext(LanguageContext);
