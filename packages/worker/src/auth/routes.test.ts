import { describe, it, expect, vi } from 'vitest';
import { safeReturnTo, dashboardOrigins, authCorsHeaders, handleMe, handleSwitchOrg, handleLogin, handleCallback, handleKeyLogin, handleLogout, loginMethods } from './routes';
import { buildOidcFlowCookie } from './oidc';
import type { AuthEnv } from './routes';
import { createSessionCookie, buildOrgList, readSession } from './session';
import { makeSigningKey, signToken } from './test-signing-key';

const SECRET = 'test-session-secret-at-least-32-chars-long';

function mockKV() {
  const store = new Map<string, string>();
  return {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  } as unknown as KVNamespace;
}

function makeEnv(over: Partial<AuthEnv> = {}): AuthEnv {
  return {
    SITE_CONFIG: mockKV(),
    OIDC_ISSUER: 'https://id.palvelureppu.fi',
    OIDC_CLIENT_ID: 'flarelytics',
    SESSION_SECRET: SECRET,
    DASHBOARD_URL: 'https://app.flarelytics.dev',
    COOKIE_DOMAIN: 'flarelytics.dev',
    ADMIN_EMAILS: 'kalle@kalle.works',
    ...over,
  };
}

async function signedCookiePair(env: AuthEnv, opts: Parameters<typeof createSessionCookie>[0]) {
  const { cookieHeader } = await createSessionCookie(opts);
  return cookieHeader.split(';')[0];
}

describe('safeReturnTo', () => {
  it('allows same-origin relative paths', () => {
    expect(safeReturnTo('/dashboard')).toBe('/dashboard');
    expect(safeReturnTo('/?site=a.com')).toBe('/?site=a.com');
  });
  it('rejects absolute, protocol-relative, backslash and control chars', () => {
    expect(safeReturnTo('https://evil.com')).toBe('/');
    expect(safeReturnTo('//evil.com')).toBe('/');
    expect(safeReturnTo('/\\evil')).toBe('/');
    expect(safeReturnTo('/a\x00b')).toBe('/');
    expect(safeReturnTo(null)).toBe('/');
  });
});

describe('dashboardOrigins / authCorsHeaders', () => {
  it('includes the configured dashboard origin and excludes localhost in production', () => {
    const origins = dashboardOrigins(new Request('https://api/x'), makeEnv());
    expect(origins).toContain('https://app.flarelytics.dev');
    expect(origins).not.toContain('http://localhost:4321');
  });

  it('trusts no origin for a DASHBOARD_URL that is not an http(s) URL (its origin would be "null")', () => {
    for (const DASHBOARD_URL of ['app.flarelytics.dev', 'data:text/html,x', 'javascript:alert(1)']) {
      expect(dashboardOrigins(new Request('https://api/x'), makeEnv({ DASHBOARD_URL })), DASHBOARD_URL).toEqual([]);
    }
    const req = new Request('https://api/x', { headers: { Origin: 'null' } });
    expect(authCorsHeaders(req, makeEnv({ DASHBOARD_URL: 'app.flarelytics.dev' }))['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('trusts localhost only when DASHBOARD_URL itself is a localhost URL', () => {
    expect(dashboardOrigins(new Request('https://api/x'), makeEnv({ DASHBOARD_URL: 'http://localhost:4321' }))).toContain('http://localhost:4321');
    expect(dashboardOrigins(new Request('https://api/x'), makeEnv({ DASHBOARD_URL: undefined }))).toEqual([]);
    expect(dashboardOrigins(new Request('https://api/x'), makeEnv({ DASHBOARD_URL: 'https://localhost.evil.example' }))).not.toContain('http://localhost:4321');
    expect(dashboardOrigins(new Request('https://api/x'), makeEnv({ DASHBOARD_URL: 'https://app.example.com/?from=localhost' }))).not.toContain('http://localhost:4321');
  });
  it('echoes an allowed origin with credentials', () => {
    const req = new Request('https://api/x', { headers: { Origin: 'https://app.flarelytics.dev' } });
    const h = authCorsHeaders(req, makeEnv());
    expect(h['Access-Control-Allow-Origin']).toBe('https://app.flarelytics.dev');
    expect(h['Access-Control-Allow-Credentials']).toBe('true');
  });
  it('does not echo a foreign origin', () => {
    const req = new Request('https://api/x', { headers: { Origin: 'https://evil.com' } });
    const h = authCorsHeaders(req, makeEnv());
    expect(h['Access-Control-Allow-Origin']).toBeUndefined();
  });
});

describe('handleLogin', () => {
  it('returns 503 when SSO is not configured', async () => {
    const res = await handleLogin(new Request('https://api/api/auth/login'), makeEnv({ OIDC_ISSUER: undefined }));
    expect(res.status).toBe(503);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: 'SSO is not configured', hint: expect.any(String) });
  });
});

