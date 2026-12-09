import { describe, it, expect, vi } from 'vitest';
import { visitorHash, handleTrack } from './track';
import { handleTrackerJs } from './tracker-script';
import type { Env } from './env';

describe('visitorHash', () => {
  it('scopes the hash per-site: same ip/ua/date on two different sites produces different hashes', async () => {
    const env = { VISITOR_SALT: undefined, QUERY_API_KEY: 'shared-key' };
    const a = await visitorHash(env, '1.2.3.4', 'Mozilla/5.0', 'site-a.com');
    const b = await visitorHash(env, '1.2.3.4', 'Mozilla/5.0', 'site-b.com');
    expect(a).not.toBe(b);
  });

  it('changes when the salt changes (VISITOR_SALT overrides QUERY_API_KEY)', async () => {
    const withoutSalt = await visitorHash({ VISITOR_SALT: undefined, QUERY_API_KEY: 'key-1' }, '1.2.3.4', 'Mozilla/5.0', 'site-a.com');
    const withSalt = await visitorHash({ VISITOR_SALT: 'dedicated-salt', QUERY_API_KEY: 'key-1' }, '1.2.3.4', 'Mozilla/5.0', 'site-a.com');
    expect(withoutSalt).not.toBe(withSalt);
  });

  it('falls back to QUERY_API_KEY when VISITOR_SALT is unset (same hash as an explicit salt equal to the key)', async () => {
    const fallback = await visitorHash({ VISITOR_SALT: undefined, QUERY_API_KEY: 'key-1' }, '1.2.3.4', 'Mozilla/5.0', 'site-a.com');
    const explicit = await visitorHash({ VISITOR_SALT: 'key-1', QUERY_API_KEY: 'key-1' }, '1.2.3.4', 'Mozilla/5.0', 'site-a.com');
    expect(fallback).toBe(explicit);
  });
});

describe('handleTrackerJs', () => {
  it('serves the built tracker bundle with the worker origin as the default endpoint', async () => {
    const res = handleTrackerJs(new Request('https://api.example.com/tracker.js'));

    expect(res.headers.get('Content-Type')).toBe('application/javascript');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400');

    const body = await res.text();
    expect(body).toContain('https://api.example.com');
    // The tracker's default-endpoint placeholder must be fully substituted —
    // a leftover placeholder means auto-init falls back to "no endpoint" and
    // a bare <script src=".../tracker.js"> with no data-endpoint silently
    // never sends anything.
    expect(body).not.toContain('__ENDPOINT__');
  });

  it('substitutes the requesting worker\'s own origin, not a hardcoded one', async () => {
    const res = handleTrackerJs(new Request('https://other-worker.example.net/tracker.js'));
    const body = await res.text();
    expect(body).toContain('https://other-worker.example.net');
    expect(body).not.toContain('https://api.example.com');
  });
});

describe('handleTrack — props serialization (blob5)', () => {
  function makeEnv(): Env {
    return {
      ANALYTICS: { writeDataPoint: vi.fn() },
      QUERY_API_KEY: 'test-key',
      ALLOWED_ORIGINS: '',
    } as unknown as Env;
  }

  function makeCtx(): ExecutionContext {
    return { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;
  }

  it('escapes a literal "|" inside a prop value so it cannot desync the pipe-joined blob5 format', async () => {
    const env = makeEnv();
    const req = new Request('https://worker.test/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', 'X-API-Key': 'test-key' },
      body: JSON.stringify({
        event: 'share',
        path: '/post',
        site: 'example.com',
        props: { url: 'a|b', x: 'c' },
      }),
    });

    const res = await handleTrack(req, env, makeCtx());
    expect(res.status).toBe(204);

    const call = (env.ANALYTICS.writeDataPoint as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const blob5 = call.blobs[4];
    expect(blob5).toBe('a%7Cb|c');
  });
});

