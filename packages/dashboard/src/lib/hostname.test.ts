import { describe, it, expect } from 'vitest';
import { normalizeHostname } from './hostname';

describe('normalizeHostname', () => {
  it('accepts a bare hostname as typed', () => {
    expect(normalizeHostname(' Example.com ')).toBe('example.com');
  });

  it('strips scheme, www, port, path, query and fragment', () => {
    expect(normalizeHostname('https://www.Example.com:8080/a/b?x=1#top')).toBe('example.com');
  });

  it('returns an empty string for blank input so the form can refuse it', () => {
    expect(normalizeHostname('   ')).toBe('');
  });
});
