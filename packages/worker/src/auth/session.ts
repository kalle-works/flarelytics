/**
 * Signed (HMAC-SHA256) stateless session cookie. The cookie carries the user's
 * identity, their organizations, and the active organization — no server-side
 * session store. Org→site scoping is resolved per-request from KV, so it is
 * deliberately NOT embedded here (keeps the cookie small and makes site edits
 * take effect immediately).
 *
 * Cookie security (secure by default): `__Secure-` prefix, HttpOnly, Secure.
 * When the worker serves the dashboard itself (DASHBOARD_ORIGIN_MODE =
 * "same-origin") the cookie is host-only with SameSite=Lax: dashboard and API
 * share one origin, so no cross-site rule applies. Otherwise, when
 * COOKIE_DOMAIN is set (e.g. `flarelytics.dev`) the cookie is scoped to that
 * registrable domain with SameSite=Lax, making `app.` ↔ `api.` requests
 * first-party same-site — robust against Safari/Chrome third-party-cookie
 * blocking. Without a domain (local/preview) it falls back to the degraded
 * SameSite=None cross-site mode.
 *
 * Ported from the helpparibotti worker (worker/lib/session.js), minus billing.
 */

import {
  base64urlEncode, base64urlDecode, hmacSha256, timingSafeEqual,
  randomBytes, utf8ToBytes, bytesToUtf8,
} from './crypto';
import { type DashboardModeEnv, servesDashboardSameOrigin } from './dashboard-mode';

export const SESSION_COOKIE_NAME = '__Secure-fl_session';
const COOKIE_MAXAGE = 8 * 60 * 60;

export interface Org {
  id: string;
  name: string;
  role: string;
}

export interface SessionPayload {
  sid: string;
  email: string;
  name: string;
  picture: string;
  sub: string | null;
  orgs: Org[];
  active_org: string | null;
  orgs_refreshed_at: number;
  iat: number;
  exp: number;
  /**
   * Absent for SSO sessions. `api_key` marks a session issued by
   * POST /api/auth/key-login on a deployment without OIDC: it has no user or
   * org and the same full access as the X-API-Key header.
   */
  kind?: 'api_key';
  /** API-key sessions only: apiKeyFingerprint() of the QUERY_API_KEY that was used to sign in. */
  key_fp?: string;
}

/**
 * What readSession needs to decide whether an API-key session is still valid.
 * Without it, API-key sessions are rejected (fail closed), so a caller that
 * forgets the check can never honour one.
 */
export interface ApiKeySessionCheck {
  /** The current QUERY_API_KEY. A session signed in with an older key no longer matches. */
  queryApiKey?: string;
  /** API-key sessions are only honoured while OIDC is not configured. */
  oidcConfigured: boolean;
}

/** Env fields every session read needs. */
export interface SessionEnv {
  SESSION_SECRET?: string;
  QUERY_API_KEY?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
}

export interface CookieOptions {
  /** Registrable domain for the cookie (e.g. `flarelytics.dev`). Empty → no Domain attr, SameSite=None. */
  cookieDomain?: string;
  /**
   * The dashboard is served from the worker's own origin: host-only cookie
   * with SameSite=Lax. Wins over cookieDomain.
   */
  sameOriginDashboard?: boolean;
}

/** Cookie scope for this deployment; every session cookie the worker sets or clears uses it. */
export function sessionCookieOptions(env: DashboardModeEnv & { COOKIE_DOMAIN?: string }): CookieOptions {
  if (servesDashboardSameOrigin(env)) return { sameOriginDashboard: true };
  return { cookieDomain: env.COOKIE_DOMAIN };
}

/**
 * Synthetic personal workspace. The user's own `sub` is the org id, so a user
 * always has at least one workspace and existing per-`sub` data stays visible.
 */
export function personalOrg(sub: string): Org {
  return { id: sub, name: 'Personal', role: 'owner' };
}

/**
 * Merge the synthetic personal org with the provider's org memberships into one
 * list. Personal is always first (default workspace). De-dupes by id.
 */
export function buildOrgList(sub: string | null, claimOrgs?: Array<{ id?: string; name?: string; role?: string }>): Org[] {
  const list: Org[] = sub ? [personalOrg(sub)] : [];
  for (const o of claimOrgs || []) {
    if (!o || !o.id || o.id === sub) continue;
    list.push({ id: o.id, name: o.name || '', role: o.role || 'member' });
  }
  return list;
}

/** SSO is available when the provider and client are configured (the secret is checked where it is used). */
export function isOidcConfigured(env: Pick<SessionEnv, 'OIDC_ISSUER' | 'OIDC_CLIENT_ID'>): boolean {
  return !!(env.OIDC_ISSUER && env.OIDC_CLIENT_ID);
}

/**
 * Short, non-reversible fingerprint of QUERY_API_KEY stored in API-key
 * sessions: the first 16 hex chars of HMAC-SHA256(SESSION_SECRET, key). It
 * lets every request confirm the key has not been rotated since sign-in
 * without putting the key (or a plain hash of it) in the cookie.
 */
export async function apiKeyFingerprint(secret: string, apiKey: string): Promise<string> {
  const mac = await hmacSha256(secret, 'flarelytics-api-key-session:' + apiKey);
  let hex = '';
  for (let i = 0; i < 8; i++) hex += mac[i].toString(16).padStart(2, '0');
  return hex;
}

