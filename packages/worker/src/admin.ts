/**
 * /admin/sites: org-scoped site management (session auth) plus the legacy
 * X-API-Key path that manages the global `allowed_origins` CORS list.
 * PATCH sets per-site settings (article_prefix) on every auth path.
 */
import type { Env } from './env';
import { readRequestSession } from './auth/session';
import { isSameOrigin, canManage, activeOrgId, isAdminEmail } from './auth/middleware';
import { dashboardOrigins } from './auth/routes';
import {
  listOwnedSites, listAllowlistedSites, claimSite, verifySite, removeSite,
  withArticlePrefixes, setArticlePrefix, siteOrigins,
  SiteConflictError, NoClaimError, VerificationError,
} from './auth/sites-store';
import { timingSafeEqual } from './auth/crypto';
import { dataCorsHeaders } from './cors';
import {
  fetchAllowedOrigins, envAllowedOrigins, addKvAllowedOrigins, removeKvAllowedOrigins,
  CorruptAllowedOriginsError, ALLOWED_ORIGINS_KV_KEY,
} from './allowed-origins';
import { bareHostname } from './hostname';
import { isValidArticlePrefix, ARTICLE_PREFIX_HINT } from './article-prefix';

const SITES_PATH = '/admin/sites';
const VERIFY_PATH = '/admin/sites/verify';

export async function handleAdminSites(request: Request, env: Env): Promise<Response> {
  try {
    return await routeAdminSites(request, env);
  } catch (err) {
    if (!(err instanceof CorruptAllowedOriginsError)) throw err;
    console.log(`[admin] ${err.message}`);
    return Response.json({
      error: 'allowed_origins is corrupt',
      hint: `The SITE_CONFIG KV key "${ALLOWED_ORIGINS_KV_KEY}" is not a JSON array of origin strings, so it was not changed. Fix or delete it (wrangler kv key get/put --binding SITE_CONFIG ${ALLOWED_ORIGINS_KV_KEY}) and retry. /track keeps accepting ALLOWED_ORIGINS meanwhile.`,
    }, { status: 500, headers: dataCorsHeaders(request, env) });
  }
}

