// Reads/writes the dashboard's shareable state (active site + period) to
// and from the page URL, so a refresh or a shared link restores the same
// view instead of always resetting to the first site's 7-day window.
export const VALID_PERIODS = ['7d', '30d', '90d'] as const;
export type Period = (typeof VALID_PERIODS)[number];

// Each page accepts its own set of periods (the loop view offers 7d/14d/30d,
// the main dashboard 7d/30d/90d); see nearestPeriod for how others are mapped.
const dayCount = (period: string): number => parseInt(period, 10);

// Maps a period such as "90d" onto the closest one a page offers, so moving
// between pages with different period sets keeps the view as close as
// possible instead of silently falling back to a default. Ties go to the
// shorter period. Returns null for values that are not a number of days.
export function nearestPeriod(value: string | null, allowed: readonly string[]): string | null {
  if (!value || !/^\d+d$/.test(value) || !allowed.length) return null;
  const target = dayCount(value);
  return [...allowed].sort((a, b) => Math.abs(dayCount(a) - target) - Math.abs(dayCount(b) - target) || dayCount(a) - dayCount(b))[0];
}

export interface UrlState {
  site: string | null;
  period: Period | null;
}

export function parseUrlState(search: string, allowedPeriods: readonly string[] = VALID_PERIODS): UrlState {
  const usp = new URLSearchParams(search);
  const site = usp.get('site');
  const periodRaw = usp.get('period');
  return {
    site: site && site.trim() ? site : null,
    period: nearestPeriod(periodRaw, allowedPeriods) as Period | null,
  };
}

// Merges `site`/`period` into an existing search string, leaving every
// other param (e.g. `worker`) untouched.
export function withUrlState(search: string, state: { site?: string | null; period?: string | null }): string {
  const usp = new URLSearchParams(search);
  if (state.site) usp.set('site', state.site);
  if (state.period) usp.set('period', state.period);
  const qs = usp.toString();
  return qs ? '?' + qs : '';
}
