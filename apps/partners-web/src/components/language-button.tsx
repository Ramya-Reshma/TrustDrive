'use client';

import { useLang } from '@/i18n';
import { LANG_NAMES } from '@trust-drive/partners-kit/language';

/** Switches the whole site between English and Tamil. The label is the other language, named in itself. */
export function LanguageButton({ className }: { className: string }) {
  const { lang, t, choose } = useLang();
  const other = lang === 'en' ? 'ta' : 'en';
  return (
    <button
      type="button"
      lang={other}
      onClick={() => choose(other)}
      aria-label={`${t.switchTo}: ${LANG_NAMES[other]}`}
      className={`min-h-11 min-w-11 shrink-0 rounded-full border text-sm font-semibold ${className} ${other === 'ta' ? 'font-tamil' : ''}`}
    >
      {LANG_NAMES[other]}
    </button>
  );
}