async function routeAdminSites(request: Request, env: Env): Promise<Response> {
  const cors = dataCorsHeaders(request, env);

  if (!env.SITE_CONFIG) {
    return Response.json({ error: 'KV not configured', hint: 'Add a [[kv_namespaces]] binding named SITE_CONFIG to wrangler.toml and deploy.' }, { status: 503, headers: cors });
  }

  const pathname = new URL(request.url).pathname;
  const isVerify = pathname === VERIFY_PATH;

  // Legacy mode: a valid X-API-Key manages the GLOBAL allowed_origins list
  // (programmatic/admin), unchanged for back-compat. It exists only on
  // /admin/sites: /verify is a session-only operation and must never fall
  // into the origin-list handler.
  const apiKey = request.headers.get('X-API-Key');
  if (pathname === SITES_PATH && apiKey && env.QUERY_API_KEY && timingSafeEqual(apiKey, env.QUERY_API_KEY)) {
    return handleAdminSitesLegacy(request, env, cors);
  }

  // Session mode: org-scoped management of the active organization's sites.
  const session = await readRequestSession(request, env);
  if (!session) {
    const hint = isVerify
      ? 'Verifying a site claim needs a dashboard session. Sign in via /api/auth/login.'
      : 'Sign in via /api/auth/login or include X-API-Key.';
    return Response.json({ error: 'Unauthorized', hint }, { status: 401, headers: cors });
  }

  // API-key session (self-hosted, no OIDC): belongs to no org and has the
  // X-API-Key's authority, so its sites are the global /track allowlist and
  // adding or removing one edits that list directly (single tenant: no DNS
  // claim). Mutations keep the same-origin CSRF guard.
  if (session.kind === 'api_key') {
    if (isVerify) {
      return Response.json({ error: 'Not available for API-key sessions', hint: 'API-key sessions add sites directly with POST /admin/sites; there is no claim to verify.' }, { status: 403, headers: cors });
    }
    if (request.method === 'GET') {
      return Response.json({ sites: await withArticlePrefixes(env.SITE_CONFIG, await listAllowlistedSites(env)) }, { headers: cors });
    }
    if (!['POST', 'DELETE', 'PATCH'].includes(request.method)) {
      return Response.json({ error: 'Method not allowed' }, { status: 405, headers: cors });
    }
    if (!isSameOrigin(request, dashboardOrigins(env))) {
      return Response.json({ error: 'Forbidden' }, { status: 403, headers: cors });
    }
    if (request.method === 'PATCH') {
      const change = await parseArticlePrefixPatch(request, cors);
      return change instanceof Response ? change : saveArticlePrefix(env, change, cors);
    }
    return handleApiKeySessionSiteChange(request, env, cors);
  }

  const orgId = activeOrgId(session);
  if (!orgId) return Response.json({ error: 'No active organization' }, { status: 403, headers: cors });

  // /verify only verifies a pending claim; listing and removal live on /admin/sites.
  if (isVerify && request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed', hint: 'Use POST /admin/sites/verify.' }, { status: 405, headers: { ...cors, Allow: 'POST' } });
  }

  if (request.method === 'GET') {
    const sites = await withArticlePrefixes(env.SITE_CONFIG, await listOwnedSites(env.SITE_CONFIG, orgId));
    return Response.json({ sites }, { headers: cors });
  }

  // Per-site settings: owner/admin of the org that owns the site, or a
  // superadmin for any site. Same CSRF guard as the other mutations.
  if (request.method === 'PATCH') {
    if (!isSameOrigin(request, dashboardOrigins(env))) {
      return Response.json({ error: 'Forbidden' }, { status: 403, headers: cors });
    }
    const superadmin = isAdminEmail(env.ADMIN_EMAILS, session.email);
    if (!superadmin && !canManage(session)) {
      return Response.json({ error: 'Insufficient role for this action' }, { status: 403, headers: cors });
    }
    const change = await parseArticlePrefixPatch(request, cors);
    if (change instanceof Response) return change;
    if (!superadmin && !(await listOwnedSites(env.SITE_CONFIG, orgId)).some((s) => s.hostname === change.hostname)) {
      return Response.json({ error: 'Forbidden', hint: 'This site is not in your active organization.' }, { status: 403, headers: cors });
    }
    return saveArticlePrefix(env, change, cors);
  }

  // Mutations require owner/admin role + a same-origin request (CSRF defense).
  if (request.method === 'POST' || request.method === 'DELETE') {
    if (!isSameOrigin(request, dashboardOrigins(env))) {
      return Response.json({ error: 'Forbidden' }, { status: 403, headers: cors });
    }
    if (!canManage(session)) {
      return Response.json({ error: 'Insufficient role for this action' }, { status: 403, headers: cors });
    }
    const body = await request.json().catch(() => ({})) as { hostname?: string; origin?: string; label?: string };
    const hostname = normalizeHostname(body.hostname || body.origin);
    if (!hostname) return Response.json({ error: 'hostname required', hint: 'Pass a plain hostname, e.g. example.com' }, { status: 400, headers: cors });

    if (request.method === 'DELETE') {
      const sites = await removeSite(env.SITE_CONFIG, orgId, hostname);
      return Response.json({ sites }, { headers: cors });
    }

    // POST: either start/resume a claim, or verify a pending claim. A hostname
    // is only added to the org (and granted query access) once DNS-verified, so
    // an org can't read a site it doesn't provably control.
    try {
      if (isVerify) {
        const sites = await verifySite(env.SITE_CONFIG, orgId, hostname, body.label);
        return Response.json({ verified: true, sites }, { headers: cors });
      }
      const result = await claimSite(env.SITE_CONFIG, orgId, hostname, body.label);
      if ('pending' in result) {
        return Response.json(result, { status: 202, headers: cors });
      }
      return Response.json({ sites: result }, { headers: cors });
    } catch (err) {
      if (err instanceof SiteConflictError) {
        return Response.json({ error: 'conflict', hint: 'This hostname is already verified by another organization.' }, { status: 409, headers: cors });
      }
      if (err instanceof NoClaimError) {
        return Response.json({ error: 'no_claim', hint: 'Start a claim with POST /admin/sites before verifying.' }, { status: 400, headers: cors });
      }
      if (err instanceof VerificationError) {
        return Response.json({
          error: 'verification_failed',
          hint: `Add a DNS TXT record at ${err.recordName} with value "${err.recordValue}", then verify again. DNS changes can take a few minutes.`,
          verification: { type: 'dns-txt', name: err.recordName, value: err.recordValue },
        }, { status: 422, headers: cors });
      }
      throw err;
    }
  }

  return Response.json({ error: 'Method not allowed' }, { status: 405, headers: cors });
}

