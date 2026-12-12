/**
 * Which analytics worker a dashboard page talks to.
 *
 * Every page is built for one worker (PUBLIC_API_BASE): an http(s) origin, or
 * `same-origin` for a dashboard the worker serves itself (create-flarelytics
 * ships that build), which then talks to whatever origin it was loaded from.
 * A production build without PUBLIC_API_BASE fails instead of defaulting to
 * the hosted worker, so a self-hoster's dashboard can never quietly send its
 * sign-in and queries to someone else's. A `?worker=` override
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

/** PUBLIC_API_BASE for a dashboard served by the worker itself: the page's own origin is the worker. */
export const SAME_ORIGIN_WORKER = 'same-origin';
/** The worker a dev build talks to without PUBLIC_API_BASE: `wrangler dev` (npm run dev). */
export const DEV_WORKER = 'http://localhost:8787';

/**
 * PUBLIC_API_BASE from the process environment, else from the package's .env
 * files (as loaded by vite's loadEnv). The real environment wins, so a CI
 * variable overrides a checked-out .env.
 */
export function publicApiBase(
  processEnv: Record<string, string | undefined>,
  fileEnv: Record<string, string | undefined>,
): string | undefined {
  return processEnv.PUBLIC_API_BASE?.trim() ? processEnv.PUBLIC_API_BASE : fileEnv.PUBLIC_API_BASE;
}

/**
 * The build-time worker from PUBLIC_API_BASE: an http(s) origin or
 * SAME_ORIGIN_WORKER. Throws for a value that is neither, and for a missing
 * one when `required` (`astro build`). Otherwise defaults to DEV_WORKER.
 */
export function buildTimeWorker(value: string | undefined, required: boolean): string {
  const raw = (value || '').trim();
  if (!raw) {
    if (!required) return DEV_WORKER;
    throw new Error(
      'PUBLIC_API_BASE is not set. Set it to the URL of the worker this dashboard talks to ' +
        '(e.g. PUBLIC_API_BASE=https://api.example.com npm run build), or to "same-origin" ' +
        'when the worker serves the dashboard itself.',
    );
  }
  if (raw === SAME_ORIGIN_WORKER) return raw;
  const url = httpOrigin(raw);
  if (!url) {
    throw new Error(`PUBLIC_API_BASE must be an http(s) URL or "same-origin", got "${raw}".`);
  }
  return url.origin;
}

/**
 * The worker a page was built for, resolved at runtime: the page's own
 * origin for a same-origin build, else the build-time origin.
 */
export function builtInWorkerOrigin(buildTime: string, pageOrigin: string): string {
  return buildTime === SAME_ORIGIN_WORKER ? pageOrigin : (buildTime || '').replace(/\/$/, '');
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
