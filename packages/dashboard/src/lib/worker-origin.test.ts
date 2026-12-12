import { describe, it, expect } from 'vitest';
import { resolveWorkerOrigin } from './worker-origin';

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
