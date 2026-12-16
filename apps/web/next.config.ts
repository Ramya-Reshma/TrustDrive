import { siteConfig } from '../../packages/web-kit/next-base.mjs';

const admin = process.env.ADMIN_URL || 'http://localhost:3002';
const partners = process.env.PARTNERS_URL || 'http://localhost:3001';

export default siteConfig(__dirname, {
  // The office and inspector pages live on the Admin site; dealers join on the Partners site.
  redirects: [
    ...['ops', 'inspector'].flatMap((area) => [
      { source: `/${area}`, destination: `${admin}/${area}`, permanent: false },
      { source: `/${area}/:path*`, destination: `${admin}/${area}/:path*`, permanent: false },
    ]),
    // Old dealer pages and the links already sent to dealers: Partners knows these addresses and moves them on.
    { source: '/dealer', destination: `${partners}/home`, permanent: false },
    { source: '/dealer/:path*', destination: `${partners}/dealer/:path*`, permanent: false },
    { source: '/partners', destination: `${partners}/`, permanent: false },
    { source: '/partners/:path*', destination: `${partners}/partners/:path*`, permanent: false },
  ],
});
