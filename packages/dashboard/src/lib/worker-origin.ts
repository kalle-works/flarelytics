/**
 * Which analytics worker a dashboard page talks to.
 *
 * Every page is built for one worker (PUBLIC_API_BASE). A `?worker=` override
 * exists for development, but on a deployed dashboard it is a phishing
 * vector: a link to the real dashboard carrying `?worker=https://evil.example`
 * would send the SSO button, the key form and every query to that origin. So
 * production builds accept the override only for a loopback worker (someone
 * running `wrangler dev` against the hosted dashboard); dev builds accept any
 * http(s) origin. A `javascript:` or `data:` value is never accepted: it ends
 * up in fetch URLs and in `location.href` for the login redirect.
 */

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function httpOrigin(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * The worker origin to use: the `?worker=` override when it is allowed (any
 * http(s) origin when `allowAnyOverride`, i.e. a dev build; otherwise only a
 * loopback one), else the build-time worker.
 */
export function resolveWorkerOrigin(param: string | null, buildTimeWorker: string, allowAnyOverride: boolean): string {
  const candidate = (param || '').trim();
  const url = candidate ? httpOrigin(candidate) : null;
  if (url && (allowAnyOverride || LOOPBACK_HOSTNAMES.has(url.hostname))) return url.origin;
  return (buildTimeWorker || '').replace(/\/$/, '');
}
