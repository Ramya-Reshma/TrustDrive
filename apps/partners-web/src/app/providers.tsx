'use client';

import type { Locale } from '@trust-drive/contracts';
import { SessionProvider } from '@trust-drive/web-kit/session';
import type { ReactNode } from 'react';
import { Shell } from '@/components/shell';
import { LanguageProvider } from '@/i18n';

export function Providers({ lang, children }: { lang: Locale; children: ReactNode }) {
  return (
    <SessionProvider>
      <LanguageProvider initial={lang}>
        <Shell>{children}</Shell>
      </LanguageProvider>
    </SessionProvider>
  );
}
