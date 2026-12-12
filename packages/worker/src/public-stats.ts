/**
 * GET /public-stats — unauthenticated 30-day summary for sites explicitly
 * opted in via PUBLIC_STATS_SITES. Built from the same QUERY_TEMPLATES used
 * by the authenticated /query endpoint rather than a second, hand-written
 * copy of the SQL. Side effect of sharing the templates: topPages,
 * referrers, and countries now return up to 20 rows (the templates' LIMIT)
 * instead of the previously hand-tuned LIMIT 10 — same shape, more rows.
 */
import type { Env } from './env';
import { corsHeaders } from './cors';
import { QUERY_TEMPLATES, PERIOD_MAP, runCFQuery } from './queries/v0';
import { bareHostname, isSqlSafeHostname } from './hostname';

interface PublicStatsResult {
  period: string;
  site: string;
  generated: string;
  stats: {
    pageviews: number;
    visitors: number;
    topPages: Array<{ path: string; views: number }>;
    referrers: Array<{ referrer: string; visits: number }>;
    countries: Array<{ country: string; views: number }>;
    devices: Array<{ device: string; views: number }>;
    dailyViews: Array<{ date: string; views: number }>;
    botHitsTotal: number;
  };
}

export async function handlePublicStats(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get('Origin');
  const cors = corsHeaders(origin, [], true);

  const url = new URL(request.url);
  // blob10 holds the bare hostname, so `?site=www.example.com` means example.com.
  const rawSiteParam = url.searchParams.get('site');
  const siteParam = rawSiteParam ? bareHostname(rawSiteParam) : rawSiteParam;

  if (!siteParam) {
    return Response.json(
      { error: 'Missing required param: site', hint: 'Add ?site=yoursite.com to specify which site stats to return.' },
      { status: 400, headers: cors },
    );
  }

  // Validate hostname characters to prevent SQL injection
  if (!isSqlSafeHostname(siteParam)) {
    return Response.json(
      { error: 'Invalid site param', hint: 'The site param must be a plain hostname, e.g. yoursite.com — no protocol, port, or path.' },
      { status: 400, headers: cors },
    );
  }

  // Only allow sites explicitly listed in PUBLIC_STATS_SITES
  const allowedSites = (env.PUBLIC_STATS_SITES || '')
    .split(',')
    .map((s) => bareHostname(s.trim()))
    .filter(Boolean);

  if (allowedSites.length === 0 || !allowedSites.includes(siteParam)) {
    return Response.json(
      { error: 'Forbidden', hint: 'This site is not configured for public stats. Add it to PUBLIC_STATS_SITES.' },
      { status: 403, headers: cors },
    );
  }

  const dataset = env.DATASET_NAME;
  if (!dataset) {
    return Response.json(
      { error: 'DATASET_NAME not configured', hint: 'Set DATASET_NAME in wrangler.toml under [vars].' },
      { status: 500, headers: cors },
    );
  }

  const period = PERIOD_MAP['30d']; // fixed 30-day window
  const site = siteParam;

  // Each entry reuses the same SQL an authenticated /query?q=<name> call
  // would run, so a future fix to (say) the pageview definition applies
  // here automatically instead of needing to be made in two places.
  const sql = (name: string) => QUERY_TEMPLATES[name].sql(dataset, period, site, '', '');

  try {
    const [pageviewsData, visitorsData, topPagesData, referrersData, countriesData, devicesData, dailyViewsData, botHitsData] =
      await Promise.all([
        runCFQuery(sql('total-pageviews'), env),
        runCFQuery(sql('total-visitors'), env),
        runCFQuery(sql('top-pages'), env),
        runCFQuery(sql('referrers'), env),
        runCFQuery(sql('countries'), env),
        runCFQuery(sql('devices'), env),
        runCFQuery(sql('daily-views'), env),
        runCFQuery(sql('bot-hits-total'), env),
      ]);

    const result: PublicStatsResult = {
      period: '30d',
      site,
      generated: new Date().toISOString(),
      stats: {
        pageviews: Number(pageviewsData.data?.[0]?.pageviews ?? 0),
        visitors: Number(visitorsData.data?.[0]?.visitors ?? 0),
        topPages: (topPagesData.data ?? []).map((r: any) => ({ path: String(r.path), views: Number(r.views) })),
        referrers: (referrersData.data ?? []).map((r: any) => ({ referrer: String(r.referrer), visits: Number(r.visits) })),
        countries: (countriesData.data ?? []).map((r: any) => ({ country: String(r.country), views: Number(r.views) })),
        devices: (devicesData.data ?? []).map((r: any) => ({ device: String(r.device), views: Number(r.views) })),
        dailyViews: (dailyViewsData.data ?? []).map((r: any) => ({ date: String(r.date), views: Number(r.views) })),
        botHitsTotal: Number(botHitsData.data?.[0]?.total_bot_hits ?? 0),
      },
    };

    return Response.json(result, {
      headers: {
        ...cors,
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300',
      },
    });
  } catch (err) {
    console.log(`[public-stats] error: ${err}`);
    return Response.json(
      { error: 'Stats fetch failed', hint: 'Could not retrieve analytics data. Check that CF_API_TOKEN and CF_ACCOUNT_ID are configured correctly.' },
      { status: 502, headers: cors },
    );
  }
}
