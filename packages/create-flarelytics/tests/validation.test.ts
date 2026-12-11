import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ACCOUNT_ID_PATTERN,
  API_TOKEN_PATTERN,
  DATASET_NAME_PATTERN,
  ORIGIN_PATTERN,
  parseDatasetName,
  parseOrigins,
} from '../src/validation.js';

describe('parseOrigins', () => {
  // The worker compares ALLOWED_ORIGINS entries with the browser's Origin
  // header byte for byte, so anything but scheme://host[:port] never matches.
  it('accepts a comma-separated list, trimming spaces and dropping duplicates', () => {
    expect(parseOrigins(' https://mysite.com, http://localhost:3000 ,https://mysite.com')).toEqual({
      ok: true,
      value: ['https://mysite.com', 'http://localhost:3000'],
    });
  });

  it.each([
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

describe('rules shared with packages/worker/setup.sh', () => {
  // Both setup paths must accept and reject the same input.
  const setupSh = readFileSync(fileURLToPath(new URL('../../worker/setup.sh', import.meta.url)), 'utf-8');

  it.each([
    ['origin', ORIGIN_PATTERN],
    ['account id', ACCOUNT_ID_PATTERN],
    ['dataset name', DATASET_NAME_PATTERN],
    ['API token', API_TOKEN_PATTERN],
  ])('uses the same %s pattern', (_label, pattern) => {
    // setup.sh writes the bash regex in single quotes; JS escapes '/' in the source.
    expect(setupSh).toContain(`'${pattern.source.replaceAll('\\/', '/')}'`);
  });
});
