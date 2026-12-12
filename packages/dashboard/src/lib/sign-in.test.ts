import { describe, it, expect } from 'vitest';
import { signInView, keyLoginErrorMessage, canUseKeySignIn, meAuthFailureMessage, SESSION_COOKIE_BLOCKED_MESSAGE } from './sign-in';

describe('signInView', () => {
  it('shows the SSO button when the worker has OIDC', () => {
    expect(signInView({ oidc: true, apiKey: false }, true)).toBe('sso');
  });

  it('shows the API-key form when only key login is available', () => {
    expect(signInView({ oidc: false, apiKey: true }, true)).toBe('api_key');
  });

  it('never shows the key form for a worker other than the built-in one', () => {
    expect(signInView({ oidc: false, apiKey: true }, false)).toBe('api_key_unavailable');
  });

  it('shows neither when the worker offers no sign-in method', () => {
    expect(signInView({ oidc: false, apiKey: false }, true)).toBe('none');
  });
});

describe('canUseKeySignIn', () => {
  const BUILT_IN = 'https://api.flarelytics.dev';

  it('allows the worker the dashboard was built for', () => {
    expect(canUseKeySignIn('https://api.flarelytics.dev', BUILT_IN + '/')).toBe(true);
  });

  it('refuses a ?worker= override pointing anywhere else', () => {
    expect(canUseKeySignIn('https://evil.example', BUILT_IN)).toBe(false);
    expect(canUseKeySignIn('http://api.flarelytics.dev', BUILT_IN)).toBe(false);
    expect(canUseKeySignIn('', '')).toBe(false);
  });
});

describe('meAuthFailureMessage', () => {
  it('explains a blocked session cookie when /api/auth/me is 401 right after a successful key sign-in', () => {
    expect(meAuthFailureMessage(true, 401)).toBe(SESSION_COOKIE_BLOCKED_MESSAGE);
  });

  it('shows the plain sign-in screen for a 401 on a normal page load', () => {
    expect(meAuthFailureMessage(false, 401)).toBeNull();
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
