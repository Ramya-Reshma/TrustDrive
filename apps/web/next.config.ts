import { siteConfig } from '../../packages/web-kit/next-base.mjs';

const admin = process.env.ADMIN_URL || 'http://localhost:3002';

export default siteConfig(__dirname, {
  // The office and inspector pages live on the Admin site.
  redirects: ['ops', 'inspector'].flatMap((area) => [
    { source: `/${area}`, destination: `${admin}/${area}`, permanent: false },
    { source: `/${area}/:path*`, destination: `${admin}/${area}/:path*`, permanent: false },
  ]),
});