describe('SSO without a dashboard URL', () => {
  it('answers 503 with a hint at login and callback instead of redirecting to a default dashboard', async () => {
    const env = makeEnv({ DASHBOARD_URL: undefined });
    const login = await handleLogin(new Request('https://api/api/auth/login'), env);
    expect(login.status).toBe(503);
    expect(((await login.json()) as { hint: string }).hint).toContain('DASHBOARD_URL');
    const callback = await handleCallback(new Request('https://api/api/auth/oidc/callback?code=c&state=s'), env);
    expect(callback.status).toBe(503);
    expect(callback.headers.get('Location')).toBeNull();
  });

  it('signs out without redirecting anywhere', async () => {
    const res = await handleLogout(new Request('https://api/api/auth/logout'), makeEnv({ DASHBOARD_URL: undefined }));
    expect(res.headers.get('Location')).toBeNull();
    expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });
});

describe('handleCallback', () => {
  it('rejects a callback whose state does not match the signed flow cookie (login CSRF), before any token exchange', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('token exchange must not be attempted');
    });
    try {
      const flowCookie = (await buildOidcFlowCookie({ state: 'state-from-login', nonce: 'n', verifier: 'v', secret: SECRET })).split(';')[0];
      const res = await handleCallback(new Request('https://api/api/auth/oidc/callback?code=attacker-code&state=attacker-state', {
        headers: { Cookie: flowCookie },
      }), makeEnv());
      expect(res.status).toBe(400);
      // Callback failures use the worker-wide { error, hint? } JSON shape, not plain text.
      expect(res.headers.get('Content-Type')).toContain('application/json');
      expect(await res.json()).toEqual({ error: 'Session expired or CSRF check failed' });
      expect(res.headers.get('Set-Cookie') ?? '').not.toContain('__Secure-fl_session=');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });
});

describe('handleCallback session email', () => {
  let issuerSeq = 0;

  /** Run a full callback against a fake provider whose id_token carries `claims`. */
  async function loginWith(claims: Record<string, unknown>) {
    const issuer = `https://idp-callback-${++issuerSeq}.test`;
    const key = await makeSigningKey('k1');
    const now = Math.floor(Date.now() / 1000);
    const idToken = await signToken(key, { iss: issuer, aud: 'flarelytics', sub: 'user-1', exp: now + 300, iat: now, nonce: 'n-1', ...claims });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
      }
      if (url === `${issuer}/token`) return Response.json({ id_token: idToken, scope: 'openid email orgs' });
      if (url === `${issuer}/jwks`) return Response.json({ keys: [key.jwk] });
      throw new Error(`unexpected fetch ${url}`);
    });
    try {
      const flowCookie = (await buildOidcFlowCookie({ state: 's-1', nonce: 'n-1', verifier: 'v', secret: SECRET })).split(';')[0];
      const res = await handleCallback(new Request('https://api/api/auth/oidc/callback?code=c&state=s-1', {
        headers: { Cookie: flowCookie },
      }), makeEnv({ OIDC_ISSUER: issuer }));
      expect(res.status).toBe(302);
      const sessionCookie = /__Secure-fl_session=[^;]+/.exec(res.headers.get('Set-Cookie') ?? '')![0];
      return readSession(new Request('https://api/', { headers: { Cookie: sessionCookie } }), SECRET);
    } finally { fetchSpy.mockRestore(); }
  }

  // makeEnv lists kalle@kalle.works in ADMIN_EMAILS.
  it('keeps an ADMIN_EMAILS address out of the session unless the provider marks it verified', async () => {
    expect((await loginWith({ email: 'kalle@kalle.works', email_verified: false }))?.email).toBe('');
    expect((await loginWith({ email: 'kalle@kalle.works' }))?.email).toBe('');
  });

  it('puts a verified address in the session', async () => {
    expect((await loginWith({ email: 'kalle@kalle.works', email_verified: true }))?.email).toBe('kalle@kalle.works');
  });
});

