/**
 * Auth HTTP handlers: OIDC login, callback, logout, current-user, switch-org,
 * and the API-key login for deployments without OIDC. Mirrors the helpparibotti auth route, with the palvelureppu
 * subscription/billing check removed — any authenticated palvelureppu user gets
 * their organizations.
 *
 * `handleMe` additionally returns the active org's site list so the dashboard
 * can populate its site switcher in a single round-trip.
 */

import {
  generatePkce, generateState, generateNonce,
  buildOidcFlowCookie, readOidcFlowCookie, clearOidcFlowCookieHeader,
  buildAuthorizeUrl, exchangeCode, verifyIdToken, verifiedEmail, buildEndSessionUrl,
} from './oidc';
import {
  createSessionCookie, readRequestSession, clearSessionCookieHeader, buildOrgList,
  isOidcConfigured, apiKeyFingerprint, sessionCookieOptions,
} from './session';
import { servesDashboardSameOrigin } from './dashboard-mode';
import {
  maybeRefreshSession, storeRefreshToken, deleteRefreshToken,
} from './session-refresh';
import { activeOrgId, isSameOrigin } from './middleware';
import { listOwnedSites, listAllowlistedSites, withArticlePrefixes } from './sites-store';
import { hmacSha256, timingSafeEqual } from './crypto';
import { readCappedBody } from '../read-body';

const CALLBACK_PATH = '/api/auth/oidc/callback';
const OIDC_SCOPE = 'openid email profile orgs roles offline_access';

export interface AuthEnv {
  SITE_CONFIG: KVNamespace;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_REDIRECT_URI?: string;
  SESSION_SECRET?: string;
  DASHBOARD_URL?: string;
  /** "same-origin": the worker serves the dashboard itself (see dashboard-mode.ts). */
  DASHBOARD_ORIGIN_MODE?: string;
  COOKIE_DOMAIN?: string;
  ADMIN_EMAILS?: string;
  QUERY_API_KEY?: string;
  ALLOWED_ORIGINS?: string;
}

/**
 * DASHBOARD_URL as a URL, or null when it is unset or not an http(s) URL.
 * Anything else (`app.example.com` without a scheme, `data:`, ...) has the
 * opaque origin "null", which sandboxed and data: pages also send, so it must
 * never become a trusted origin.
 */
