import { appsForPath, isAppId, type AppId } from '@trust-drive/domain';

/**
 * Until this website is split into three (Phase 1), one site serves the areas of three applications, and each
 * needs its own session. The page being viewed decides which one; on the sign-in pages it is the page to return to.
 */
export function appOfPage(pathname: string, search = ''): AppId {
  // A site that serves one application says so in its Next config.
  const fixed = process.env.NEXT_PUBLIC_TD_APP;
  if (isAppId(fixed)) return fixed;
  const page = pathname.startsWith('/login') ? (new URLSearchParams(search).get('next') ?? '/') : pathname;
  const area = page.split('/')[1];
  if (area === 'dealer' || area === 'partners') return 'partners';
  if (area === 'ops' || area === 'inspector') return 'admin';
  return 'trustdrive';
}

export function currentApp(): AppId {
  return typeof window === 'undefined' ? appOfPage('/') : appOfPage(window.location.pathname, window.location.search);
}

/** The session to use for an API path: the current area's if the route accepts it, else the route's own. */
export function appForApiPath(path: string): AppId {
  const here = currentApp();
  const allowed = appsForPath(path);
  return !allowed || allowed.includes(here) ? here : allowed[0]!;
}