describe('handleMe', () => {
  it('401 when unauthenticated', async () => {
    const res = await handleMe(new Request('https://api/api/auth/me'), makeEnv());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized', hint: expect.any(String) });
  });

  it('returns orgs, active_org, role and only the sites the org owns when authenticated', async () => {
    const env = makeEnv();
    await env.SITE_CONFIG.put('org:org-a:sites', JSON.stringify([
      { hostname: 'acme.com', label: 'Acme' },
      { hostname: 'www.legacy.com', label: 'Legacy' }, // inert www. entry
      { hostname: 'moved.com', label: 'Moved' }, // owned by another org now
    ]));
    await env.SITE_CONFIG.put('site_owner:acme.com', 'org-a');
    await env.SITE_CONFIG.put('site_owner:legacy.com', 'org-a');
    await env.SITE_CONFIG.put('site_owner:moved.com', 'org-b');
    const cookie = await signedCookiePair(env, {
      email: 'm@b.c', sub: 'u1',
      orgs: buildOrgList('u1', [{ id: 'org-a', name: 'Acme', role: 'admin' }]),
      active_org: 'org-a', secret: SECRET, cookieDomain: 'flarelytics.dev',
    });
    const res = await handleMe(new Request('https://api/api/auth/me', { headers: { Cookie: cookie } }), env);
    expect(res.status).toBe(200);
    const body = await res.json() as { authenticated: boolean; active_org: string; role: string; sites: unknown[] };
    expect(body.authenticated).toBe(true);
    expect(body.active_org).toBe('org-a');
    expect(body.role).toBe('admin');
    expect(body.sites).toEqual([{ hostname: 'acme.com', label: 'Acme' }]);
  });
});

describe('handleSwitchOrg', () => {
  const ORIGIN = 'https://app.flarelytics.dev';

  it('rejects without a same-origin header (CSRF)', async () => {
    const env = makeEnv();
    const cookie = await signedCookiePair(env, { email: 'a@b.c', sub: 'u1', secret: SECRET });
    const res = await handleSwitchOrg(new Request('https://api/api/auth/switch-org', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: 'u1' }),
    }), env);
    expect(res.status).toBe(403);
  });

  it('rejects switching to an org the user is not a member of (IDOR)', async () => {
    const env = makeEnv();
    const cookie = await signedCookiePair(env, {
      email: 'a@b.c', sub: 'u1', orgs: buildOrgList('u1', []), active_org: 'u1', secret: SECRET,
    });
    const res = await handleSwitchOrg(new Request('https://api/api/auth/switch-org', {
      method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: 'org-not-mine' }),
    }), env);
    expect(res.status).toBe(403);
  });

  it('switches to a member org and re-issues the cookie', async () => {
    const env = makeEnv();
    const cookie = await signedCookiePair(env, {
      email: 'a@b.c', sub: 'u1',
      orgs: buildOrgList('u1', [{ id: 'org-a', name: 'Acme', role: 'admin' }]),
      active_org: 'u1', secret: SECRET,
    });
    const res = await handleSwitchOrg(new Request('https://api/api/auth/switch-org', {
      method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: 'org-a' }),
    }), env);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; active_org: string };
    expect(body.ok).toBe(true);
    expect(body.active_org).toBe('org-a');
    expect(res.headers.get('Set-Cookie')).toContain('__Secure-fl_session=');
  });

  it('401 when unauthenticated even with a same-origin header', async () => {
    const env = makeEnv();
    const res = await handleSwitchOrg(new Request('https://api/api/auth/switch-org', {
      method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: 'u1' }),
    }), env);
    expect(res.status).toBe(401);
  });
});

