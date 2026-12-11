import { describe, it, expect } from 'vitest';
import {
  listSites, siteOwner, claimSite, verifySite, removeSite, listAllowlistedSites, getArticlePrefix,
  SiteConflictError, NoClaimError, VerificationError,
  type PendingClaim,
} from './sites-store';
import { CorruptAllowedOriginsError } from '../allowed-origins';

function mockKV() {
  const store = new Map<string, string>();
  return {
    store,
    kv: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => { store.set(k, v); },
      delete: async (k: string) => { store.delete(k); },
    } as unknown as KVNamespace,
  };
}

/** Fake DNS-over-HTTPS that returns a TXT record containing `value`. */
function dohWith(value: string | null): typeof fetch {
  return (async () => new Response(
    JSON.stringify(value ? { Answer: [{ data: `"${value}"` }] } : { Answer: [] }),
    { status: 200 },
  )) as unknown as typeof fetch;
}

describe('claimSite', () => {
  it('returns a pending DNS-TXT claim for an unowned hostname (no access granted yet)', async () => {
    const { kv } = mockKV();
    const result = await claimSite(kv, 'org-1', 'example.com', 'Example') as PendingClaim;
    expect(result.pending).toBe(true);
    expect(result.verification.type).toBe('dns-txt');
    expect(result.verification.name).toBe('_flarelytics.example.com');
    expect(result.verification.value).toMatch(/^flarelytics-site-verification=/);
    // Not added to the org and not owned until verified.
    expect(await listSites(kv, 'org-1')).toEqual([]);
    expect(await siteOwner(kv, 'example.com')).toBeNull();
  });

  it('reuses a stable token across repeated claims', async () => {
    const { kv } = mockKV();
    const a = await claimSite(kv, 'org-1', 'example.com') as PendingClaim;
    const b = await claimSite(kv, 'org-1', 'example.com') as PendingClaim;
    expect(a.verification.value).toBe(b.verification.value);
  });

  it('gives a legacy www. owner key no ownership: claiming the apex needs DNS proof, for any org', async () => {
    const { kv } = mockKV();
    await kv.put('site_owner:www.example.com', 'org-2');
    expect(await claimSite(kv, 'org-2', 'example.com')).toHaveProperty('pending', true);
    expect(await claimSite(kv, 'org-1', 'example.com')).toHaveProperty('pending', true);
  });

  it('rejects claiming a hostname owned by another org (IDOR/cross-tenant)', async () => {
    const { kv } = mockKV();
    await kv.put('site_owner:example.com', 'org-2');
    await expect(claimSite(kv, 'org-1', 'example.com')).rejects.toBeInstanceOf(SiteConflictError);
  });

  it('is idempotent when the org already owns the hostname', async () => {
    const { kv } = mockKV();
    await kv.put('site_owner:example.com', 'org-1');
    const result = await claimSite(kv, 'org-1', 'example.com', 'Example');
    expect(result).toEqual([{ hostname: 'example.com', label: 'Example' }]);
  });

  it('gives a site the org already owns both /track origins (sites verified before the www. rule had only one)', async () => {
    const { kv, store } = mockKV();
    store.set('site_owner:example.com', 'org-1');
    store.set('allowed_origins', JSON.stringify(['https://example.com']));
    await claimSite(kv, 'org-1', 'example.com');
    expect(JSON.parse(store.get('allowed_origins')!).sort()).toEqual(['https://example.com', 'https://www.example.com']);
  });
});

