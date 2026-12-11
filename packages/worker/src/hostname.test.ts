import { describe, it, expect } from 'vitest';
import { bareHostname } from './hostname';

describe('bareHostname', () => {
  it('folds case and the www. prefix, so a server-side "site" or ?site= in any case hits the same blob10', () => {
    expect(bareHostname('WWW.Example.COM')).toBe('example.com');
    expect(bareHostname('Example.com')).toBe('example.com');
  });
});
