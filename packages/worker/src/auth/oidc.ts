/**
 * OpenID Connect client for the palvelureppu identity provider
 * (https://id.palvelureppu.fi). Authorization Code flow with PKCE, signed
 * flow-state cookie, full ES256 ID-token verification against the provider's
 * JWKS, refresh-token grant, and userinfo lookup.
 *
 * Ported from the helpparibotti worker (worker/lib/oidc.js). The provider
 * signs ID tokens with ES256 (P-256), which we verify here — never trusting
 * unverified token claims.
 */

import {
  base64urlEncode, base64urlDecode, hmacSha256, timingSafeEqual,
  randomBytes, utf8ToBytes, bytesToUtf8, sha256Base64Url, verifyEs256,
} from './crypto';

const FLOW_COOKIE = '__Host-fl_oidc_flow';
const FLOW_COOKIE_TTL = 10 * 60;
const DISCOVERY_TTL_MS = 5 * 60 * 1000;
const CLOCK_SKEW_SECS = 30;

interface OidcDiscovery {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
}

interface Jwk { kid?: string; use?: string; kty?: string; crv?: string; x?: string; y?: string }

interface Jwks {
  keys?: Jwk[];
}

export interface OidcTokens {
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  scope?: string;
  expires_in?: number;
}

export interface OidcClaims {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  iat?: number;
  nonce?: string;
  orgs?: Array<{ id: string; name?: string; role?: string }>;
  roles?: string[];
}

export interface OidcFlowState {
  state: string;
  nonce: string;
  verifier: string;
  return_to: string;
  iat: number;
}

const _memCache = new Map<string, { data: unknown; expiresAt: number }>();

export async function fetchDiscovery(issuer: string): Promise<OidcDiscovery> {
  return cachedJson(trimSlash(issuer) + '/.well-known/openid-configuration') as Promise<OidcDiscovery>;
}

/**
 * The provider's JWKS. Cached for 5 minutes in memory and at the edge;
 * `bypassCache` skips both, for when a token names a key the cached copy
 * doesn't have yet (key rotation).
 */
export async function fetchJwks(jwksUri: string, { bypassCache = false } = {}): Promise<Jwks> {
  return cachedJson(jwksUri, bypassCache) as Promise<Jwks>;
}

async function cachedJson(url: string, bypassCache = false): Promise<unknown> {
  const now = Date.now();
  const cached = _memCache.get(url);
  if (!bypassCache && cached && cached.expiresAt > now) return cached.data;
  const headers = { Accept: 'application/json' };
  // `cache: 'no-store'` (compatibility_date >= 2024-11-11) bypasses the edge
  // cache that the default path fills via cf.cacheTtl. workers-types doesn't
  // declare the field on RequestInit yet, hence the cast.
  const init = bypassCache
    ? ({ cache: 'no-store', headers } as RequestInit)
    : { cf: { cacheTtl: 300, cacheEverything: true }, headers };
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`OIDC fetch ${res.status} ${url}`);
  const data = await res.json();
  _memCache.set(url, { data, expiresAt: now + DISCOVERY_TTL_MS });
  return data;
}

export async function generatePkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64urlEncode(randomBytes(32));
  const challenge = await sha256Base64Url(verifier);
  return { verifier, challenge };
}

export function generateState(): string { return base64urlEncode(randomBytes(24)); }
export function generateNonce(): string { return base64urlEncode(randomBytes(24)); }

export async function buildOidcFlowCookie(
  { state, nonce, verifier, returnTo, secret }:
  { state: string; nonce: string; verifier: string; returnTo?: string; secret: string },
): Promise<string> {
  if (!secret) throw new Error('SESSION_SECRET is not set');
  const payload: OidcFlowState = { state, nonce, verifier, return_to: returnTo || '/', iat: Math.floor(Date.now() / 1000) };
  const payloadB64 = base64urlEncode(utf8ToBytes(JSON.stringify(payload)));
  const mac = await hmacSha256(secret, payloadB64);
  const value = `${payloadB64}.${base64urlEncode(mac)}`;
  return [`${FLOW_COOKIE}=${value}`, `Path=/`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Max-Age=${FLOW_COOKIE_TTL}`].join('; ');
}

export function clearOidcFlowCookieHeader(): string {
  return [`${FLOW_COOKIE}=`, `Path=/`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Max-Age=0`].join('; ');
}

