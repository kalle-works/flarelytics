import { describe, it, expect } from 'vitest';
import { publicApiBase, resolveWorkerOrigin, buildTimeWorker, builtInWorkerOrigin, DEV_WORKER } from './worker-origin';
import { canUseKeySignIn } from './sign-in';

const BUILT = 'https://api.flarelytics.dev';

describe('resolveWorkerOrigin in a production build', () => {
  it('ignores a ?worker= override that is not a loopback origin', () => {
    expect(resolveWorkerOrigin('https://evil.example', BUILT, false)).toBe(BUILT);
    expect(resolveWorkerOrigin('https://localhost.evil.example', BUILT, false)).toBe(BUILT);
    expect(resolveWorkerOrigin('http://127.0.0.2:8787', BUILT, false)).toBe(BUILT);
  });

  it('accepts a loopback worker on any port, as an origin', () => {
    expect(resolveWorkerOrigin('http://localhost:8787/', BUILT, false)).toBe('http://localhost:8787');
    expect(resolveWorkerOrigin('http://127.0.0.1:9000/query', BUILT, false)).toBe('http://127.0.0.1:9000');
    expect(resolveWorkerOrigin('http://[::1]:8787', BUILT, false)).toBe('http://[::1]:8787');
  });
});

describe('resolveWorkerOrigin in a dev build', () => {
  it('accepts any http(s) origin', () => {
    expect(resolveWorkerOrigin('https://api.example.com/x', BUILT, true)).toBe('https://api.example.com');
  });
});

describe('resolveWorkerOrigin, any build', () => {
  it('never accepts javascript: or data: values, and falls back to the build-time worker', () => {
    for (const allowAny of [true, false]) {
      expect(resolveWorkerOrigin('javascript:alert(1)//', BUILT, allowAny)).toBe(BUILT);
      expect(resolveWorkerOrigin('data:text/html,hi', BUILT, allowAny)).toBe(BUILT);
    }
    expect(resolveWorkerOrigin(null, BUILT + '/', false)).toBe(BUILT);
    expect(resolveWorkerOrigin('not a url', '', true)).toBe('');
  });
});

// A production build without PUBLIC_API_BASE is covered by build.test.ts.
describe('buildTimeWorker (PUBLIC_API_BASE)', () => {
  it('points a dev build at the local wrangler dev worker by default, never at production', () => {
    expect(buildTimeWorker(undefined, false)).toBe(DEV_WORKER);
  });

  it('accepts a worker URL as its origin, or "same-origin", and refuses anything else', () => {
    expect(buildTimeWorker('https://api.example.com/', true)).toBe('https://api.example.com');
    expect(buildTimeWorker('same-origin', true)).toBe('same-origin');
    for (const value of ['api.example.com', 'javascript:alert(1)', 'same_origin']) {
      expect(() => buildTimeWorker(value, true), value).toThrow(/PUBLIC_API_BASE/);
    }
  });
});

describe('a same-origin build (served by the worker itself)', () => {
  const PAGE = 'https://stats.example.workers.dev';

  it('talks to the origin the page was loaded from, and offers the key form for it', () => {
    const builtIn = builtInWorkerOrigin('same-origin', PAGE);
    const worker = resolveWorkerOrigin(null, builtIn, false);
    expect(worker).toBe(PAGE);
    expect(canUseKeySignIn(worker, builtIn)).toBe(true);
  });

  it('leaves a build for a named worker on that worker', () => {
    expect(builtInWorkerOrigin('https://api.flarelytics.dev', PAGE)).toBe('https://api.flarelytics.dev');
  });
});

describe('publicApiBase (PUBLIC_API_BASE from the environment or .env files)', () => {
  it('reads a value that only a .env file provides', () => {
    expect(publicApiBase({}, { PUBLIC_API_BASE: 'https://api.example.com' })).toBe('https://api.example.com');
  });
  it('prefers the real environment over a .env file, and ignores a blank one', () => {
    expect(publicApiBase({ PUBLIC_API_BASE: 'same-origin' }, { PUBLIC_API_BASE: 'https://api.example.com' })).toBe('same-origin');
    expect(publicApiBase({ PUBLIC_API_BASE: ' ' }, { PUBLIC_API_BASE: 'https://api.example.com' })).toBe('https://api.example.com');
  });
});
