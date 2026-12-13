import { siteConfig } from '../../packages/web-kit/next-base.mjs';

export default siteConfig(__dirname, { env: { NEXT_PUBLIC_TD_APP: 'admin' }, noStore: ['/:path*'] });
