import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Settings shared by the three websites (security headers and the /v1 proxy).
const apiUrl = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
const isDev = process.env.NODE_ENV !== 'production';
// Where photos and signed media URLs are served from: space-separated origins (CDN + API in production).
const mediaOrigins = process.env.NEXT_PUBLIC_MEDIA_ORIGIN || 'http://localhost:4000';

/**
 * Content Security Policy. Next.js hydration needs inline scripts ('unsafe-inline'; nonces are a later
 * hardening step), the dev server also needs eval. Razorpay Checkout loads its script and frames.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} https://checkout.razorpay.com`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${mediaOrigins}`,
  `connect-src 'self' ${mediaOrigins} https://api.razorpay.com https://lumberjack.razorpay.com`,
  'frame-src https://api.razorpay.com https://checkout.razorpay.com',
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  // Camera (photo uploads from a phone) and location (the inspector's check-in at the car) are allowed for the site
  // itself only; nothing else.
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(self), payment=(self "https://api.razorpay.com")' },
  ...(isDev ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
];

/** Addresses of the three websites, for links between them. */
const sites = {
  NEXT_PUBLIC_TRUSTDRIVE_URL: process.env.TRUSTDRIVE_URL || 'http://localhost:3000',
  NEXT_PUBLIC_PARTNERS_URL: process.env.PARTNERS_URL || 'http://localhost:3001',
  NEXT_PUBLIC_ADMIN_URL: process.env.ADMIN_URL || 'http://localhost:3002',
};

/**
 * @param {string} dir the site's own folder
 * @param {{ env?: Record<string, string>, noStore?: string[], redirects?: { source: string, destination: string, permanent: boolean }[] }} [own]
 * @returns {import('next').NextConfig}
 */
export function siteConfig(dir, own = {}) {
  return {
    reactStrictMode: true,
    // Shared code for the three websites is compiled from source.
    transpilePackages: ['@trust-drive/web-kit', '@trust-drive/partners-kit'],
    // Whether the official logo file has been added. Decided at build time so browsers don't request a missing file.
    env: { NEXT_PUBLIC_BRAND_LOGO: existsSync(join(dir, 'public/brand/trust-drive-logo.png')) ? '1' : '', ...sites, ...own.env },
    poweredByHeader: false,
    eslint: { ignoreDuringBuilds: true },
    // Container builds (deploy/web.Dockerfile) set NEXT_OUTPUT=standalone: a self-contained server with only the
    // files it needs. Traced from the monorepo root so the workspace packages are included.
    ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone', outputFileTracingRoot: join(dir, '../../') } : {}),
    // The browser only talks to this origin; /v1/* is proxied to the API so the httpOnly session cookie is first-party.
    async rewrites() {
      return [{ source: '/v1/:path*', destination: `${apiUrl}/v1/:path*` }];
    },
    async redirects() {
      return own.redirects ?? [];
    },
    async headers() {
      return [{ source: '/:path*', headers: securityHeaders }, ...(own.noStore ?? []).map((source) => ({ source, headers: [{ key: 'Cache-Control', value: 'no-store' }] }))];
    },
  };
}
