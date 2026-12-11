import { describe, it, expect } from 'vitest';
import { isValidFilterValue, isValidEventName } from './filters';

describe('isValidFilterValue', () => {
  it('accepts values the worker applies', () => {
    expect(isValidFilterValue('country', 'FI')).toBe(true);
    expect(isValidFilterValue('device', 'mobile')).toBe(true);
    expect(isValidFilterValue('page', '/a/my-article')).toBe(true);
  });

  it('rejects values the worker would silently ignore', () => {
    expect(isValidFilterValue('country', 'fi')).toBe(false);
    expect(isValidFilterValue('country', 'Finland')).toBe(false);
    expect(isValidFilterValue('device', 'watch')).toBe(false);
    expect(isValidFilterValue('page', 'no-leading-slash')).toBe(false);
    expect(isValidFilterValue('referrer', 'a b.com')).toBe(false);
  });

  it('rejects a key the worker does not filter on', () => {
    expect(isValidFilterValue('event', 'share')).toBe(false);
  });
});

describe('isValidEventName', () => {
  it('only allows letters, digits, underscore and hyphen', () => {
    expect(isValidEventName('newsletter-signup_2')).toBe(true);
    expect(isValidEventName('sign up')).toBe(false);
    expect(isValidEventName("x'; DROP")).toBe(false);
    expect(isValidEventName('')).toBe(false);
  });
});
