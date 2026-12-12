/**
 * Worker environment bindings and secrets. Shared by every module that needs
 * `Env` (routing, /track, /admin/sites, /public-stats, v0 query templates) so
 * none of them has to import it back out of index.ts.
 */
export interface Env {
  // v0 (legacy)
  ANALYTICS: AnalyticsEngineDataset;
  SITE_CONFIG: KVNamespace;
  ALLOWED_ORIGINS: string;
  QUERY_API_KEY: string;
  CF_ACCOUNT_ID: string;
  CF_API_TOKEN: string;
  DATASET_NAME: string;
  PUBLIC_STATS_SITES?: string;
  /** Dedicated visitor-hash salt. Falls back to QUERY_API_KEY when unset so
   * existing deployments keep working without provisioning a new secret. */
  VISITOR_SALT?: string;

  // Kiiru pilot (v1 per-family datasets). /track dual-emits to these only for
  // the sites in V1_EMIT_SITES; the wider v1 migration is paused, see
  // docs/archive/MIGRATION_PLAN.md.
  PAGEVIEW_EVENTS: AnalyticsEngineDataset;
  ENGAGEMENT_EVENTS: AnalyticsEngineDataset;
  SHARE_EVENTS: AnalyticsEngineDataset;
  BOT_EVENTS: AnalyticsEngineDataset;
  CUSTOM_EVENTS: AnalyticsEngineDataset;

  // Pilot query dataset names — interpolated into AE SQL FROM clauses by the
  // /query?v=1 path. Defaults match wrangler.toml.example bindings; override
  // here only if you renamed the underlying datasets.
  PV_DATASET?: string;
  ENG_DATASET?: string;
  SHARE_DATASET?: string;

  // Multi-organization SSO (palvelureppu OIDC). When unset, the SSO endpoints
  // return 503 and the dashboard signs in with QUERY_API_KEY instead
  // (POST /api/auth/key-login), which still needs SESSION_SECRET.
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_REDIRECT_URI?: string;
  SESSION_SECRET?: string;
  /** Dashboard base URL used for post-login redirects + credentialed CORS. */
  DASHBOARD_URL?: string;
  /**
   * "same-origin" when the worker serves the dashboard as its own static
   * assets (create-flarelytics deployments): the request's own origin is the
   * dashboard, DASHBOARD_URL and COOKIE_DOMAIN are not used, and the session
   * cookie is host-only. See auth/dashboard-mode.ts.
   */
  DASHBOARD_ORIGIN_MODE?: string;
  /** Registrable domain for the session cookie (e.g. flarelytics.dev). Empty → SameSite=None. */
  COOKIE_DOMAIN?: string;
  /** Comma-separated superadmin emails that may query any site regardless of org. */
  ADMIN_EMAILS?: string;
}

/**
 * Bindings the worker needs declared in wrangler.toml, by binding type. The
 * wrangler.toml.example test checks the example against this list in both
 * directions, and the type check below fails `tsc` when an Env key of a
 * binding type is missing here, so a new binding cannot ship without both a
 * list entry and an example entry.
 */
export const REQUIRED_BINDINGS = {
  analytics_engine_datasets: [
    'ANALYTICS',
    'PAGEVIEW_EVENTS',
    'ENGAGEMENT_EVENTS',
    'SHARE_EVENTS',
    'BOT_EVENTS',
    'CUSTOM_EVENTS',
  ],
  kv_namespaces: ['SITE_CONFIG'],
} as const satisfies Record<string, readonly (keyof Env)[]>;

type BindingValue = AnalyticsEngineDataset | KVNamespace | D1Database | Queue | R2Bucket;
type BindingKey = {
  [K in keyof Env]-?: NonNullable<Env[K]> extends BindingValue ? K : never;
}[keyof Env];
type ListedBinding = (typeof REQUIRED_BINDINGS)[keyof typeof REQUIRED_BINDINGS][number];
type UnlistedBinding = Exclude<BindingKey, ListedBinding>;

/** Compile-time only: errors with the missing key names when REQUIRED_BINDINGS lags behind Env. */
export const ALL_BINDINGS_LISTED: [UnlistedBinding] extends [never] ? true : { unlisted: UnlistedBinding } = true;
