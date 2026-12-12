/**
 * Where the dashboard is served from, relative to this worker.
 *
 * Split origin (default, the hosted deployment): the dashboard lives on its
 * own origin, named by DASHBOARD_URL, and the session cookie crosses to the
 * worker through COOKIE_DOMAIN (or SameSite=None without one).
 *
 * Same origin (`DASHBOARD_ORIGIN_MODE = "same-origin"`, what create-flarelytics
 * deploys): the worker serves the dashboard as its own static assets, so the
 * dashboard origin is whatever origin the request was made to: the
 * workers.dev URL, or a custom domain added later, without reconfiguration.
 * The only trusted origin is then the worker's own; a cross-origin Origin
 * header is never accepted.
 */

export const SAME_ORIGIN_DASHBOARD_MODE = 'same-origin';

export interface DashboardModeEnv {
  DASHBOARD_ORIGIN_MODE?: string;
}

/** True only for the exact value "same-origin"; anything else keeps the split-origin rules. */
export function servesDashboardSameOrigin(env: DashboardModeEnv): boolean {
  return env.DASHBOARD_ORIGIN_MODE === SAME_ORIGIN_DASHBOARD_MODE;
}