describe('verifySite', () => {
  it('grants ownership when the DNS TXT record matches', async () => {
    const { kv, store } = mockKV();
    const claim = await claimSite(kv, 'org-1', 'example.com', 'Example') as PendingClaim;
    const token = claim.verification.value;
    const sites = await verifySite(kv, 'org-1', 'example.com', 'Example', dohWith(token));
    expect(sites).toEqual([{ hostname: 'example.com', label: 'Example' }]);
    expect(await siteOwner(kv, 'example.com')).toBe('org-1');
    expect(store.get('site_claim:org-1:example.com')).toBeUndefined(); // claim consumed
    // /track strips www. when storing blob10, so a verified site accepts both origins.
    expect(JSON.parse(store.get('allowed_origins')!).sort()).toEqual(['https://example.com', 'https://www.example.com']);
  });

  it('does not accept the TXT record at _flarelytics.www.<host> as proof for the apex', async () => {
    // Whoever controls only www (delegated DNS, or www.<public suffix>) must not get the apex.
    const { kv } = mockKV();
    const claim = await claimSite(kv, 'org-1', 'example.com') as PendingClaim;
    const doh = (async (url: string) => new Response(JSON.stringify(
      url.includes(encodeURIComponent('_flarelytics.www.example.com')) ? { Answer: [{ data: `"${claim.verification.value}"` }] } : { Answer: [] },
    ), { status: 200 })) as unknown as typeof fetch;
    await expect(verifySite(kv, 'org-1', 'example.com', undefined, doh)).rejects.toBeInstanceOf(VerificationError);
    expect(await siteOwner(kv, 'example.com')).toBeNull();
  });

  it('fails verification when the TXT record is absent', async () => {
    const { kv } = mockKV();
    await claimSite(kv, 'org-1', 'example.com');
    await expect(verifySite(kv, 'org-1', 'example.com', undefined, dohWith(null))).rejects.toBeInstanceOf(VerificationError);
    expect(await siteOwner(kv, 'example.com')).toBeNull();
  });

  it('fails verification when the TXT token does not match', async () => {
    const { kv } = mockKV();
    await claimSite(kv, 'org-1', 'example.com');
    await expect(verifySite(kv, 'org-1', 'example.com', undefined, dohWith('flarelytics-site-verification=wrong'))).rejects.toBeInstanceOf(VerificationError);
  });

  it('throws NoClaimError when verifying without a pending claim', async () => {
    const { kv } = mockKV();
    await expect(verifySite(kv, 'org-1', 'example.com', undefined, dohWith('x'))).rejects.toBeInstanceOf(NoClaimError);
  });

  it('rejects verification if another org grabbed ownership first', async () => {
    const { kv } = mockKV();
    await claimSite(kv, 'org-1', 'example.com');
    await kv.put('site_owner:example.com', 'org-2');
    await expect(verifySite(kv, 'org-1', 'example.com', undefined, dohWith('x'))).rejects.toBeInstanceOf(SiteConflictError);
  });
});

describe('site settings lifecycle', () => {
  const PREFIX = JSON.stringify({ article_prefix: '/a/' });

  it('a newly verified owner starts without the settings an earlier owner left', async () => {
    const { kv } = mockKV();
    await kv.put('site_settings:example.com', PREFIX);
    const claim = await claimSite(kv, 'org-1', 'example.com') as PendingClaim;
    await verifySite(kv, 'org-1', 'example.com', undefined, dohWith(claim.verification.value));
    expect(await getArticlePrefix(kv, 'example.com')).toBeNull();
  });

  it('removing a site clears its settings, also when a first attempt failed halfway', async () => {
    const { kv, store } = mockKV();
    await kv.put('org:org-1:sites', JSON.stringify([{ hostname: 'a.com', label: 'a.com' }]));
    await kv.put('site_owner:a.com', 'org-1');
    await kv.put('site_settings:a.com', PREFIX);
    // The settings delete fails once; the retry must still clear them.
    let failSettingsDelete = true;
    const flaky = {
      ...kv,
      get: kv.get, put: kv.put,
      delete: async (k: string) => {
        if (k === 'site_settings:a.com' && failSettingsDelete) { failSettingsDelete = false; throw new Error('KV unavailable'); }
        store.delete(k);
      },
    } as unknown as KVNamespace;
    await expect(removeSite(flaky, 'org-1', 'a.com')).rejects.toThrow('KV unavailable');
    await removeSite(flaky, 'org-1', 'a.com');
    expect(store.get('site_settings:a.com')).toBeUndefined();
  });
});

describe('verifySite racing a verify by the same org', () => {
  it('keeps the settings when the org already became owner during verification', async () => {
    const { kv, store } = mockKV();
    const claim = await claimSite(kv, 'org-1', 'example.com') as PendingClaim;
    // The first owner read sees no owner; a concurrent verify of the same org
    // then commits ownership and sets a prefix before the re-check.
    let ownerReads = 0;
    const racing = {
      ...kv, put: kv.put, delete: kv.delete,
      get: async (k: string) => {
        if (k === 'site_owner:example.com' && ++ownerReads === 2) {
          store.set('site_owner:example.com', 'org-1');
          store.set('site_settings:example.com', JSON.stringify({ article_prefix: '/a/' }));
        }
        return store.get(k) ?? null;
      },
    } as unknown as KVNamespace;
    await verifySite(racing, 'org-1', 'example.com', undefined, dohWith(claim.verification.value));
    expect(await getArticlePrefix(kv, 'example.com')).toBe('/a/');
    expect(await siteOwner(kv, 'example.com')).toBe('org-1');
  });
});

