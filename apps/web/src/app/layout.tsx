import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { ModeProvider } from '@/components/mode';
import { Shell } from '@/components/shell';
import { SessionProvider } from '@trust-drive/web-kit/session';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Trust Drive: buy and sell inspected used cars', template: '%s · Trust Drive' },
  description: 'Sell your car in minutes or buy a thoroughly inspected used car.',
  manifest: '/manifest.webmanifest',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#1f9d3a',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body className="font-sans antialiased">
        <SessionProvider>
          <ModeProvider>
            <Shell>{children}</Shell>
          </ModeProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