/**
 * POST/DELETE /admin/sites `{ hostname }` from an API-key session: add or
 * remove the site's /track origins (https://<host> and https://www.<host>,
 * the pair a verified claim grants) in the global allowlist, like the
 * X-API-Key path does with `{ origin }`. Answers in the session shape,
 * `{ sites: [{ hostname, label, article_prefix? }] }`.
 */
async function handleApiKeySessionSiteChange(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
  const body = await request.json().catch(() => ({})) as { hostname?: unknown; origin?: unknown };
  const raw = typeof body.hostname === 'string' ? body.hostname : typeof body.origin === 'string' ? body.origin : undefined;
  const hostname = normalizeHostname(raw);
  if (!hostname) return Response.json({ error: 'hostname required', hint: 'Pass a plain hostname, e.g. { "hostname": "example.com" }' }, { status: 400, headers: cors });
  const origins = siteOrigins(hostname);
  const listSitesNow = async () => withArticlePrefixes(env.SITE_CONFIG, await listAllowlistedSites(env));

  if (request.method === 'POST') {
    await addKvAllowedOrigins(env.SITE_CONFIG, origins);
    return Response.json({ sites: await listSitesNow() }, { headers: cors });
  }

  await removeKvAllowedOrigins(env.SITE_CONFIG, origins);
  await setArticlePrefix(env.SITE_CONFIG, hostname, null);
  const sites = await listSitesNow();
  const configured = envAllowedOrigins(env).filter((o) => origins.includes(o));
  if (configured.length) {
    return Response.json({
      error: 'site is still configured in ALLOWED_ORIGINS',
      hint: `Removed from the runtime (KV) list, but ALLOWED_ORIGINS still lists ${configured.join(', ')}, so /track keeps accepting it. Remove it from wrangler.toml and redeploy.`,
      sites,
    }, { status: 409, headers: cors });
  }
  return Response.json({ sites }, { headers: cors });
}

interface ArticlePrefixChange {
  hostname: string;
  /** null clears the setting. */
  prefix: string | null;
}

/**
 * Parse a PATCH /admin/sites body `{ site, article_prefix }`. `null` or `""`
 * clears the prefix; anything else must pass isValidArticlePrefix. Returns the
 * change or a 400 Response.
 */
async function parseArticlePrefixPatch(request: Request, cors: Record<string, string>): Promise<ArticlePrefixChange | Response> {
  const usage = 'Body must be JSON, e.g. { "site": "example.com", "article_prefix": "/a/" }; send null or "" to clear the prefix.';
  let body: unknown;
  try { body = await request.json(); } catch {
    return Response.json({ error: 'Bad Request', hint: usage }, { status: 400, headers: cors });
  }
  const fields = (body && typeof body === 'object' ? body : {}) as { site?: unknown; article_prefix?: unknown };
  const hostname = normalizeHostname(typeof fields.site === 'string' ? fields.site : undefined);
  if (!hostname) return Response.json({ error: 'site required', hint: usage }, { status: 400, headers: cors });
  const raw = fields.article_prefix;
  if (raw === null || raw === '') return { hostname, prefix: null };
  if (!isValidArticlePrefix(raw)) {
    return Response.json({ error: 'Invalid article_prefix', hint: `${ARTICLE_PREFIX_HINT} Send null or "" to clear it.` }, { status: 400, headers: cors });
  }
  return { hostname, prefix: raw };
}

