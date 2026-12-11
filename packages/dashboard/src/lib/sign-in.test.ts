import { describe, it, expect } from 'vitest';
import { signInView, keyLoginErrorMessage } from './sign-in';

describe('signInView', () => {
  it('shows the SSO button when the worker has OIDC', () => {
    expect(signInView({ oidc: true, apiKey: false })).toBe('sso');
  });

  it('shows the API-key form when only key login is available', () => {
    expect(signInView({ oidc: false, apiKey: true })).toBe('api_key');
  });

  it('shows neither when the worker offers no sign-in method', () => {
    expect(signInView({ oidc: false, apiKey: false })).toBe('none');
  });
});

describe('keyLoginErrorMessage', () => {
  it('says the key is wrong on 401', () => {
    expect(keyLoginErrorMessage(401, { hint: undefined })).toBe('That API key is not valid.');
  });

  it('passes the worker setup hint through on 503', () => {
    const hint = 'Run `wrangler secret put SESSION_SECRET`';
    expect(keyLoginErrorMessage(503, { hint })).toBe(hint);
  });
});
