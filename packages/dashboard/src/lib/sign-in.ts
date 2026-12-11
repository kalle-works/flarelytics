// Sign-in screen logic. The worker offers one sign-in method per deployment
// (GET /api/auth/methods): SSO when OIDC is configured, otherwise the
// QUERY_API_KEY form for self-hosted installs. The key is only ever sent in
// the POST /api/auth/key-login body; the browser keeps the resulting
// HttpOnly session cookie and nothing else.

export type SignInView = 'sso' | 'api_key' | 'api_key_unavailable' | 'none';

export interface LoginMethods {
  oidc?: unknown;
  apiKey?: unknown;
}

// `null` means the methods could not be loaded (e.g. a worker that predates
// /api/auth/methods); SSO was the only sign-in before, so it stays the default.
// `keySignInAllowed` is canUseKeySignIn(): without it the key form is never
// offered, whatever the worker reports.
export function signInView(methods: LoginMethods | null, keySignInAllowed: boolean): SignInView {
  if (!methods) return 'sso';
  if (methods.oidc === true) return 'sso';
  if (methods.apiKey === true) return keySignInAllowed ? 'api_key' : 'api_key_unavailable';
  return 'none';
}

// The key form only talks to the worker this dashboard was built for
// (PUBLIC_API_BASE). A `?worker=` override can name any origin, and a link
// carrying one would otherwise make the real dashboard collect the key for
// that origin.
export function canUseKeySignIn(workerOrigin: string, builtInWorkerOrigin: string): boolean {
  const origin = (v: string) => {
    try { return new URL(v).origin; } catch { return null; }
  };
  const a = origin(workerOrigin);
  return a !== null && a !== 'null' && a === origin(builtInWorkerOrigin);
}

// User-facing message for a failed POST /api/auth/key-login.
export function keyLoginErrorMessage(status: number, body: { hint?: unknown } | null): string {
  if (status === 401) return 'That API key is not valid.';
  if (status === 403) return 'The worker refused this sign-in: this page is not served from its DASHBOARD_URL.';
  if (status === 404) return 'This deployment signs in with SSO. Reload the page.';
  if (status === 503 && body && typeof body.hint === 'string' && body.hint) return body.hint;
  if (status === 503) return 'API-key sign-in is not configured on the worker.';
  return 'Sign-in failed (status ' + status + '). Try again.';
}
