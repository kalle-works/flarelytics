import { describe, it, expect, vi } from 'vitest';
import { fetchAllowedOrigins, ALLOWED_ORIGINS_KV_KEY } from './allowed-origins';

function mockKV(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    kv: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => { store.set(k, v); },
      delete: async (k: string) => { store.delete(k); },
    } as unknown as KVNamespace,
  };
}

describe('fetchAllowedOrigins', () => {
  it('keeps every env origin once the KV list exists (a verified site must not lock out configured sites)', async () => {
    const { kv } = mockKV({ [ALLOWED_ORIGINS_KV_KEY]: JSON.stringify(['https://verified.com']) });
    const origins = await fetchAllowedOrigins({ ALLOWED_ORIGINS: 'https://a.com, https://b.com', SITE_CONFIG: kv });
    expect(origins.sort()).toEqual(['https://a.com', 'https://b.com', 'https://verified.com']);
  });

  it('falls back to the env list when the KV value is corrupt instead of throwing', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const corrupt of ['{not json', '"https://a.com"', '{"a":1}']) {
      const { kv } = mockKV({ [ALLOWED_ORIGINS_KV_KEY]: corrupt });
      await expect(fetchAllowedOrigins({ ALLOWED_ORIGINS: 'https://a.com', SITE_CONFIG: kv })).resolves.toEqual(['https://a.com']);
    }
    vi.restoreAllMocks();
  });
});

