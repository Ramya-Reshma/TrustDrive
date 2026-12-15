import type { Metadata, Viewport } from 'next';
import { Noto_Sans_Tamil } from 'next/font/google';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { headerLanguages, htmlLang, initialLanguage, LANG_COOKIE } from '@trust-drive/partners-kit/language';
import { Providers } from './providers';
import './globals.css';

// Self-hosted by Next.js (the browser asks Google for nothing) and not preloaded: the file downloads only when Tamil
// text is on screen.
const tamil = Noto_Sans_Tamil({ subsets: ['tamil'], variable: '--font-tamil', display: 'swap', preload: false });

export const metadata: Metadata = {
  title: { default: 'Trust Partners', template: '%s - Trust Partners' },
  description: 'For used-car dealers: buy inspected cars from owners in auctions on your phone. Deposit, papers and rules explained simply, in English and Tamil.',
  manifest: '/manifest.webmanifest',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#1f9d3a' };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const lang = initialLanguage((await cookies()).get(LANG_COOKIE)?.value, headerLanguages((await headers()).get('accept-language')));
  return (
    <html lang={htmlLang(lang)} className={tamil.variable}>
      <body className="font-sans antialiased">
        <Providers lang={lang}>{children}</Providers>
      </body>
    </html>
  );
}