export async function readOidcFlowCookie(request: Request, secret: string): Promise<OidcFlowState | null> {
  if (!secret) return null;
  const cookieHeader = request.headers.get('Cookie') || '';
  const re = new RegExp('(?:^|;\\s*)' + FLOW_COOKIE.replace(/[-]/g, '\\$&') + '=([^;]+)');
  const match = cookieHeader.match(re);
  if (!match) return null;
  const value = match[1];
  const dot = value.lastIndexOf('.');
  if (dot < 1) return null;
  const payloadB64 = value.slice(0, dot);
  const macB64 = value.slice(dot + 1);
  let expected: Uint8Array, received: Uint8Array;
  try {
    expected = await hmacSha256(secret, payloadB64);
    received = base64urlDecode(macB64);
  } catch { return null; }
  if (!timingSafeEqual(expected, received)) return null;
  let payload: OidcFlowState;
  try { payload = JSON.parse(bytesToUtf8(base64urlDecode(payloadB64))); } catch { return null; }
  if (!payload || typeof payload.iat !== 'number') return null;
  if (payload.iat + FLOW_COOKIE_TTL < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

export async function buildAuthorizeUrl(
  { issuer, clientId, redirectUri, scope, state, nonce, codeChallenge }:
  { issuer: string; clientId: string; redirectUri: string; scope?: string; state: string; nonce: string; codeChallenge: string },
): Promise<string> {
  const disc = await fetchDiscovery(issuer);
  const url = new URL(disc.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', scope || 'openid email profile orgs roles');
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export async function exchangeCode(
  { issuer, clientId, clientSecret, code, codeVerifier, redirectUri }:
  { issuer: string; clientId: string; clientSecret?: string; code: string; codeVerifier: string; redirectUri: string },
): Promise<OidcTokens> {
  const disc = await fetchDiscovery(issuer);
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: codeVerifier });
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (clientSecret) headers['Authorization'] = 'Basic ' + btoa(`${clientId}:${clientSecret}`);
  const res = await fetch(disc.token_endpoint, { method: 'POST', headers, body });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OIDC /token ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = await res.json() as OidcTokens;
  if (!data.id_token) throw new Error('OIDC /token response has no id_token');
  return data;
}

/**
 * Exchange a refresh token for a new access token. The provider rotates refresh
 * tokens, so the response may carry a new refresh_token that must replace the
 * stored one.
 */
export async function refreshTokens(
  { issuer, clientId, clientSecret, refreshToken }:
  { issuer: string; clientId: string; clientSecret?: string; refreshToken: string },
): Promise<OidcTokens> {
  const disc = await fetchDiscovery(issuer);
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (clientSecret) headers['Authorization'] = 'Basic ' + btoa(`${clientId}:${clientSecret}`);
  const res = await fetch(disc.token_endpoint, { method: 'POST', headers, body });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OIDC refresh ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = await res.json() as OidcTokens;
  if (!data.access_token) throw new Error('refresh response has no access_token');
  return data;
}

/**
 * Fetch the user's current claims (sub, orgs, roles, email…) from the userinfo
 * endpoint with an access token. This reflects live org membership from the
 * provider, used by silent refresh rather than a stale ID token.
 */
export async function fetchUserinfo(issuer: string, accessToken: string): Promise<OidcClaims> {
  const disc = await fetchDiscovery(issuer);
  if (!disc.userinfo_endpoint) throw new Error('discovery document has no userinfo_endpoint');
  const res = await fetch(disc.userinfo_endpoint, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OIDC userinfo ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json() as Promise<OidcClaims>;
}

/**
 * The claims' email, or '' unless the provider marks it verified. The session
 * email decides ADMIN_EMAILS superadmin access, so an address the user merely
 * typed in at the provider must never reach it.
 */
export function verifiedEmail(claims: OidcClaims): string {
  return claims.email_verified === true && typeof claims.email === 'string' ? claims.email : '';
}

export async function verifyIdToken(
  { idToken, issuer, clientId, expectedNonce }:
  { idToken: string; issuer: string; clientId: string; expectedNonce?: string },
): Promise<OidcClaims> {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('id_token: not in JWS Compact format');
  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string }, payload: OidcClaims;
  try {
    header = JSON.parse(bytesToUtf8(base64urlDecode(headerB64)));
    payload = JSON.parse(bytesToUtf8(base64urlDecode(payloadB64)));
  } catch { throw new Error('id_token: header or payload is not JSON'); }
  if (header.alg !== 'ES256') throw new Error(`id_token: only ES256 is allowed, got ${header.alg}`);
  const disc = await fetchDiscovery(issuer);
  const jwk = await findSigningKey(disc.jwks_uri, header.kid);
  const sig = base64urlDecode(sigB64);
  if (sig.length !== 64) throw new Error('id_token: ES256 signature must be 64 bytes');
  const ok = await verifyEs256(jwk, `${headerB64}.${payloadB64}`, sig);
  if (!ok) throw new Error('id_token: invalid signature');
  const now = Math.floor(Date.now() / 1000);
  const expectedIss = trimSlash(issuer);
  if (trimSlash(payload.iss || '') !== expectedIss) throw new Error(`id_token: invalid iss (${payload.iss})`);
  const audOk = Array.isArray(payload.aud) ? payload.aud.includes(clientId) : payload.aud === clientId;
  if (!audOk) throw new Error('id_token: aud does not match client_id');
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECS < now) throw new Error('id_token: expired');
  if (typeof payload.iat === 'number' && payload.iat - CLOCK_SKEW_SECS > now) throw new Error('id_token: iat is in the future');
  if (expectedNonce && payload.nonce !== expectedNonce) throw new Error('id_token: nonce mismatch');
  return payload;
}

/**
 * The JWKS key that signed a token. A token naming a `kid` must be verified
 * with exactly that key: when the cached JWKS lacks it (the provider rotated
 * keys), the JWKS is refetched once past every cache, and a kid still missing
 * fails. A token without a `kid` is accepted only when the JWKS holds a single
 * EC signing key, so the choice is never a guess.
 */
async function findSigningKey(jwksUri: string, kid: string | undefined): Promise<Jwk> {
  const pick = (jwks: Jwks): Jwk | undefined => {
    const keys = jwks.keys || [];
    if (kid) return keys.find((k) => k.kid === kid);
    const ecSigningKeys = keys.filter((k) => k.kty === 'EC' && (!k.use || k.use === 'sig'));
    return ecSigningKeys.length === 1 ? ecSigningKeys[0] : undefined;
  };
  let jwk = pick(await fetchJwks(jwksUri));
  if (!jwk && kid) jwk = pick(await fetchJwks(jwksUri, { bypassCache: true }));
  if (!jwk) {
    throw new Error(kid
      ? `id_token: no JWKS key with kid "${kid}", even after refetching the JWKS`
      : 'id_token: no kid in the header and the JWKS has no single EC signing key to use');
  }
  return jwk;
}

export async function buildEndSessionUrl(
  { issuer, idTokenHint, postLogoutRedirectUri }:
  { issuer: string; idTokenHint?: string; postLogoutRedirectUri?: string },
): Promise<string | null> {
  const disc = await fetchDiscovery(issuer);
  const endpoint = disc.end_session_endpoint;
  if (!endpoint) return null;
  const url = new URL(endpoint);
  if (idTokenHint) url.searchParams.set('id_token_hint', idTokenHint);
  if (postLogoutRedirectUri) url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
  return url.toString();
}

function trimSlash(s: string): string { return String(s || '').replace(/\/+$/, ''); }