export function dashboardUrl(env: AuthEnv): URL | null {
  try {
    const url = new URL(env.DASHBOARD_URL || '');
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

const DASHBOARD_URL_HINT = 'Set DASHBOARD_URL in wrangler.toml [vars] to the dashboard\'s http(s) URL (e.g. https://app.example.com; http://localhost:4321 in .dev.vars for local development) and deploy. If this worker serves the dashboard itself as static assets, set DASHBOARD_ORIGIN_MODE = "same-origin" instead.';

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The request's own origin as the single trusted dashboard origin, but only
 * when it is https, or a loopback host (`wrangler dev` serves plain http on
 * localhost). A non-loopback http origin is spoofable on the network path, so
 * it gets no trusted dashboard origin and key sign-in, admin changes and
 * credentialed CORS are all refused there.
 */
function ownOriginIfTrustworthy(request: Request): string[] {
  const url = new URL(request.url);
  if (url.protocol === 'https:') return [url.origin];
  if (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname)) return [url.origin];
  return [];
}

/**
 * Dashboard origins permitted for credentialed CORS + the CSRF same-origin guard.
 * When the worker serves the dashboard itself, that is exactly the origin the
 * request was made to (its Host, which a browser page cannot forge) and
 * nothing else; DASHBOARD_URL is not consulted.
 */
export function dashboardOrigins(request: Request, env: AuthEnv): string[] {
  if (servesDashboardSameOrigin(env)) return ownOriginIfTrustworthy(request);
  const url = dashboardUrl(env);
  if (!url) return [];
  const origins = [url.origin];
  // Trust the local dev origin only when the configured dashboard is itself
  // local. Never by default: a worker without DASHBOARD_URL would otherwise
  // grant credentialed CORS and pass the CSRF guard for http://localhost:4321.
  if (url.hostname === 'localhost') origins.push('http://localhost:4321');
  return [...new Set(origins)];
}

/** Credentialed CORS headers — echoes the request origin only if it is an allowed dashboard origin. */
export function authCorsHeaders(request: Request, env: AuthEnv): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const allowed = dashboardOrigins(request, env).includes(origin);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (allowed) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

/**
 * Where sign-in and sign-out return to: the configured dashboard, never a
 * default. A worker that serves the dashboard returns to its own root.
 */
function homeUrl(request: Request, env: AuthEnv): string | null {
  if (servesDashboardSameOrigin(env)) return new URL('/', request.url).href;
  return dashboardUrl(env)?.href ?? null;
}

function dashboardUrlMissing(): Response {
  return new Response(JSON.stringify({ error: 'DASHBOARD_URL is not set or invalid', hint: DASHBOARD_URL_HINT }), {
    status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function originOf(request: Request): string {
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
}

/**
 * Allow only same-origin relative paths in the post-login redirect. Open-redirect
 * (OWASP A01) defense: `return_to` comes from the user and must not redirect out
 * of the service after authentication. Rejects absolute URLs, protocol-relative
 * (`//evil`), backslash tricks (`/\evil`) and control characters.
 */
export function safeReturnTo(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return '/';
  if (raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(raw)) return '/';
  return raw;
}

/** Resolve a return_to path into an absolute dashboard URL (homeUrl is checked by the caller). */
function dashboardRedirect(home: string, returnTo: string): string {
  return home.replace(/\/+$/, '') + safeReturnTo(returnTo);
}

export async function handleLogin(request: Request, env: AuthEnv): Promise<Response> {
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, SESSION_SECRET: secret } = env;
  if (!issuer || !clientId || !secret) {
    return jsonError('SSO is not configured', 503, {}, 'Set OIDC_ISSUER, OIDC_CLIENT_ID and the SESSION_SECRET secret to enable SSO.');
  }
  // Sign-in ends with a redirect to the dashboard; without a configured one
  // there is nowhere safe to send the user.
  if (!homeUrl(request, env)) return dashboardUrlMissing();
  const redirectUri = env.OIDC_REDIRECT_URI || originOf(request) + CALLBACK_PATH;
  const returnTo = safeReturnTo(new URL(request.url).searchParams.get('return_to'));
  const { verifier, challenge } = await generatePkce();
  const state = generateState();
  const nonce = generateNonce();
  const [authorizeUrl, flowCookie] = await Promise.all([
    buildAuthorizeUrl({ issuer, clientId, redirectUri, scope: OIDC_SCOPE, state, nonce, codeChallenge: challenge }),
    buildOidcFlowCookie({ state, nonce, verifier, returnTo, secret }),
  ]);
  const headers = new Headers({ Location: authorizeUrl, 'Cache-Control': 'no-store' });
  headers.append('Set-Cookie', flowCookie);
  return new Response(null, { status: 302, headers });
}

export async function handleCallback(request: Request, env: AuthEnv): Promise<Response> {
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret, SESSION_SECRET: secret } = env;
  if (!issuer || !clientId || !secret) {
    return jsonError('SSO is not configured', 503, {}, 'Set OIDC_ISSUER, OIDC_CLIENT_ID and the SESSION_SECRET secret to enable SSO.');
  }
  const home = homeUrl(request, env);
  if (!home) return dashboardUrlMissing();
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const errorParam = url.searchParams.get('error');
  const clearFlow = clearOidcFlowCookieHeader();

  function errResponse(error: string, status = 400, hint?: string): Response {
    const res = jsonError(error, status, {}, hint);
    res.headers.append('Set-Cookie', clearFlow);
    return res;
  }

  if (errorParam) return errResponse('Login cancelled', 400, errorParam);
  if (!code || !state) return errResponse('Invalid callback request');

  const flow = await readOidcFlowCookie(request, secret);
  if (!flow || flow.state !== state) return errResponse('Session expired or CSRF check failed');

  let idToken: string | undefined, grantedScope = '', refreshToken: string | null = null;
  try {
    const redirectUri = env.OIDC_REDIRECT_URI || originOf(request) + CALLBACK_PATH;
    const tokens = await exchangeCode({ issuer, clientId, clientSecret, code, codeVerifier: flow.verifier, redirectUri });
    idToken = tokens.id_token;
    grantedScope = tokens.scope || '';
    refreshToken = tokens.refresh_token || null;
  } catch (e) {
    return errResponse('Token exchange failed', 502, (e as Error).message);
  }

  let claims;
  try {
    claims = await verifyIdToken({ idToken: idToken as string, issuer, clientId, expectedNonce: flow.nonce });
  } catch (e) {
    return errResponse('Invalid ID token', 401, (e as Error).message);
  }

  const { name, picture, sub } = claims;
  // Only a provider-verified address goes into the session (it gates ADMIN_EMAILS).
  const email = verifiedEmail(claims);
  if (!sub) return errResponse('ID token has no subject', 401);

  // Fail-safe: if the orgs scope was not granted the org model is misconfigured.
  // Don't read that as "0 organizations" — distinguish a non-granted scope from a
  // genuinely empty membership.
  const orgsGranted = grantedScope.split(/\s+/).includes('orgs');
  if (!orgsGranted) {
    return errResponse('Organization support is not configured', 503, 'The identity provider did not grant the orgs scope.');
  }

  const orgs = buildOrgList(sub, Array.isArray(claims.orgs) ? claims.orgs : []);
  const active_org = sub; // default workspace is personal; switching is explicit

  const { cookieHeader, sid } = await createSessionCookie({
    email, name, picture, sub, orgs, active_org, secret,
    ...sessionCookieOptions(env),
  });

  // Store the refresh token in KV keyed by sid → enables silent orgs/roles
  // refresh without re-login.
  if (refreshToken) await storeRefreshToken(env, sid, refreshToken);

  const headers = new Headers({ Location: dashboardRedirect(home, flow.return_to), 'Cache-Control': 'no-store' });
  headers.append('Set-Cookie', cookieHeader);
  headers.append('Set-Cookie', clearFlow);
  return new Response(null, { status: 302, headers });
}

export async function handleLogout(request: Request, env: AuthEnv): Promise<Response> {
  const { OIDC_ISSUER: issuer } = env;
  const session = await readRequestSession(request, env).catch(() => null);
  // Only delete the stored refresh token on a same-origin request — prevents a
  // cross-site `<img src=.../logout>` from killing a victim's refresh token
  // (denial-of-session CSRF). The cookie is cleared unconditionally below, which
  // is harmless on its own.
  if (session && session.sid && isSameOrigin(request, dashboardOrigins(request, env))) {
    await deleteRefreshToken(env, session.sid);
  }
  const clearSession = clearSessionCookieHeader(sessionCookieOptions(env));
  const clearFlow = clearOidcFlowCookieHeader();
  const home = homeUrl(request, env);
  if (!home) {
    // No dashboard to return to: clear the cookies and say so.
    const headers = new Headers({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    headers.append('Set-Cookie', clearSession);
    headers.append('Set-Cookie', clearFlow);
    return new Response('Signed out.', { status: 200, headers });
  }
  let redirectUrl = home;
  // OIDC end-session only for SSO deployments. API-key sessions are honoured
  // only while OIDC is not configured, so signing out of one just clears the
  // cookie and returns to the dashboard.
  if (issuer && isOidcConfigured(env)) {
    try {
      redirectUrl = (await buildEndSessionUrl({ issuer, postLogoutRedirectUri: home })) || home;
    } catch { /* fall back to home */ }
  }
  const headers = new Headers({ Location: redirectUrl });
  headers.append('Set-Cookie', clearSession);
  headers.append('Set-Cookie', clearFlow);
  return new Response(null, { status: 302, headers });
}

export async function handleMe(request: Request, env: AuthEnv): Promise<Response> {
  const cors = authCorsHeaders(request, env);
  let session = await readRequestSession(request, env);
  if (!session) {
    return jsonError('Unauthorized', 401, cors, 'Sign in via /api/auth/login.');
  }

  if (session.kind === 'api_key') {
    // No user, no org: the API key reaches every allowlisted site.
    return new Response(JSON.stringify({
      authenticated: true,
      kind: 'api_key',
      email: '', name: '', picture: '', sub: null,
      orgs: [], active_org: null, role: null,
      sites: await withArticlePrefixes(env.SITE_CONFIG, await listAllowlistedSites(env)),
    }), { headers: { 'Content-Type': 'application/json', ...cors } });
  }

  // Silent refresh: pull fresh orgs/roles if stale and set an updated cookie.
  let refreshCookie: string | null = null;
  try {
    const r = await maybeRefreshSession(request, env, session);
    session = r.session as typeof session;
    refreshCookie = r.cookieHeader;
  } catch (e) {
    console.warn('[auth/me] refresh skipped:', (e as Error).message);
  }

  const activeId = activeOrgId(session);
  const active = (session.orgs || []).find((o) => o.id === activeId) || null;
  const sites = activeId ? await withArticlePrefixes(env.SITE_CONFIG, await listOwnedSites(env.SITE_CONFIG, activeId)) : [];

  const headers = new Headers({ 'Content-Type': 'application/json', ...cors });
  if (refreshCookie) headers.append('Set-Cookie', refreshCookie);
  return new Response(JSON.stringify({
    authenticated: true,
    kind: 'sso',
    email: session.email,
    name: session.name,
    picture: session.picture,
    sub: session.sub,
    orgs: session.orgs || [],
    active_org: activeId,
    role: active ? active.role : null,
    sites,
  }), { headers });
}

/**
 * POST /api/auth/switch-org — change the active workspace.
 *
 * IDOR defense: the target org must exist in the session's orgs list (derived
 * from the signed ID token), otherwise 403. CSRF defense: the request must come
 * from an allowed dashboard origin.
 */
export async function handleSwitchOrg(request: Request, env: AuthEnv): Promise<Response> {
  const cors = authCorsHeaders(request, env);
  if (!isSameOrigin(request, dashboardOrigins(request, env))) {
    return jsonError('Forbidden', 403, cors);
  }
  const session = await readRequestSession(request, env);
  if (!session) return jsonError('Unauthorized', 401, cors);

  let body: { org_id?: string };
  try { body = await request.json(); } catch { return jsonError('Invalid request body', 400, cors); }
  const targetId = body && body.org_id;
  if (!targetId) return jsonError('org_id is required', 400, cors);

  const target = (session.orgs || []).find((o) => o.id === targetId);
  if (!target) return jsonError('Forbidden', 403, cors); // no membership → no existence hint

  const { cookieHeader } = await createSessionCookie({
    email: session.email, name: session.name, picture: session.picture,
    sub: session.sub, orgs: session.orgs, active_org: target.id,
    sid: session.sid, exp: session.exp, orgs_refreshed_at: session.orgs_refreshed_at,
    secret: env.SESSION_SECRET || '', ...sessionCookieOptions(env),
  });
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors });
  headers.append('Set-Cookie', cookieHeader);
  return new Response(JSON.stringify({ ok: true, active_org: target.id, role: target.role }), { headers });
}

/**
 * Sign-in methods this deployment offers, for the dashboard's sign-in screen.
 * Exactly one is available: SSO when OIDC is configured, otherwise API-key
 * login when QUERY_API_KEY is set.
 */
export function loginMethods(env: AuthEnv): { oidc: boolean; apiKey: boolean } {
  const oidc = isOidcConfigured(env);
  return { oidc, apiKey: !oidc && !!env.QUERY_API_KEY };
}

/** GET /api/auth/methods — unauthenticated; tells the dashboard which sign-in to render. */
export function handleMethods(request: Request, env: AuthEnv): Response {
  return new Response(JSON.stringify(loginMethods(env)), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...authCorsHeaders(request, env) },
  });
}

