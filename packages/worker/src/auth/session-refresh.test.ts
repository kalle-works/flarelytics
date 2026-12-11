import { describe, it, expect, vi } from 'vitest';
import { maybeRefreshSession, REFRESH_KV_PREFIX } from './session-refresh';
import type { SessionPayload } from './session';

describe('maybeRefreshSession', () => {
  it('keeps the session unchanged when userinfo returns another subject (never adopt their orgs)', async () => {
    const issuer = 'https://idp-refresh.test';
    const store = new Map<string, string>([[`${REFRESH_KV_PREFIX}sid-1`, 'refresh-token']]);
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => { store.set(k, v); },
      delete: async (k: string) => { store.delete(k); },
    } as unknown as KVNamespace;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`, jwks_uri: `${issuer}/jwks` });
      }
      if (url === `${issuer}/token`) return Response.json({ access_token: 'access-token', refresh_token: 'rotated' });
      if (url === `${issuer}/userinfo`) return Response.json({ sub: 'someone-else', orgs: [{ id: 'their-org', name: 'Theirs', role: 'owner' }] });
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const session: SessionPayload = {
      sid: 'sid-1', email: 'a@b.c', name: '', picture: '', sub: 'user-1',
      orgs: [{ id: 'user-1', name: 'Personal', role: 'owner' }], active_org: 'user-1',
      orgs_refreshed_at: 0, iat: 0, exp: Math.floor(Date.now() / 1000) + 3600,
    };
    try {
      const result = await maybeRefreshSession(new Request('https://api/api/auth/me'), {
        SITE_CONFIG: kv, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'flarelytics',
        SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
      }, session);
      expect(result.cookieHeader).toBeNull();
      expect(result.session).toBe(session);
    } finally {
      fetchMock.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it('never refreshes an API-key session against the provider, even with a stale refresh stamp', async () => {
    const store = new Map<string, string>([[`${REFRESH_KV_PREFIX}sid-key`, 'refresh-token']]);
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => { store.set(k, v); },
      delete: async (k: string) => { store.delete(k); },
    } as unknown as KVNamespace;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('an API-key session must not reach the provider');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session: SessionPayload = {
      sid: 'sid-key', email: '', name: '', picture: '', sub: null, orgs: [], active_org: null,
      orgs_refreshed_at: 0, iat: 0, exp: Math.floor(Date.now() / 1000) + 3600, kind: 'api_key', key_fp: '0123456789abcdef',
    };
    try {
      const result = await maybeRefreshSession(new Request('https://api/api/auth/me'), {
        SITE_CONFIG: kv, OIDC_ISSUER: 'https://idp-refresh-key.test', OIDC_CLIENT_ID: 'flarelytics',
        SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
      }, session);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result).toEqual({ session, cookieHeader: null });
    } finally {
      fetchMock.mockRestore();
      vi.restoreAllMocks();
    }
  });
});
