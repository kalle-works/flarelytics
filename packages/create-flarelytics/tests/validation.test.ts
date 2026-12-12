import { describe, it, expect } from 'vitest';
import { parseDatasetName, parseOrigins } from '../src/validation.js';

describe('parseOrigins', () => {
  // The worker compares ALLOWED_ORIGINS entries with the browser's Origin
  // header byte for byte, so anything but scheme://host[:port] never matches.
  it('accepts a comma-separated list, trimming spaces and dropping duplicates', () => {
    expect(parseOrigins(' https://mysite.com, http://localhost:3000 ,https://mysite.com')).toEqual({
      ok: true,
      value: ['https://mysite.com', 'http://localhost:3000'],
    });
  });

  it('stores origins the way browsers send them: lowercase host, default port dropped', () => {
    expect(parseOrigins('https://MySite.com:443,http://localhost:80,http://localhost:3000')).toEqual({
      ok: true,
      value: ['https://mysite.com', 'http://localhost', 'http://localhost:3000'],
    });
  });

  it.each([
    ['a port out of range', 'https://mysite.com:99999'],
    ['a path', 'https://mysite.com/blog'],
    ['a trailing slash', 'https://mysite.com/'],
    ['no scheme', 'mysite.com'],
    ['a non-http scheme', 'ftp://mysite.com'],
    ['a quote that would break the TOML string', 'https://mysite.com"'],
  ])('rejects an origin with %s', (_label, origin) => {
    expect(parseOrigins(`https://ok.com,${origin}`).ok).toBe(false);
  });

  it('rejects an empty list', () => {
    expect(parseOrigins(' , ').ok).toBe(false);
  });
});

describe('parseDatasetName', () => {
  it('accepts underscores, which Analytics Engine dataset names allow', () => {
    expect(parseDatasetName('my_site-2')).toEqual({ ok: true, value: 'my_site-2' });
  });

  it('rejects uppercase letters', () => {
    expect(parseDatasetName('MySite').ok).toBe(false);
  });
});
