/**
 * Flarelytics — Privacy-first analytics worker for Cloudflare
 *
 * Endpoints:
 *   POST   /track                     — Record an event (pageview, custom, outbound)
 *   GET    /query                     — Run a predefined analytics query (session cookie or X-API-Key)
 *   GET    /public-stats              — Public analytics summary for opted-in sites (no auth)
 *   GET    /tracker.js                — Serve auto-configured tracking script
 *   GET    /config                    — Available queries and event types
 *   GET    /health                    — Health check
 *   GET/POST/DELETE /admin/sites      — List / claim / remove the org's sites
 *   POST   /admin/sites/verify        — Verify a pending site claim via DNS TXT
 *   GET    /api/auth/login            — Start SSO login (PKCE)
 *   GET    /api/auth/oidc/callback    — Finish login, set session cookie
 *   GET    /api/auth/methods          — Sign-in methods this deployment offers
 *   POST   /api/auth/key-login        — Sign in with QUERY_API_KEY (only without OIDC)
 *   GET    /api/auth/me               — Current user: orgs, active_org, role, sites
 *   POST   /api/auth/switch-org       — Change active organization
 *   GET    /api/auth/logout           — Clear session + OIDC end-session
 */

import { isV1Query, V1_QUERIES } from './queries/v1/index';
import { readRequestSession } from './auth/session';
import { hasFullAccess, assertSiteAccess } from './auth/middleware';
import {
  dashboardOrigins, authCorsHeaders,
  handleLogin, handleCallback, handleLogout, handleMe, handleSwitchOrg, handleMethods, handleKeyLogin,
} from './auth/routes';
import { timingSafeEqual } from './auth/crypto';
import type { Env } from './env';
import { corsHeaders, dataCorsHeaders } from './cors';
import { fetchAllowedOrigins } from './allowed-origins';
import { bareHostname } from './hostname';
import { isValidArticlePrefix, ARTICLE_PREFIX_HINT } from './article-prefix';
import { getArticlePrefix } from './auth/sites-store';
// Named import: esbuild then bundles only the version string, not the
// whole manifest.
import { version as VERSION } from '../package.json';
import { deviceType, browserName, osName } from './ua';
import { handleTrack, isBot, RESERVED_EVENTS } from './track';
import { handleAdminSites } from './admin';
import { handlePublicStats } from './public-stats';
import { handleTrackerJs } from './tracker-script';
import { QUERY_TEMPLATES, PERIOD_MAP, INVALID_PERIOD_HINT, FILTER_BLOB, parseFilters, injectFilters } from './queries/v0';

// Re-exported so existing imports of these helpers from './index' keep working.
export { parseFilters, deviceType, browserName, osName, isBot, QUERY_TEMPLATES, PERIOD_MAP };

// Single source of truth is the worker's package.json, which release-please bumps.

/**
 * Authorize a /query request. Returns null when allowed, or an error Response.
 *  1. Valid X-API-Key → full access (back-compat, programmatic).
 *  2. Else a valid session cookie scoped to the requested site. Full-access
 *     sessions (ADMIN_EMAILS, API-key sessions) bypass the site check.
 *     No session → 401; foreign/missing site → 403/400.
 */
async function authorizeQuery(
  request: Request, env: Env, site: string | null, cors: Record<string, string>,
): Promise<Response | null> {
  const apiKey = request.headers.get('X-API-Key');
  if (apiKey && env.QUERY_API_KEY && timingSafeEqual(apiKey, env.QUERY_API_KEY)) return null;

  const session = await readRequestSession(request, env);
  if (!session) {
    return Response.json(
      { error: 'Unauthorized', hint: 'Sign in via /api/auth/login (cookie) or include X-API-Key.' },
      { status: 401, headers: cors },
    );
  }
  if (hasFullAccess(session, env.ADMIN_EMAILS)) return null;
  if (!site) {
    return Response.json(
      { error: 'Missing required param: site', hint: 'Add ?site=yoursite.com to scope the query.' },
      { status: 400, headers: cors },
    );
  }
  try {
    await assertSiteAccess(env.SITE_CONFIG, session, site, env.ADMIN_EMAILS);
  } catch {
    return Response.json(
      { error: 'Forbidden', hint: 'This site is not in your active organization.' },
      { status: 403, headers: cors },
    );
  }
  return null;
}