describe('listAllowlistedSites', () => {
  it('lists allowlisted origins as bare hostnames and leaves out loopback dev origins', async () => {
    const { kv } = mockKV();
    await kv.put('allowed_origins', JSON.stringify(['http://127.0.0.1:8787', 'https://www.added.com']));
    const sites = await listAllowlistedSites({
      ALLOWED_ORIGINS: 'https://example.com,http://localhost:4321,http://app.localhost:3000,http://[::1]:8080',
      SITE_CONFIG: kv,
    });
    expect(sites.map((s) => s.hostname).sort()).toEqual(['added.com', 'example.com']);
  });
});

describe('removeSite', () => {
  it('removes the site, releases global ownership, and drops the global /track origin', async () => {
    const { kv, store } = mockKV();
    const claim = await claimSite(kv, 'org-1', 'a.com') as PendingClaim;
    await verifySite(kv, 'org-1', 'a.com', undefined, dohWith(claim.verification.value));
    expect(JSON.parse(store.get('allowed_origins')!)).toContain('https://a.com');
    const after = await removeSite(kv, 'org-1', 'a.com');
    expect(after).toEqual([]);
    expect(await siteOwner(kv, 'a.com')).toBeNull(); // released for re-claim
    // The org no longer owns this site, so /track must stop accepting (and
    // billing) events for it — the origins verifySite added are released too.
    expect(JSON.parse(store.get('allowed_origins')!)).toEqual([]);
  });

  it('leaves other origins in the global allowlist untouched', async () => {
    const { kv, store } = mockKV();
    const claimA = await claimSite(kv, 'org-1', 'a.com') as PendingClaim;
    await verifySite(kv, 'org-1', 'a.com', undefined, dohWith(claimA.verification.value));
    const claimB = await claimSite(kv, 'org-1', 'b.com') as PendingClaim;
    await verifySite(kv, 'org-1', 'b.com', undefined, dohWith(claimB.verification.value));
    await removeSite(kv, 'org-1', 'a.com');
    const origins = JSON.parse(store.get('allowed_origins')!);
    expect(origins).not.toContain('https://a.com');
    expect(origins).toContain('https://b.com');
  });

  it('changes nothing when the origin list is corrupt, so no half-removed site is left behind', async () => {
    const { kv, store } = mockKV();
    store.set('site_owner:a.com', 'org-1');
    store.set('org:org-1:sites', JSON.stringify([{ hostname: 'a.com', label: 'A' }]));
    store.set('allowed_origins', '["https://a.com"');
    await expect(removeSite(kv, 'org-1', 'a.com')).rejects.toBeInstanceOf(CorruptAllowedOriginsError);
    expect(store.get('site_owner:a.com')).toBe('org-1');
    expect(JSON.parse(store.get('org:org-1:sites')!)).toEqual([{ hostname: 'a.com', label: 'A' }]);
  });

  it('releases the origins on a retry after the owner key is already gone', async () => {
    // A previous call deleted site_owner:a.com and then failed.
    const { kv, store } = mockKV();
    store.set('org:org-1:sites', JSON.stringify([{ hostname: 'a.com', label: 'A' }]));
    store.set('allowed_origins', JSON.stringify(['https://a.com', 'https://www.a.com', 'https://b.com']));
    await removeSite(kv, 'org-1', 'a.com');
    expect(JSON.parse(store.get('allowed_origins')!)).toEqual(['https://b.com']);
  });

  it('leaves the origins of a site the org never had (e.g. added through X-API-Key) alone', async () => {
    const { kv, store } = mockKV();
    store.set('allowed_origins', JSON.stringify(['https://api-added.com']));
    await removeSite(kv, 'org-1', 'api-added.com');
    expect(JSON.parse(store.get('allowed_origins')!)).toEqual(['https://api-added.com']);
  });

  it('does not release ownership held by a different org', async () => {
    const { kv } = mockKV();
    await kv.put('site_owner:a.com', 'org-2');
    await removeSite(kv, 'org-1', 'a.com');
    expect(await siteOwner(kv, 'a.com')).toBe('org-2');
  });
});

describe('listSites', () => {
  it('returns empty when nothing configured', async () => {
    const { kv } = mockKV();
    expect(await listSites(kv, 'org-1')).toEqual([]);
  });

  it('tolerates corrupt KV JSON', async () => {
    const { kv, store } = mockKV();
    store.set('org:org-1:sites', '{not json');
    expect(await listSites(kv, 'org-1')).toEqual([]);
  });
});