/** Fixed pause before answering a wrong key: a cheap brake on guessing, without a rate-limit store. */
export const KEY_LOGIN_FAILURE_DELAY_MS = 1000;
/** `{ "key": "..." }` never needs more; larger bodies get 413 before parsing. */
export const KEY_LOGIN_MAX_BODY_BYTES = 4096;
/** Longer submitted keys are rejected before hashing. */
export const KEY_LOGIN_MAX_KEY_LENGTH = 512;

/**
 * POST /api/auth/key-login `{ "key": string }` — dashboard sign-in for
 * self-hosted deployments without OIDC. A correct QUERY_API_KEY gets the same
 * signed session cookie as SSO, marked `kind: 'api_key'` and carrying a
 * fingerprint of the key, so rotating QUERY_API_KEY ends the session.
 *
 * Answers 404 when OIDC is configured: on an SSO deployment the endpoint does
 * not exist, and a 503 would read as a temporary outage worth retrying.
 */
export async function handleKeyLogin(
  request: Request, env: AuthEnv, { failureDelayMs = KEY_LOGIN_FAILURE_DELAY_MS }: { failureDelayMs?: number } = {},
): Promise<Response> {
  const cors = authCorsHeaders(request, env);
  const json = (body: unknown, status: number, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors, ...extra },
    });

  if (isOidcConfigured(env)) {
    return json({ error: 'Not Found', hint: 'This deployment signs in with SSO. Use GET /api/auth/login; X-API-Key keeps working for programmatic access.' }, 404);
  }
  // The CSRF guard below only means something against an explicit dashboard
  // origin (DASHBOARD_URL, or the worker's own when it serves the dashboard);
  // never fall back to a default one for a full-access sign-in.
  if (!servesDashboardSameOrigin(env) && !dashboardUrl(env)) {
    return json({ error: 'DASHBOARD_URL is not set or invalid', hint: `API-key sign-in only accepts requests from the dashboard's origin. ${DASHBOARD_URL_HINT}` }, 503);
  }
  if (!isSameOrigin(request, dashboardOrigins(request, env))) return json({ error: 'Forbidden' }, 403);
  if (!env.QUERY_API_KEY) {
    return json({ error: 'API-key login is not configured', hint: 'Set the key with `wrangler secret put QUERY_API_KEY`, then sign in with it.' }, 503);
  }
  // Submitted keys over the cap are refused before hashing, so a longer
  // configured key could never sign in: say so instead of answering 401.
  if (env.QUERY_API_KEY.length > KEY_LOGIN_MAX_KEY_LENGTH) {
    return json({ error: 'QUERY_API_KEY is too long for API-key sign-in', hint: `Key sign-in accepts keys up to ${KEY_LOGIN_MAX_KEY_LENGTH} characters. Rotate to a shorter key with \`wrangler secret put QUERY_API_KEY\` (e.g. \`openssl rand -hex 32\`).` }, 503);
  }
  const secret = env.SESSION_SECRET;
  if (!secret) {
    return json({ error: 'SESSION_SECRET is not set', hint: 'API-key login issues a signed session cookie. Run `wrangler secret put SESSION_SECRET` with a random value of at least 32 characters, then sign in again.' }, 503);
  }

  const text = await readCappedBody(request, KEY_LOGIN_MAX_BODY_BYTES);
  if (text === null) {
    return json({ error: 'Payload Too Large', hint: `The request body must not exceed ${KEY_LOGIN_MAX_BODY_BYTES} bytes.` }, 413);
  }
  let provided = '';
  try {
    const body = JSON.parse(text) as { key?: unknown } | null;
    if (body && typeof body.key === 'string') provided = body.key;
  } catch { /* treated like a wrong key */ }

  const reject = async (reason: string) => {
    // Never log key material: only why the attempt failed.
    console.warn(`[auth/key-login] rejected sign-in attempt: ${reason}`);
    if (failureDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, failureDelayMs));
    return json({ error: 'Invalid API key' }, 401);
  };
  if (!provided) return reject('no key in the request body');
  if (provided.length > KEY_LOGIN_MAX_KEY_LENGTH) return reject(`key longer than ${KEY_LOGIN_MAX_KEY_LENGTH} characters`);

  // Compare MACs, not the raw strings: equal length whatever was sent, so the
  // comparison time says nothing about the key's length or content.
  const [given, expected] = await Promise.all([hmacSha256(secret, provided), hmacSha256(secret, env.QUERY_API_KEY)]);
  if (!timingSafeEqual(given, expected)) return reject('wrong key');

  const { cookieHeader } = await createSessionCookie({
    email: '', sub: null, orgs: [], active_org: null, secret,
    ...sessionCookieOptions(env),
    kind: 'api_key', key_fp: await apiKeyFingerprint(secret, env.QUERY_API_KEY),
  });
  return json({ ok: true }, 200, { 'Set-Cookie': cookieHeader });
}

function jsonError(message: string, status: number, cors: Record<string, string> = {}, hint?: string): Response {
  return new Response(JSON.stringify(hint ? { error: message, hint } : { error: message }), {
    status, headers: { 'Content-Type': 'application/json', ...cors },
  });
}