/** Read the request's session with the API-key checks derived from env. Use this in handlers. */
export function readRequestSession(request: Request, env: SessionEnv): Promise<SessionPayload | null> {
  return readSession(request, env.SESSION_SECRET || '', {
    queryApiKey: env.QUERY_API_KEY,
    oidcConfigured: isOidcConfigured(env),
  });
}

function buildCookieHeader(name: string, value: string, maxAge: number, opts: CookieOptions): string {
  const attrs = [`${name}=${value}`, `Path=/`, `HttpOnly`, `Secure`, `Max-Age=${maxAge}`];
  if (opts.sameOriginDashboard) {
    // Host-only (no Domain): only the worker's own origin, which is also the
    // dashboard's, ever receives it.
    attrs.push(`SameSite=Lax`);
  } else if (opts.cookieDomain) {
    attrs.push(`Domain=${opts.cookieDomain}`, `SameSite=Lax`);
  } else {
    // Degraded cross-site mode (no shared registrable domain). Required for the
    // cookie to be sent at all when dashboard and worker are on different sites.
    attrs.push(`SameSite=None`);
  }
  return attrs.join('; ');
}

export async function createSessionCookie(
  {
    email, name, picture, sub, orgs, active_org, secret,
    sid: keepSid, exp: keepExp, orgs_refreshed_at, cookieDomain, sameOriginDashboard, kind, key_fp,
  }: {
    email: string;
    name?: string;
    picture?: string;
    sub: string | null;
    orgs?: Org[];
    active_org?: string | null;
    secret: string;
    sid?: string;
    exp?: number;
    orgs_refreshed_at?: number;
    cookieDomain?: string;
    sameOriginDashboard?: boolean;
    kind?: 'api_key';
    key_fp?: string;
  },
): Promise<{ cookieHeader: string; sid: string; payload: SessionPayload }> {
  if (!secret) throw new Error('SESSION_SECRET is not set');
  const sid = keepSid || base64urlEncode(randomBytes(16));
  const now = Math.floor(Date.now() / 1000);
  const orgList = (Array.isArray(orgs) && orgs.length) ? orgs : buildOrgList(sub, []);
  // active_org is always explicit and must belong to orgs; otherwise default to sub.
  const active = orgList.some((o) => o.id === active_org) ? (active_org as string) : (sub || null);
  const exp = keepExp || (now + COOKIE_MAXAGE);
  const payload: SessionPayload = {
    sid, email,
    name: name || '',
    picture: picture || '',
    sub: sub || null,
    orgs: orgList,
    active_org: active,
    orgs_refreshed_at: orgs_refreshed_at || now,
    iat: now,
    exp,
  };
  if (kind) {
    payload.kind = kind;
    payload.key_fp = key_fp;
  }
  const payloadB64 = base64urlEncode(utf8ToBytes(JSON.stringify(payload)));
  const macBytes = await hmacSha256(secret, payloadB64);
  const value = `${payloadB64}.${base64urlEncode(macBytes)}`;
  const maxAge = Math.max(1, exp - now);
  const cookieHeader = buildCookieHeader(SESSION_COOKIE_NAME, value, maxAge, { cookieDomain, sameOriginDashboard });
  return { cookieHeader, sid, payload };
}

export function clearSessionCookieHeader(opts: CookieOptions): string {
  return buildCookieHeader(SESSION_COOKIE_NAME, '', 0, opts);
}

export async function readSession(
  request: Request, secret: string, apiKeyCheck?: ApiKeySessionCheck,
): Promise<SessionPayload | null> {
  if (!secret) return null;
  const cookieHeader = request.headers.get('Cookie') || '';
  const match = cookieHeader.match(
    new RegExp('(?:^|;\\s*)' + SESSION_COOKIE_NAME.replace(/[-]/g, '\\$&') + '=([^;]+)'),
  );
  if (!match) return null;
  const value = match[1];
  const dot = value.lastIndexOf('.');
  if (dot < 1) return null;
  const payloadB64 = value.slice(0, dot);
  const macB64 = value.slice(dot + 1);
  let expectedMac: Uint8Array;
  try { expectedMac = await hmacSha256(secret, payloadB64); } catch { return null; }
  let receivedMac: Uint8Array;
  try { receivedMac = base64urlDecode(macB64); } catch { return null; }
  if (!timingSafeEqual(expectedMac, receivedMac)) return null;
  let payload: SessionPayload;
  try { payload = JSON.parse(bytesToUtf8(base64urlDecode(payloadB64))); } catch { return null; }
  if (!payload || typeof payload.exp !== 'number') return null;
  if (payload.exp * 1000 < Date.now()) return null;
  if (payload.kind !== undefined) {
    if (payload.kind !== 'api_key') return null;
    if (!apiKeyCheck || apiKeyCheck.oidcConfigured || !apiKeyCheck.queryApiKey) return null;
    if (typeof payload.key_fp !== 'string') return null;
    const expectedFp = await apiKeyFingerprint(secret, apiKeyCheck.queryApiKey);
    if (!timingSafeEqual(expectedFp, payload.key_fp)) return null;
  }
  if (!Array.isArray(payload.orgs)) {
    payload.orgs = buildOrgList(payload.sub, []);
    payload.active_org = payload.sub;
  }
  if (typeof payload.orgs_refreshed_at !== 'number') {
    payload.orgs_refreshed_at = payload.iat || 0;
  }
  return payload;
}
