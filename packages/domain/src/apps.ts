/**
 * The four applications (docs/architecture/11-applications-and-boundaries.md). Every session belongs to one of them,
 * and the API accepts a session only on the routes of its own application.
 */
export const APPS = ['trustdrive', 'partners', 'inspector', 'admin'] as const;
export type AppId = (typeof APPS)[number];

/** Roles that may open a session for an application. `null` = anyone who signs in. */
export const APP_ADMISSION: Record<AppId, readonly string[] | null> = {
  trustdrive: null,
  partners: null, // anyone; a person without a dealer role is offered the application form
  inspector: ['inspector', 'senior_inspector'],
  // Every staff role. Inspectors too, for the web inspector page that lives on the Admin site until Phase 3.
  admin: ['inspector', 'senior_inspector', 'qc_reviewer', 'qc_lead', 'ops', 'pricing_manager', 'admin', 'finance', 'super_admin', 'dealer_kam'],
};

const ANY: readonly AppId[] = APPS;

/**
 * Route rules, first match wins. `path` is the API path without `/v1/` (e.g. `dealer/auctions/123`).
 * A route with no rule is refused, so a new controller must be added here (a test checks every route).
 */
export const APP_ROUTE_RULES: readonly { prefix: string; apps: readonly AppId[] }[] = [
  { prefix: 'ops', apps: ['admin'] },
  { prefix: 'dealer', apps: ['partners'] },
  { prefix: 'inspector', apps: ['inspector', 'admin'] },
  { prefix: 'me/dealer', apps: ['partners'] },
  { prefix: 'dealers/applications', apps: ['partners'] },
  { prefix: 'dealers/signup', apps: ['partners'] },
  // Shared by every application: the person, their inbox, invoices, bank account and transfer papers.
  { prefix: 'me/notifications', apps: ANY },
  { prefix: 'me/notification-preferences', apps: ANY },
  { prefix: 'me/devices', apps: ['partners'] }, // phones that get alerts
  { prefix: 'me/invoices', apps: ['trustdrive', 'partners', 'admin'] }, // staff open a party's invoice from Admin
  { prefix: 'me/bank-account', apps: ['trustdrive', 'partners'] },
  { prefix: 'me/rto-transfers', apps: ['trustdrive', 'partners'] },
  { prefix: 'me', apps: ['trustdrive'] }, // buyer and seller routes (exact `me` is handled below)
  { prefix: 'reservations', apps: ['trustdrive'] },
  { prefix: 'sale-orders', apps: ['trustdrive'] },
  { prefix: 'test-drives', apps: ['trustdrive'] },
  { prefix: 'listings', apps: ['trustdrive'] }, // wishlist, questions and test drives on a car
  { prefix: 'auth', apps: ANY },
  { prefix: 'media', apps: ANY },
  { prefix: 'public', apps: ANY },
  { prefix: 'cars', apps: ANY },
  { prefix: 'features', apps: ANY },
  { prefix: 'webhooks', apps: ANY },
  { prefix: 'dev-storage', apps: ANY },
  { prefix: 'healthz', apps: ANY },
  { prefix: 'readyz', apps: ANY },
  { prefix: 'metrics', apps: ANY },
];

/** Applications whose sessions may call this API path, or null when no rule covers it. */
export function appsForPath(path: string): readonly AppId[] | null {
  const p = path.replace(/^\/+/, '').replace(/^v1\//, '').split('?')[0]!.replace(/\/+$/, '');
  if (p === 'me' || p === '' || p === 'v1') return ANY; // the person, and the API's own index
  for (const r of APP_ROUTE_RULES) if (p === r.prefix || p.startsWith(`${r.prefix}/`)) return r.apps;
  return null;
}

/** Cookie that holds a web session of this application (one per app: sites on one host must not share it). */
export const sessionCookieName = (app: AppId) => `td_s_${app}`;

export const isAppId = (v: unknown): v is AppId => typeof v === 'string' && (APPS as readonly string[]).includes(v);