describe('API-key login (self-hosted, no OIDC)', () => {
  const ORIGIN = 'https://app.flarelytics.dev';
  const KEY = 'self-hosted-query-api-key';

  function keyEnv(over: Partial<AuthEnv> = {}): AuthEnv {
    return makeEnv({ OIDC_ISSUER: undefined, OIDC_CLIENT_ID: undefined, QUERY_API_KEY: KEY, ...over });
  }
  function keyLogin(key: unknown, headers: Record<string, string> = { Origin: ORIGIN }) {
    return new Request('https://api/api/auth/key-login', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ key }),
    });
  }

  it('offers exactly one sign-in method: SSO when OIDC is configured, the API key otherwise', () => {
    expect(loginMethods(makeEnv({ QUERY_API_KEY: KEY }))).toEqual({ oidc: true, apiKey: false });
    expect(loginMethods(keyEnv())).toEqual({ oidc: false, apiKey: true });
  });

  it('answers a wrong key with 401 and sets no cookie', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await handleKeyLogin(keyLogin('self-hosted-query-api-kez'), keyEnv(), { failureDelayMs: 0 });
    expect(res.status).toBe(401);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('is unavailable when OIDC is configured, even with the right key', async () => {
    const res = await handleKeyLogin(keyLogin(KEY), makeEnv({ QUERY_API_KEY: KEY }), { failureDelayMs: 0 });
    expect(res.status).toBe(404);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('rejects a cross-origin POST with the right key (CSRF) and sets no cookie', async () => {
    const res = await handleKeyLogin(keyLogin(KEY, { Origin: 'https://evil.example' }), keyEnv(), { failureDelayMs: 0 });
    expect(res.status).toBe(403);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('answers 413 for a body over 4 KB, before parsing, and sets no cookie', async () => {
    const req = new Request('https://api/api/auth/key-login', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({ key: KEY, pad: 'x'.repeat(5000) }),
    });
    const res = await handleKeyLogin(req, keyEnv(), { failureDelayMs: 0 });
    expect(res.status).toBe(413);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('refuses a submitted key over 512 characters before hashing it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sign = vi.spyOn(crypto.subtle, 'sign');
    try {
      const res = await handleKeyLogin(keyLogin('k'.repeat(600)), keyEnv(), { failureDelayMs: 0 });
      expect(res.status).toBe(401);
      expect(sign).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); }
  });

  it('answers 503 with a hint when the configured QUERY_API_KEY is over 512 characters', async () => {
    const longKey = 'k'.repeat(600);
    const res = await handleKeyLogin(keyLogin(longKey), keyEnv({ QUERY_API_KEY: longKey }), { failureDelayMs: 0 });
    expect(res.status).toBe(503);
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(((await res.json()) as { hint: string }).hint).toContain('QUERY_API_KEY');
  });

  it('answers 503 for a DASHBOARD_URL that is not an http(s) URL', async () => {
    const res = await handleKeyLogin(keyLogin(KEY, { Origin: 'null' }), keyEnv({ DASHBOARD_URL: 'app.flarelytics.dev' }), { failureDelayMs: 0 });
    expect(res.status).toBe(503);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('logs a failed attempt without the submitted key', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await handleKeyLogin(keyLogin('guess-number-one'), keyEnv(), { failureDelayMs: 0 });
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('guess-number-one');
    } finally { vi.restoreAllMocks(); }
  });

  it('answers 503 with a hint when DASHBOARD_URL is unset, instead of trusting a default origin', async () => {
    const res = await handleKeyLogin(keyLogin(KEY, { Origin: 'http://localhost:4321' }), keyEnv({ DASHBOARD_URL: undefined }), { failureDelayMs: 0 });
    expect(res.status).toBe(503);
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(((await res.json()) as { hint: string }).hint).toContain('DASHBOARD_URL');
  });

  it('answers 503 with a wrangler hint when SESSION_SECRET is unset', async () => {
    const res = await handleKeyLogin(keyLogin(KEY), keyEnv({ SESSION_SECRET: undefined }), { failureDelayMs: 0 });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { hint: string }).hint).toContain('wrangler secret put SESSION_SECRET');
  });
});
