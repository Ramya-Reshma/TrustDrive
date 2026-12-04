import { join } from 'node:path';
import type { NextConfig } from 'next';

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
  // Camera stays allowed for the site itself (document uploads from a phone); nothing else.
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=(self "https://api.razorpay.com")' },
  ...(isDev ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
];

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  eslint: { ignoreDuringBuilds: true },
  // Container builds (deploy/web.Dockerfile) set NEXT_OUTPUT=standalone: a self-contained server with only the
  // files it needs. Traced from the monorepo root so the workspace packages are included.
  ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' as const, outputFileTracingRoot: join(__dirname, '../../') } : {}),
  // The browser only talks to this origin; /v1/* is proxied to the API so the httpOnly
  // session cookie is first-party and no CORS is needed.
  async rewrites() {
    return [{ source: '/v1/:path*', destination: `${apiUrl}/v1/:path*` }];
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      {
        source: '/ops/:path*',
        headers: [{ key: 'Cache-Control', value: 'no-store' }],
      },
    ];
  },
};

export default config;
