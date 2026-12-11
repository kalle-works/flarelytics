import { describe, it, expect, vi } from 'vitest';
import { checkAnalyticsEngineAccess } from '../src/cloudflare.js';

describe('checkAnalyticsEngineAccess', () => {
  it('runs SQL against the account Analytics Engine endpoint with the token, as the worker will', async () => {
    const fetchImpl = vi.fn(async () => new Response('[]', { status: 200 }));
    const result = await checkAnalyticsEngineAccess('tok', 'abcdef0123456789abcdef0123456789', fetchImpl);

    expect(result).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/abcdef0123456789abcdef0123456789/analytics_engine/sql');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer tok' });
  });

  it('reports the API error when the token lacks the permission', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }), {
          status: 403,
        }),
    );
    expect(await checkAnalyticsEngineAccess('tok', 'acc', fetchImpl)).toEqual({
      ok: false,
      error: 'HTTP 403: Authentication error',
    });
  });
});