async function handleQuery(request: Request, env: Env): Promise<Response> {
  const cors = dataCorsHeaders(request, env);

  const url = new URL(request.url);
  const queryName = url.searchParams.get('q');
  const periodParam = url.searchParams.get('period') || '30d';
  // blob10 holds the bare hostname, so `?site=www.example.com` means example.com.
  // Normalized once here; the access check and the SQL get this same string.
  const rawSiteParam = url.searchParams.get('site');
  const siteParam = rawSiteParam ? bareHostname(rawSiteParam) : rawSiteParam;

  const authError = await authorizeQuery(request, env, siteParam, cors);
  if (authError) return authError;
  const eventNameParam = url.searchParams.get('event_name') || '';
  const pageParam = url.searchParams.get('page') || '';
  const prefixParam = url.searchParams.get('prefix') || '';
  const isV1 = url.searchParams.get('v') === '1';
  const filterClauses = parseFilters(url);

  // v1 path — Phase 0.5 Distribution Loop view. Reuses the same auth + site/period
  // validators as v0 but dispatches to the v1 query registry, which reads from
  // the per-family v1 datasets and aggregates in JS.
  if (isV1) {
    if (!queryName || !isV1Query(queryName)) {
      return Response.json(
        {
          error: 'Invalid v1 query',
          available: Object.entries(V1_QUERIES).map(([name, q]) => ({ name, description: q.description })),
        },
        { status: 400, headers: cors },
      );
    }
    if (!siteParam) {
      return Response.json({ error: 'Missing required param: site', hint: 'Add ?site=yoursite.com to scope the query to a single site.' }, { status: 400, headers: cors });
    }
    if (!/^[a-zA-Z0-9.\-]+$/.test(siteParam)) {
      return Response.json({ error: 'Invalid site param', hint: 'The site param must be a plain hostname.' }, { status: 400, headers: cors });
    }
    const v1Period = PERIOD_MAP[periodParam];
    if (!v1Period) {
      return Response.json({ error: 'Invalid period', hint: INVALID_PERIOD_HINT, available: Object.keys(PERIOD_MAP) }, { status: 400, headers: cors });
    }
    try {
      const data = await V1_QUERIES[queryName].run(env, v1Period, siteParam);
      // Private cache only — /query is API-key-protected and the key lives in
      // a request header, not the URL. Shared caches (proxies, CDNs) keying
      // on URL+method could otherwise replay a cached response across keys.
      return Response.json(data, {
        headers: { ...cors, 'Cache-Control': 'private, max-age=300, must-revalidate' },
      });
    } catch (err) {
      console.log(`[v1 query] ${queryName} failed: ${err}`);
      return Response.json({ error: 'Query execution failed', hint: `v1 query "${queryName}" could not complete. Check CF_API_TOKEN / CF_ACCOUNT_ID and that the v1 datasets exist.` }, { status: 502, headers: cors });
    }
  }

  const validQueries = Object.keys(QUERY_TEMPLATES);
  if (!queryName || !validQueries.includes(queryName)) {
    return Response.json(
      {
        error: 'Invalid query',
        available: Object.entries(QUERY_TEMPLATES).map(([name, q]) => ({ name, description: q.description })),
      },
      { status: 400, headers: cors },
    );
  }

  const template = QUERY_TEMPLATES[queryName];
  const isLive = template?.live === true;

  const period = isLive ? "'unused'" : PERIOD_MAP[periodParam];
  if (!isLive && !period) {
    return Response.json(
      { error: 'Invalid period', hint: INVALID_PERIOD_HINT, available: Object.keys(PERIOD_MAP) },
      { status: 400, headers: cors },
    );
  }

  if (!siteParam) {
    return Response.json({ error: 'Missing required param: site', hint: 'Add ?site=yoursite.com to scope the query to a single site.' }, { status: 400, headers: cors });
  }

  // Validate site param: only allow hostname-safe characters to prevent SQL injection
  if (!/^[a-zA-Z0-9.\-]+$/.test(siteParam)) {
    return Response.json({ error: 'Invalid site param', hint: 'The site param must be a plain hostname, e.g. yoursite.com — no protocol, port, or path.' }, { status: 400, headers: cors });
  }

  const dataset = env.DATASET_NAME;
  if (!dataset) {
    return Response.json({ error: 'DATASET_NAME not configured', hint: 'Set DATASET_NAME in wrangler.toml under [vars]. It must match your Analytics Engine dataset binding.' }, { status: 500, headers: cors });
  }

  // funnel-by-event and event-properties take one event name, conversion-sources a
  // comma-separated list. All are interpolated into SQL, so only this character set may pass.
  if (queryName === 'funnel-by-event' || queryName === 'conversion-sources' || queryName === 'event-properties') {
    const pattern = queryName === 'conversion-sources' ? /^[a-zA-Z0-9_\-]+(,[a-zA-Z0-9_\-]+){0,9}$/ : /^[a-zA-Z0-9_\-]+$/;
    const reserved = queryName !== 'funnel-by-event' && eventNameParam.split(',').some((e) => RESERVED_EVENTS.has(e));
    if (!eventNameParam || !pattern.test(eventNameParam) || reserved) {
      return Response.json({ error: 'Missing or invalid param: event_name', hint: queryName === 'conversion-sources' ? 'Add ?event_name=a,b with up to 10 comma-separated custom event names (not pageview, timing, scroll_depth, outbound or bot_hit). Only alphanumeric characters, hyphens and underscores are allowed.' : queryName === 'event-properties' ? 'Add ?event_name=your_event with one custom event name (not pageview, timing, scroll_depth, outbound or bot_hit). Only alphanumeric characters, hyphens and underscores are allowed.' : 'Add ?event_name=your_event to filter by a specific custom event. Only alphanumeric characters, hyphens and underscores are allowed.' }, { status: 400, headers: cors });
    }
  }

  const unsupported = (template.unsupportedFilters ?? []).filter((k) => url.searchParams.has(`filter[${k}]`));
  if (unsupported.length) {
    return Response.json({ error: `Filter not supported by ${queryName}: ${unsupported.join(', ')}`, hint: 'This query attributes custom events to the first pageview, so it cannot filter on page, referrer or utm values.' }, { status: 400, headers: cors });
  }

  // Some queries require a ?page= param
  if (template.requiresPage) {
    if (!pageParam || !/^\/[a-zA-Z0-9.\-_/]*$/.test(pageParam)) {
      return Response.json({ error: 'Missing or invalid param: page', hint: 'Add ?page=/your/path to scope this query to a single page. The value must start with / and contain only URL-safe characters.' }, { status: 400, headers: cors });
    }
  }

  // An explicit ?prefix= wins; without one, the site's stored article_prefix
  // applies, so callers that predate the param (server-side scripts using
  // X-API-Key included) keep working once the site has a prefix set.
  let prefix = prefixParam;
  // The stored prefix can change between two identical URLs, so a response
  // built from it must not be cached.
  let prefixFromSettings = false;
  if (template.requiresPrefix) {
    if (!url.searchParams.has('prefix')) {
      try {
        prefix = (await getArticlePrefix(env.SITE_CONFIG, siteParam)) ?? '';
        prefixFromSettings = true;
      } catch (err) {
        console.log(`[query] could not read the stored article_prefix for ${siteParam}: ${err}`);
        return Response.json({ error: 'Site settings unavailable', hint: 'Could not read the site\'s stored article_prefix from KV. Retry, or pass ?prefix=/a/ explicitly.' }, { status: 503, headers: { ...cors, 'Cache-Control': 'no-store' } });
      }
    }
    if (!isValidArticlePrefix(prefix)) {
      return Response.json({ error: 'Missing or invalid param: prefix', hint: `Add ?prefix=/a/ (your article path prefix), or store one for the site with PATCH /admin/sites { "site", "article_prefix" }. ${ARTICLE_PREFIX_HINT}` }, { status: 400, headers: cors });
    }
  }

  const sql = injectFilters(template.sql(dataset, period, siteParam, eventNameParam, pageParam, prefix), filterClauses);

  try {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.CF_API_TOKEN}` },
        body: sql.trim(),
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!response.ok) {
      const errorText = await response.text();
      console.log(`[query] CF SQL API error ${response.status}: ${errorText}`);
      return Response.json({ error: 'Query execution failed', hint: `The Cloudflare Analytics Engine SQL API returned an error for query "${queryName}". Check that CF_API_TOKEN has Analytics Engine read permission and CF_ACCOUNT_ID is correct.` }, { status: 502, headers: cors });
    }

    const data = await response.text();
    // Private: /query is API-key-protected; the key lives in a request header
    // so shared caches keying on URL+method could replay across keys. Live
    // queries stay no-store.
    const cacheControl = isLive ? 'no-store' : prefixFromSettings ? 'private, no-store' : 'private, max-age=300, must-revalidate';
    return new Response(data, {
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': cacheControl },
    });
  } catch (err) {
    console.log(`[query] fetch error: ${err}`);
    return Response.json({ error: 'Query execution failed', hint: `Could not reach the Cloudflare Analytics Engine SQL API for query "${queryName}". The request may have timed out (10 s limit) or the API may be temporarily unavailable.` }, { status: 502, headers: cors });
  }
}

function handleConfig(env: Env): Response {
  return Response.json({
    name: 'flarelytics',
    version: VERSION,
    queries: Object.entries(QUERY_TEMPLATES).map(([name, q]) => ({ name, description: q.description })),
    queries_v1: Object.entries(V1_QUERIES).map(([name, q]) => ({ name, description: q.description })),
    periods: Object.keys(PERIOD_MAP),
    tracking: {
      endpoint: '/track',
      method: 'POST',
      events: ['pageview', 'outbound', '(any custom event name)'],
      server_side: 'POST /track with X-API-Key header and "site" field in body — no Origin required',
      revenue: 'Add "value": <number> to any custom event payload to track revenue (stored in double3)',
    },
    filters: {
      description: 'Scope any query to a dimension via ?filter[key]=value',
      keys: Object.keys(FILTER_BLOB),
      example: '?q=top-pages&period=30d&site=yoursite.com&filter[country]=FI&filter[device]=mobile',
    },
  }, {
    headers: { 'Cache-Control': 'public, max-age=3600' },
  });
}

function handleHealth(env: Env): Response {
  const checks = {
    analytics_binding: !!env.ANALYTICS,
    query_api_key: !!env.QUERY_API_KEY,
    cf_account_id: !!env.CF_ACCOUNT_ID,
    cf_api_token: !!env.CF_API_TOKEN,
    dataset_name: !!env.DATASET_NAME,
  };
  const healthy = Object.values(checks).every(Boolean);
  return Response.json(
    { status: healthy ? 'healthy' : 'degraded', checks, version: VERSION },
    { status: healthy ? 200 : 503 },
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'OPTIONS') {
      const origin = request.headers.get('Origin');
      // Credentialed preflight for dashboard-origin requests (cookie auth).
      if (origin && dashboardOrigins(env).includes(origin)) {
        return new Response(null, { status: 204, headers: authCorsHeaders(request, env) });
      }
      const allowAny = request.headers.get('Access-Control-Request-Headers')?.includes('x-api-key') ?? false;
      const preflightOrigins = allowAny ? [] : await fetchAllowedOrigins(env);
      return new Response(null, { status: 204, headers: corsHeaders(origin, preflightOrigins, allowAny) });
    }

    // Multi-org SSO endpoints.
    if (pathname === '/api/auth/login' && request.method === 'GET') return handleLogin(request, env);
    if (pathname === '/api/auth/oidc/callback' && request.method === 'GET') return handleCallback(request, env);
    if (pathname === '/api/auth/logout') return handleLogout(request, env);
    if (pathname === '/api/auth/me' && request.method === 'GET') return handleMe(request, env);
    if (pathname === '/api/auth/methods' && request.method === 'GET') return handleMethods(request, env);
    if (pathname === '/api/auth/key-login' && request.method === 'POST') return handleKeyLogin(request, env);
    if (pathname === '/api/auth/switch-org' && request.method === 'POST') return handleSwitchOrg(request, env);

    if (pathname === '/track' && request.method === 'POST') return handleTrack(request, env, ctx);
    if (pathname === '/tracker.js' && request.method === 'GET') return handleTrackerJs(request);
    if (pathname === '/config' && request.method === 'GET') return handleConfig(env);
    if (pathname === '/health' && request.method === 'GET') return handleHealth(env);
    if (pathname === '/public-stats' && request.method === 'GET') return handlePublicStats(request, env);
    if (pathname === '/query' && request.method === 'GET') return handleQuery(request, env);
    if (pathname === '/admin/sites' || pathname === '/admin/sites/verify') return handleAdminSites(request, env);

    return Response.json({ error: 'Not Found', hint: 'Available endpoints: POST /track, GET /query, GET /public-stats, GET /tracker.js, GET /health, GET /config, GET|POST|DELETE /admin/sites, /api/auth/{login,oidc/callback,logout,me,methods,key-login,switch-org}' }, { status: 404 });
  },
};