async function saveArticlePrefix(env: Env, change: ArticlePrefixChange, cors: Record<string, string>): Promise<Response> {
  await setArticlePrefix(env.SITE_CONFIG, change.hostname, change.prefix);
  return Response.json({ site: change.hostname, article_prefix: change.prefix }, { headers: cors });
}

/**
 * Accepts a bare hostname or an origin URL and returns the site's bare hostname
 * (lowercase, leading `www.` removed, as /track stores it in blob10), or null
 * if invalid.
 */
export function normalizeHostname(input: string | undefined): string | null {
  const raw = (input || '').trim();
  if (!raw) return null;
  let host = raw;
  if (raw.includes('://')) {
    try { host = new URL(raw).hostname; } catch { return null; }
  } else if (raw.includes('/')) {
    host = raw.split('/')[0];
  }
  host = bareHostname(host.toLowerCase());
  // Require a real dotted hostname: labels of [a-z0-9-] (no leading/trailing
  // hyphen), at least two labels, no leading/trailing/double dots.
  const HOSTNAME = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;
  return HOSTNAME.test(host) ? host : null;
}

/**
 * Legacy X-API-Key path: CRUD over the runtime (KV) part of the /track CORS
 * list. Responses list the effective allowlist (env + KV). Origins configured
 * in the ALLOWED_ORIGINS env var are config: DELETE removes the KV copy but
 * answers 409 while the env var still lists the origin.
 */
async function handleAdminSitesLegacy(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
  if (request.method === 'PATCH') {
    const change = await parseArticlePrefixPatch(request, cors);
    return change instanceof Response ? change : saveArticlePrefix(env, change, cors);
  }

  if (request.method === 'GET') {
    return Response.json({ sites: await fetchAllowedOrigins(env) }, { headers: cors });
  }

  if (request.method !== 'POST' && request.method !== 'DELETE') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: cors });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Bad Request', hint: 'Body must be JSON, e.g. { "origin": "https://example.com" }' }, { status: 400, headers: cors });
  }
  const rawOrigin = body && typeof body === 'object' ? (body as { origin?: unknown }).origin : undefined;
  const origin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
  if (!origin) return Response.json({ error: 'origin required', hint: 'Body must be JSON, e.g. { "origin": "https://example.com" }' }, { status: 400, headers: cors });

  if (request.method === 'POST') {
    try { new URL(origin); } catch {
      return Response.json({ error: 'origin must be a valid URL, e.g. https://example.com' }, { status: 400, headers: cors });
    }
    await addKvAllowedOrigins(env.SITE_CONFIG, [origin]);
    return Response.json({ sites: await fetchAllowedOrigins(env) }, { headers: cors });
  }

  // DELETE. Always drop the KV copy: older releases copied the whole env
  // list into KV, and that copy would keep an origin allowed after it is
  // removed from wrangler.toml.
  await removeKvAllowedOrigins(env.SITE_CONFIG, [origin]);
  const sites = await fetchAllowedOrigins(env);
  if (envAllowedOrigins(env).includes(origin)) {
    return Response.json({
      error: 'origin is still configured in ALLOWED_ORIGINS',
      hint: 'Removed from the runtime (KV) list, but the ALLOWED_ORIGINS env var still lists it, so /track keeps accepting it. Remove it from wrangler.toml and redeploy.',
      sites,
    }, { status: 409, headers: cors });
  }
  return Response.json({ sites }, { headers: cors });
}
