import { describe, it, expect } from 'vitest';
import { generateSecrets } from '../src/crypto.js';

describe('generateSecrets', () => {
  it('returns a 128-bit API key and 256-bit salt and session secret, hex encoded', () => {
    const secrets = generateSecrets();
    expect(secrets.QUERY_API_KEY).toMatch(/^[0-9a-f]{32}$/);
    expect(secrets.VISITOR_SALT).toMatch(/^[0-9a-f]{64}$/);
    expect(secrets.SESSION_SECRET).toMatch(/^[0-9a-f]{64}$/);
  });

  // Reusing one value would let anyone holding the API key recompute visitor
  // hashes or forge session cookies.
  it('draws every secret independently, and anew on every call', () => {
    const values = [generateSecrets(), generateSecrets()].flatMap((s) => Object.values(s));
    expect(new Set(values).size).toBe(values.length);
  });
});
