import { siteConfig } from '../../packages/web-kit/next-base.mjs';

export default siteConfig(__dirname, {
  env: { NEXT_PUBLIC_TD_APP: 'partners' },
  // Old addresses: messages already sent to dealers and bookmarks from the TrustDrive site.
  redirects: [
    { source: '/dealer', destination: '/home', permanent: false },
    { source: '/dealer/:path*', destination: '/:path*', permanent: false },
    { source: '/partners', destination: '/', permanent: false },
    { source: '/join', destination: '/', permanent: false },
    { source: '/apply', destination: '/', permanent: false },
    { source: '/onboarding', destination: '/partners/onboarding', permanent: false },
  ],
});