describe('internal referrers on www sites', () => {
  for (const referrer of ['tyonantajajuristit.fi', 'www.tyonantajajuristit.fi', 'WWW.TYONANTAJAJURISTIT.FI', 'www.tyonantajajuristit.fi.']) {
    it(`does not store ${referrer} as an external traffic source`, async () => {
      const writeDataPoint = vi.fn();
      const env = { ANALYTICS: { writeDataPoint }, QUERY_API_KEY: 'test-key', ALLOWED_ORIGINS: 'https://www.tyonantajajuristit.fi' } as unknown as Env;
      const res = await handleTrack(new Request('https://worker.test/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', 'X-API-Key': 'test-key', Origin: 'https://www.tyonantajajuristit.fi' },
        body: JSON.stringify({ event: 'pageview', path: '/tyooikeus/', referrer }),
      }), env, { waitUntil: vi.fn() } as unknown as ExecutionContext);
      expect(res.status).toBe(204);
      expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe('direct');
      expect(writeDataPoint.mock.calls[0][0].blobs[9]).toBe('tyonantajajuristit.fi');
    });
  }
  for (const referrer of ['google.com', 'tyonantajajuristit.fi.example.com', 'othertyonantajajuristit.fi', 'news.tyonantajajuristit.fi']) {
    it(`preserves the external source ${referrer}`, async () => {
      const writeDataPoint = vi.fn();
      const env = { ANALYTICS: { writeDataPoint }, QUERY_API_KEY: 'test-key', ALLOWED_ORIGINS: 'https://www.tyonantajajuristit.fi' } as unknown as Env;
      await handleTrack(new Request('https://worker.test/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', 'X-API-Key': 'test-key', Origin: 'https://www.tyonantajajuristit.fi' },
        body: JSON.stringify({ event: 'pageview', path: '/', referrer }),
      }), env, { waitUntil: vi.fn() } as unknown as ExecutionContext);
      expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe(referrer);
    });
  }
});

describe('handleTrack — payload shape validation', () => {
  // A body that is not a JSON object, or carries a non-string value where a
  // string is expected, must get the usual 400 { error, hint } and write
  // nothing, instead of throwing inside the handler (a 500 to the client).
  const cases: Array<[string, string]> = [
    ['null', 'null'],
    ['a number', '42'],
    ['a string', '"pageview"'],
    ['a non-string referrer', '{"event":"pageview","path":"/","referrer":{"host":"x"}}'],
    ['a non-string utm_source', '{"event":"pageview","path":"/","utm_source":1}'],
    ['non-object props', '{"event":"signup","path":"/","props":"plan=pro"}'],
    ['an object-valued prop that String() cannot convert', '{"event":"signup","path":"/","props":{"plan":{"toString":1}}}'],
  ];
  for (const [label, body] of cases) {
    it(`answers 400 with a hint for ${label}`, async () => {
      const writeDataPoint = vi.fn();
      const env = { ANALYTICS: { writeDataPoint }, QUERY_API_KEY: 'test-key', ALLOWED_ORIGINS: 'https://example.com' } as unknown as Env;
      const res = await handleTrack(new Request('https://worker.test/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', Origin: 'https://example.com' },
        body,
      }), env, { waitUntil: vi.fn() } as unknown as ExecutionContext);
      expect(res.status).toBe(400);
      const json = await res.json() as { error: string; hint: string };
      expect(json.error).toBe('Bad Request');
      expect(json.hint).toBeTruthy();
      expect(writeDataPoint).not.toHaveBeenCalled();
    });
  }
});

describe('handleTrack — props values', () => {
  it('stores string, number and boolean prop values as text and skips null ones', async () => {
    const writeDataPoint = vi.fn();
    const env = { ANALYTICS: { writeDataPoint }, QUERY_API_KEY: 'test-key', ALLOWED_ORIGINS: 'https://example.com' } as unknown as Env;
    const res = await handleTrack(new Request('https://worker.test/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', Origin: 'https://example.com' },
      body: JSON.stringify({ event: 'signup', path: '/', props: { plan: 'pro', seats: 5, trial: true, coupon: null } }),
    }), env, { waitUntil: vi.fn() } as unknown as ExecutionContext);
    expect(res.status).toBe(204);
    expect(writeDataPoint.mock.calls[0][0].blobs[4]).toBe('pro|5|true');
  });
});

describe('handleTrack — server-side bot hits', () => {
  const BOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

  function serverSideBotHit(body: Record<string, unknown>) {
    const writeDataPoint = vi.fn();
    const env = { ANALYTICS: { writeDataPoint }, QUERY_API_KEY: 'test-key', ALLOWED_ORIGINS: '' } as unknown as Env;
    const req = new Request('https://worker.test/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': BOT_UA, 'X-API-Key': 'test-key' },
      body: JSON.stringify(body),
    });
    return { writeDataPoint, run: () => handleTrack(req, env, { waitUntil: vi.fn() } as unknown as ExecutionContext) };
  }

  it('records the hit under the payload "site" (bare hostname), like a human server-side event', async () => {
    const { writeDataPoint, run } = serverSideBotHit({ event: 'pageview', path: '/docs', site: 'www.example.com' });
    expect((await run()).status).toBe(204);
    const blobs = writeDataPoint.mock.calls[0][0].blobs;
    expect(blobs[3]).toBe('bot_hit');
    expect(blobs[9]).toBe('example.com');
  });

  it('refuses a hit without a usable site instead of writing it under an empty blob10', async () => {
    const { writeDataPoint, run } = serverSideBotHit({ event: 'pageview', path: '/docs' });
    expect((await run()).status).toBe(400);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });
});
