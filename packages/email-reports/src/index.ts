/**
 * Flarelytics Email Reports — Cloudflare Worker with cron trigger
 *
 * Sends weekly analytics digest emails. Queries the analytics worker,
 * generates an HTML email, sends via Euromail or any HTTP email API.
 *
 * Endpoints:
 *   POST /recipients    — Add email recipient (API key auth)
 *   DELETE /recipients   — Remove recipient (API key auth)
 *   GET  /recipients    — List recipients (API key auth)
 *   POST /test          — Send test report now (API key auth)
 *   GET  /diagnostics   — Check analytics queries without sending mail (API key auth)
 *   GET  /health        — Health check
 *
 * Cron: runs weekly (configured in wrangler.toml)
 *
 * Idempotency: before sending, `scheduled()` checks a KV marker
 * (`sent:weekly:<iso-week>`) written once the send loop finishes. Cloudflare
 * retries a cron invocation that throws, and without this marker a retry
 * after a partial send would re-send that week's email to everyone,
 * including recipients who already got it. The marker is never deleted —
 * it is one small key per calendar week and KV list() below filters
 * non-email keys back out, so it costs nothing to keep indefinitely.
 */

export interface Env {
  ANALYTICS_WORKER_URL: string;
  ANALYTICS_API_KEY: string;
  EMAIL_API_URL: string;
  EMAIL_API_KEY: string;
  EMAIL_FROM: string;
  ADMIN_API_KEY: string;
  REPORT_RECIPIENTS: KVNamespace;
  SITE_NAME: string;
  SITE_URL: string;
}

interface AnalyticsRow {
  [key: string]: string | number;
}

// The analytics worker is multi-tenant and scopes every query to one site.
// It wants a plain hostname, so derive it from the site URL the report is
// already configured with rather than adding a second setting that could
// drift from it.
export function siteHost(env: Env): string {
  const raw = (env.SITE_URL || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.hostname.replace(/^(www\.)+/, '');
  } catch {
    return '';
  }
}

// A query either returns rows or fails. Those are different facts and the
// report must not confuse them: an empty week and a broken query both render
// as "0 views", and a report that quietly says zero when it could not read
// anything is worse than no report — it actively signals "nothing to see".
type QueryFailure = {
  query: string;
  period: string;
  reason: 'configuration' | 'http' | 'invalid-response' | 'request';
  status?: number;
};

type QueryOutcome = { rows: AnalyticsRow[]; failed: false } |
  { rows: []; failed: true; failure: QueryFailure };

// Keep the report's query list and expected response fields together. The
// Analytics Engine encodes some numeric columns as strings; both are valid.
const REPORT_QUERIES = [
  { query: 'top-pages', period: '7d', strings: ['path'], numbers: ['views'] },
  { query: 'referrers', period: '7d', strings: ['referrer'], numbers: ['visits'] },
  { query: 'countries', period: '7d', strings: ['country'], numbers: ['views'] },
  { query: 'custom-events', period: '7d', strings: ['event', 'properties'], numbers: ['count'] },
  { query: 'daily-views', period: '30d', strings: ['date'], numbers: ['views'] },
  { query: 'daily-unique-visitors', period: '30d', strings: ['date'], numbers: ['unique_visitors'] },
  { query: 'bot-hits', period: '7d', strings: ['user_agent'], numbers: ['hits'] },
  { query: 'bot-hits-total', period: '7d', strings: [], numbers: ['total_bot_hits'] },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validRows(value: unknown, query: string): value is AnalyticsRow[] {
  const spec = REPORT_QUERIES.find((q) => q.query === query);
  return Array.isArray(value) && value.every((row) => {
    if (!isRecord(row)) return false;
    if (!spec) return false;
    return spec.strings.every((field) => typeof row[field] === 'string' &&
      (field !== 'date' || /^\d{4}-\d{2}-\d{2}$/.test(row[field] as string))) &&
      spec.numbers.every((field) => {
        const n = row[field];
        return (typeof n === 'number' || (typeof n === 'string' && n.trim() !== '')) &&
          Number.isFinite(Number(n)) && Number(n) >= 0;
      });
  });
}

// Fetch analytics data from the Flarelytics worker. Never follow a redirect
// carrying the query API key, or mistake a successful HTML/error response for
// an empty week. Keep failure logs free of credentials and response bodies.
export async function queryAnalytics(
  env: Env,
  queryName: string,
  period = '7d',
): Promise<QueryOutcome> {
  const site = siteHost(env);
  const fail = (reason: QueryFailure['reason'], status?: number): QueryOutcome => {
    const failure: QueryFailure = { query: queryName, period, reason, ...(status === undefined ? {} : { status }) };
    console.error('[report] analytics query failed', { site, ...failure });
    return { rows: [], failed: true, failure };
  };
  let url: URL;
  try {
    if (!site || !env.ANALYTICS_API_KEY?.trim()) return fail('configuration');
    url = new URL(env.ANALYTICS_WORKER_URL);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
        url.username || url.password || url.search || url.hash) return fail('configuration');
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/query`;
    url.search = new URLSearchParams({ q: queryName, period, site }).toString();
  } catch {
    return fail('configuration');
  }
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      headers: { 'X-API-Key': env.ANALYTICS_API_KEY },
      redirect: 'error',
      // The analytics worker's own upstream SQL timeout is 10s.
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return fail('request');
  }
  if (!res.ok) return fail('http', res.status);
  try {
    const data: unknown = await res.json();
    const rows = Array.isArray(data) ? data : isRecord(data) && !('error' in data) && data.success !== false ? data.data : undefined;
    return validRows(rows, queryName) ? { rows, failed: false } : fail('invalid-response', res.status);
  } catch {
    return fail('invalid-response', res.status);
  }
}

function num(n: number | string | null | undefined): string {
  if (n == null || isNaN(Number(n))) return '0';
  return Math.round(Number(n)).toLocaleString('en-US');
}

// Week-over-week change as a percentage: (current − previous) / previous.
// A zero baseline has no meaningful percentage, so it reports 0 here.
function relativeChange(current: number, previous: number): number {
  return previous > 0 ? ((current - previous) / previous) * 100 : 0;
}

function pctChange(current: number, previous: number): string {
  if (previous === 0) return current > 0 ? '+∞' : '0%';
  const change = relativeChange(current, previous);
  const sign = change > 0 ? '+' : '';
  return `${sign}${change.toFixed(1)}%`;
}

function sum(rows: AnalyticsRow[], field: string): number {
  return rows.reduce((acc, r) => acc + (Number(r[field]) || 0), 0);
}

function addDays(d: Date, delta: number): Date {
  const copy = new Date(d);
  copy.setUTCDate(copy.getUTCDate() + delta);
  return copy;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// Analytics Engine's daily-* queries GROUP BY date and omit any day with no
// matching rows entirely — a quiet Tuesday just isn't in the array. That
// means the previous week can occupy anywhere from 0 to 7 of the 30
// elements, so summing by array position (`.slice(-21, -14)`) silently
// drifts onto the wrong calendar days the moment any day in the range had
// zero traffic. Summing by the row's own `date` field is immune to gaps.
export function sumInWeek(rows: AnalyticsRow[], field: string, weekStart: string, weekEnd: string): number {
  return rows
    .filter((r) => {
      const d = String(r.date);
      return d >= weekStart && d <= weekEnd;
    })
    .reduce((acc, r) => acc + (Number(r[field]) || 0), 0);
}

// The report compares two whole-calendar-day windows taken from the same
// 30-day daily series: the current week is today-6 .. today and the previous
// week is today-13 .. today-7. Summing the rolling `NOW() - 7 DAY` query for
// the current side would overlap the previous window on the boundary day and
// make the percentage drift with the cron hour.
export function currentWeekWindow(now: Date): { start: string; end: string } {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start: isoDate(addDays(today, -6)), end: isoDate(today) };
}

export function previousWeekWindow(now: Date): { start: string; end: string } {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start: isoDate(addDays(today, -13)), end: isoDate(addDays(today, -7)) };
}

// ISO-8601 week identifier (e.g. "2026-W36") — stable across a whole
// calendar week regardless of which day or hour the cron actually runs on,
// so a Cloudflare retry a few hours later lands on the same period key.
function isoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = (d.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  d.setUTCDate(d.getUTCDate() - dayNum + 3); // Thursday of this ISO week
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  const weekNum = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 24 * 3600 * 1000));
  return `${d.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

// Escape everything HTML-meaningful before interpolating visitor-controlled
// data (page path, referrer, user agent) into the email markup. A visitor to
// the tracked site can send an arbitrary path or User-Agent to the public
// /track endpoint, and that string ends up inside an HTML email opened in a
// normal mail client if it isn't escaped here.
function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// A "spike" or "drop" percentage is only meaningful once the baseline has
// enough traffic that normal day-to-day noise can't swing it past the
// threshold on its own — otherwise 1 view becoming 2 reads as a "+100%
// traffic spike" alert for a brand-new or very quiet site.
const MIN_SAMPLE_FOR_ANOMALY = 50;

// Generate the HTML (and plain-text) email report. `now` is the anchor for
// the previous-week comparison window; it defaults to the real clock and is
// only overridden by tests that need a fixed calendar date.
export async function generateReport(
  env: Env,
  now: Date = new Date(),
): Promise<{ subject: string; html: string; text: string; failedQueries: QueryFailure[] }> {
  const outcomes = await Promise.all(REPORT_QUERIES.map(({ query, period }) => queryAnalytics(env, query, period)));
  const failedQueries = outcomes.flatMap((outcome) => outcome.failed ? [outcome.failure] : []);
  const queriesFailed = failedQueries.length > 0;
  const eventsFailed = outcomes[3].failed;
  const viewsFailed = outcomes[4].failed;
  const visitorsFailed = outcomes[5].failed;
  const [
    topPages,
    referrers,
    countries,
    customEvents,
    dailyViews30d,
    dailyVisitors30d,
    botHits,
    botHitsTotal,
  ] = outcomes.map((o) => o.rows);

  const totalEvents = sum(customEvents, 'count');

  // Both comparison windows come from the 30-day daily series so they are
  // whole calendar days and cannot overlap (see currentWeekWindow).
  const { start: curWeekStart, end: curWeekEnd } = currentWeekWindow(now);
  const { start: prevWeekStart, end: prevWeekEnd } = previousWeekWindow(now);
  const totalViews = sumInWeek(dailyViews30d, 'views', curWeekStart, curWeekEnd);
  const totalVisitors = sumInWeek(dailyVisitors30d, 'unique_visitors', curWeekStart, curWeekEnd);
  const prevViews = sumInWeek(dailyViews30d, 'views', prevWeekStart, prevWeekEnd);
  const prevVisitors = sumInWeek(dailyVisitors30d, 'unique_visitors', prevWeekStart, prevWeekEnd);

  const viewsDelta = pctChange(totalViews, prevViews);
  const visitorsDelta = pctChange(totalVisitors, prevVisitors);
  const viewsChangeNum = relativeChange(totalViews, prevViews);
  const visitorsChangeNum = relativeChange(totalVisitors, prevVisitors);

  // Each delta is colored by its own metric. A tile whose query failed shows
  // "—" and no delta, so a fabricated "0%" never sits next to it.
  const deltaLine = (failed: boolean, change: number, text: string) =>
    failed
      ? ''
      : `<div style="font-size:12px;color:${change >= 0 ? '#16a34a' : '#dc2626'};">${text}</div>`;

  const siteName = env.SITE_NAME || 'Your Site';
  const siteUrl = env.SITE_URL || '';

  const top5Pages = topPages.slice(0, 5);
  const top3Referrers = referrers.slice(0, 3);
  const top3Countries = countries.slice(0, 3);
  const totalBotHits = Number(botHitsTotal[0]?.total_bot_hits || 0);
  const top5Bots = botHits.slice(0, 5);

  // Detect anomalies (>30% change), but only once the baseline is large
  // enough that the swing means something (see MIN_SAMPLE_FOR_ANOMALY).
  const anomalies: string[] = [];
  if (prevViews >= MIN_SAMPLE_FOR_ANOMALY) {
    if (viewsChangeNum > 30) anomalies.push(`Traffic spike: pageviews up ${viewsDelta} vs last week`);
    if (viewsChangeNum < -30) anomalies.push(`Traffic drop: pageviews down ${viewsDelta} vs last week`);
  }

  // Never put a fabricated zero in the subject line: it is the part that gets
  // read at a glance, and "0 views" reads as a fact about the site rather than
  // a fact about the pipeline.
  const subject = queriesFailed
    ? `${siteName} — Weekly Analytics unavailable (could not read the data)`
    : `${siteName} — Weekly Analytics: ${num(totalViews)} views, ${num(totalVisitors)} visitors`;

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:0;background:#fafaf9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
<div style="max-width:600px;margin:0 auto;padding:24px 16px;">

  <!-- Header -->
  <div style="text-align:center;padding:16px 0 24px;">
    <!-- Logo mark (DESIGN.md): 32px dark tile with three amber bars. Built from a table because many mail clients block inline SVG. -->
    <table role="presentation" width="32" height="32" cellpadding="0" cellspacing="0" border="0" align="center" style="width:32px;height:32px;margin:0 auto;">
      <tr>
        <td width="32" height="32" align="center" valign="middle" style="width:32px;height:32px;background:#1c1917;border-radius:6px;font-size:0;line-height:0;">
          <table role="presentation" width="21" cellpadding="0" cellspacing="0" border="0" align="center">
            <tr>
              <td valign="bottom" width="5" height="16" style="width:5px;height:16px;font-size:0;line-height:0;">
                <table role="presentation" width="5" height="12" cellpadding="0" cellspacing="0" border="0"><tr><td width="5" height="12" style="width:5px;height:12px;background:#fbbf24;font-size:0;line-height:0;">&nbsp;</td></tr></table>
              </td>
              <td width="3" style="width:3px;font-size:0;line-height:0;">&nbsp;</td>
              <td valign="bottom" width="5" height="16" style="width:5px;height:16px;font-size:0;line-height:0;">
                <table role="presentation" width="5" height="16" cellpadding="0" cellspacing="0" border="0"><tr><td width="5" height="16" style="width:5px;height:16px;background:#fbbf24;font-size:0;line-height:0;">&nbsp;</td></tr></table>
              </td>
              <td width="3" style="width:3px;font-size:0;line-height:0;">&nbsp;</td>
              <td valign="bottom" width="5" height="16" style="width:5px;height:16px;font-size:0;line-height:0;">
                <table role="presentation" width="5" height="8" cellpadding="0" cellspacing="0" border="0"><tr><td width="5" height="8" style="width:5px;height:8px;background:#fbbf24;font-size:0;line-height:0;">&nbsp;</td></tr></table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
    <h1 style="margin:8px 0 0;font-size:20px;color:#1c1917;">Weekly Report</h1>
    <p style="margin:4px 0 0;font-size:13px;color:#78716c;">${escapeHtml(siteName)} — Last 7 days</p>
  </div>
${queriesFailed ? `
  <!-- Data could not be read -->
  <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:12px 14px;margin-bottom:24px;">
    <div style="font-size:13px;font-weight:600;color:#991b1b;">These numbers could not be read.</div>
    <div style="font-size:13px;color:#991b1b;margin-top:4px;">
      At least one query to the analytics worker failed, so the figures below are missing rather than zero.
      Do not read this as a quiet week. Check the reports worker logs.
    </div>
  </div>` : ''}
  <!-- KPI Cards -->
  <div style="display:flex;gap:12px;margin-bottom:24px;">
    <div style="flex:1;background:white;border:1px solid #e7e5e4;border-radius:6px;padding:12px;">
      <div style="font-size:11px;color:#78716c;text-transform:uppercase;letter-spacing:0.05em;">Pageviews</div>
      <div style="font-size:24px;font-weight:700;color:#1c1917;">${viewsFailed ? '—' : num(totalViews)}</div>
      ${deltaLine(viewsFailed, viewsChangeNum, viewsDelta)}
    </div>
    <div style="flex:1;background:white;border:1px solid #e7e5e4;border-radius:6px;padding:12px;">
      <div style="font-size:11px;color:#78716c;text-transform:uppercase;letter-spacing:0.05em;">Visitors</div>
      <div style="font-size:24px;font-weight:700;color:#1c1917;">${visitorsFailed ? '—' : num(totalVisitors)}</div>
      ${deltaLine(visitorsFailed, visitorsChangeNum, visitorsDelta)}
    </div>
    <div style="flex:1;background:white;border:1px solid #e7e5e4;border-radius:6px;padding:12px;">
      <div style="font-size:11px;color:#78716c;text-transform:uppercase;letter-spacing:0.05em;">Events</div>
      <div style="font-size:24px;font-weight:700;color:#1c1917;">${eventsFailed ? '—' : num(totalEvents)}</div>
    </div>
  </div>

  ${anomalies.length > 0 ? `
  <!-- Anomaly Alert -->
  <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:12px;margin-bottom:24px;">
    <div style="font-size:12px;font-weight:600;color:#b45309;margin-bottom:4px;">Alert</div>
    ${anomalies.map((a) => `<div style="font-size:13px;color:#92400e;">${a}</div>`).join('')}
  </div>` : ''}

  <!-- Top Pages -->
  <div style="margin-bottom:24px;">
    <h2 style="font-size:14px;font-weight:600;color:#1c1917;margin-bottom:8px;">Top Pages</h2>
    <div style="background:white;border:1px solid #e7e5e4;border-radius:6px;overflow:hidden;">
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead>
          <tr style="border-bottom:2px solid #e7e5e4;">
            <th style="text-align:left;padding:8px 12px;font-size:11px;color:#78716c;text-transform:uppercase;">Path</th>
            <th style="text-align:right;padding:8px 12px;font-size:11px;color:#78716c;text-transform:uppercase;">Views</th>
          </tr>
        </thead>
        <tbody>
          ${top5Pages.map((p) => `
          <tr style="border-bottom:1px solid #e7e5e4;">
            <td style="padding:8px 12px;color:#57534e;">${escapeHtml(siteUrl)}${escapeHtml(p.path)}</td>
            <td style="padding:8px 12px;color:#57534e;text-align:right;font-variant-numeric:tabular-nums;">${num(p.views)}</td>
          </tr>`).join('')}
          ${top5Pages.length === 0 ? '<tr><td colspan="2" style="padding:16px;text-align:center;color:#78716c;">No data</td></tr>' : ''}
        </tbody>
      </table>
    </div>
  </div>

  <!-- Referrers -->
  ${top3Referrers.length > 0 ? `
  <div style="margin-bottom:24px;">
    <h2 style="font-size:14px;font-weight:600;color:#1c1917;margin-bottom:8px;">Top Referrers</h2>
    <div style="background:white;border:1px solid #e7e5e4;border-radius:6px;padding:12px;">
      ${top3Referrers.map((r) => `
      <div style="display:flex;justify-content:space-between;padding:4px 0;font-size:13px;">
        <span style="color:#57534e;">${escapeHtml(r.referrer)}</span>
        <span style="color:#78716c;font-variant-numeric:tabular-nums;">${num(r.visits)}</span>
      </div>`).join('')}
    </div>
  </div>` : ''}

  <!-- Countries -->
  ${top3Countries.length > 0 ? `
  <div style="margin-bottom:24px;">
    <h2 style="font-size:14px;font-weight:600;color:#1c1917;margin-bottom:8px;">Top Countries</h2>
    <div style="background:white;border:1px solid #e7e5e4;border-radius:6px;padding:12px;">
      ${top3Countries.map((c) => `
      <div style="display:flex;justify-content:space-between;padding:4px 0;font-size:13px;">
        <span style="color:#57534e;">${escapeHtml(c.country)}</span>
        <span style="color:#78716c;font-variant-numeric:tabular-nums;">${num(c.views)}</span>
      </div>`).join('')}
    </div>
  </div>` : ''}

  <!-- Bot Traffic -->
  ${totalBotHits > 0 ? `
  <div style="margin-bottom:24px;">
    <h2 style="font-size:14px;font-weight:600;color:#1c1917;margin-bottom:8px;">Bot Traffic</h2>
    <div style="background:white;border:1px solid #e7e5e4;border-radius:6px;padding:12px;">
      <div style="font-size:13px;color:#57534e;margin-bottom:8px;">
        <strong>${num(totalBotHits)}</strong> bot requests blocked
        ${totalViews > 0 ? ` (${((totalBotHits / (totalViews + totalBotHits)) * 100).toFixed(1)}% of all traffic)` : ''}
      </div>
      ${top5Bots.length > 0 ? `
      <div style="font-size:11px;color:#78716c;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:4px;">Top bots</div>
      ${top5Bots.map((b) => `
      <div style="display:flex;justify-content:space-between;padding:3px 0;font-size:12px;">
        <span style="color:#57534e;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:400px;">${escapeHtml(String(b.user_agent).slice(0, 60))}</span>
        <span style="color:#78716c;font-variant-numeric:tabular-nums;flex-shrink:0;margin-left:8px;">${num(b.hits)}</span>
      </div>`).join('')}` : ''}
    </div>
  </div>` : ''}

  <!-- Footer -->
  <div style="text-align:center;padding:16px 0;border-top:1px solid #e7e5e4;">
    <p style="font-size:12px;color:#78716c;">
      Sent by <a href="https://flarelytics.dev" style="color:#b45309;text-decoration:none;">Flarelytics</a>
      ${siteUrl ? ` — <a href="${escapeHtml(siteUrl)}" style="color:#b45309;text-decoration:none;">View site</a>` : ''}
    </p>
  </div>
</div>
</body>
</html>`;

  // Plain-text alternative. Several mail providers penalize HTML-only
  // messages for deliverability, and a text body carries the raw
  // (unescaped) values rather than the HTML-entity-escaped ones above.
  const textLines: string[] = [
    `${siteName} — Weekly Report (last 7 days)`,
    '',
  ];
  if (queriesFailed) {
    textLines.push(
      'Some numbers could not be read.',
      'At least one query to the analytics worker failed, so the affected figures are missing rather than zero.',
      'Do not read a missing figure as a quiet week. Check the reports worker logs.',
      '',
    );
  }
  textLines.push(
    `Pageviews: ${viewsFailed ? '—' : `${num(totalViews)} (${viewsDelta} vs last week)`}`,
    `Visitors:  ${visitorsFailed ? '—' : `${num(totalVisitors)} (${visitorsDelta} vs last week)`}`,
    `Events:    ${eventsFailed ? '—' : num(totalEvents)}`,
    '',
  );
  if (anomalies.length > 0) {
    textLines.push('Alert', ...anomalies.map((a) => `- ${a}`), '');
  }
  textLines.push('Top Pages');
  if (top5Pages.length === 0) {
    textLines.push('  No data');
  } else {
    for (const p of top5Pages) textLines.push(`  ${siteUrl}${p.path} — ${num(p.views)} views`);
  }
  textLines.push('');
  if (top3Referrers.length > 0) {
    textLines.push('Top Referrers');
    for (const r of top3Referrers) textLines.push(`  ${r.referrer} — ${num(r.visits)}`);
    textLines.push('');
  }
  if (top3Countries.length > 0) {
    textLines.push('Top Countries');
    for (const c of top3Countries) textLines.push(`  ${c.country} — ${num(c.views)}`);
    textLines.push('');
  }
  if (totalBotHits > 0) {
    textLines.push(`Bot Traffic: ${num(totalBotHits)} requests blocked`);
    for (const b of top5Bots) textLines.push(`  ${String(b.user_agent).slice(0, 60)} — ${num(b.hits)}`);
    textLines.push('');
  }
  textLines.push(`Sent by Flarelytics (https://flarelytics.dev)${siteUrl ? ` — ${siteUrl}` : ''}`);
  const text = textLines.join('\n');

  return { subject, html, text, failedQueries };
}

// Send email via HTTP API (Euromail, Resend, SendGrid, etc.). `index` is a
// 1-based position in the current send loop, logged instead of the address
// itself so failures are traceable without putting a recipient's email in
// the logs.
async function sendEmail(
  env: Env,
  to: string,
  subject: string,
  html: string,
  text: string,
  index?: number,
): Promise<boolean> {
  const label = index != null ? `recipient #${index}` : 'recipient';
  try {
    const apiUrl = env.EMAIL_API_URL.replace(/\/$/, '');
    const res = await fetch(`${apiUrl}/v1/emails`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.EMAIL_API_KEY}`,
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to,
        subject,
        html_body: html,
        text_body: text,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const errText = await res.text();
      console.error(`[reports] Email API error ${res.status} sending to ${label}: ${errText}`);
    }
    return res.ok;
  } catch (err) {
    console.error(`[reports] Failed to send to ${label}: ${err}`);
    return false;
  }
}

// A deliberately permissive but sane "local@domain.tld" shape — not a full
// RFC 5322 validator, just enough to reject the empty-local-part and
// missing-TLD garbage that `.includes('@')` let through.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function isValidEmail(email: unknown): email is string {
  return typeof email === 'string' && email.length <= 254 && EMAIL_PATTERN.test(email);
}

// Get all recipients from KV, paginating past KV's 1000-key-per-call cap.
// Filters to valid-looking email addresses only: the same KV namespace also
// holds the `sent:weekly:<...>` idempotency marker (see scheduled()), and
// treating that key as a recipient would silently try to email it.
async function getRecipients(env: Env): Promise<string[]> {
  const emails: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.REPORT_RECIPIENTS.list(cursor ? { cursor } : {});
    for (const k of page.keys) {
      if (isValidEmail(k.name)) emails.push(k.name);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return emails;
}

// Constant-time comparison of the admin API key, mirroring
// packages/worker/src/auth/crypto.ts's timingSafeEqual so a network
// observer can't recover the key one byte at a time from response timing.
const utf8 = new TextEncoder();

function timingSafeEqual(a: string, b: string): boolean {
  const aa = utf8.encode(a);
  const bb = utf8.encode(b);
  if (aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

function isAuthenticated(request: Request, env: Env): boolean {
  const key = request.headers.get('X-API-Key');
  if (!key || !env.ADMIN_API_KEY) return false;
  return timingSafeEqual(key, env.ADMIN_API_KEY);
}

// Parse a request body that must be a JSON object. Returns null for malformed
// JSON or any other shape, so the caller answers 400 instead of letting the
// parse error (or a property read on null) surface as a 500.
async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function invalidBodyResponse(): Response {
  return Response.json(
    {
      error: 'Request body must be a JSON object',
      hint: 'Send Content-Type: application/json with a body such as {"email": "person@example.com"}',
    },
    { status: 400 },
  );
}

function invalidEmailResponse(): Response {
  return Response.json(
    {
      error: 'Invalid email',
      hint: 'The email field must be a full address such as person@example.com',
    },
    { status: 400 },
  );
}

export default {
  async scheduled(event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
    const now = new Date(event.scheduledTime);
    console.log(`[reports] Cron triggered at ${now.toISOString()}`);

    // Idempotency guard: Cloudflare retries a cron invocation that throws.
    // Without this marker, a retry after a partial send (an exception
    // outside the per-recipient try/catch below, e.g. a KV outage while
    // listing recipients) would re-send this week's email to everyone,
    // including recipients who already got it.
    const periodKey = `sent:weekly:${isoWeekKey(now)}`;
    const alreadySent = await env.REPORT_RECIPIENTS.get(periodKey);
    if (alreadySent) {
      console.log(`[reports] Already sent for ${periodKey}, skipping`);
      return;
    }

    const recipients = await getRecipients(env);
    if (recipients.length === 0) {
      console.log('[reports] No recipients configured, skipping');
      return;
    }

    let sentAny = false;
    try {
      const { subject, html, text, failedQueries } = await generateReport(env, now);
      // An unavailable digest is not a successful reporting period. Do not
      // send it or write the sent marker; the failed invocation is observable
      // and the same period can safely be retried after the upstream is fixed.
      if (failedQueries.length > 0) {
        throw new Error(`analytics queries failed: ${failedQueries.map((f) => `${f.query}:${f.reason}${f.status ? `:${f.status}` : ''}`).join(', ')}`);
      }

      let sent = 0;
      let failed = 0;
      for (let i = 0; i < recipients.length; i++) {
        const ok = await sendEmail(env, recipients[i], subject, html, text, i + 1);
        if (ok) {
          sent++;
          sentAny = true;
        } else {
          failed++;
        }
      }

      console.log(`[reports] Sent to ${sent}/${recipients.length} recipients (${failed} failed)`);
      if (sent === 0) {
        // sendEmail never throws, so a total outage reaches this point with
        // sentAny still false. Throwing here leaves the marker unset and
        // lets the platform retry, since nobody has received anything yet.
        throw new Error(`no recipient received the report (${failed} failed)`);
      }
      // Mark the period sent only once at least one email went out.
      await env.REPORT_RECIPIENTS.put(periodKey, now.toISOString());
    } catch (err) {
      console.error('[reports] scheduled run failed:', err);
      if (sentAny) {
        // Some recipients already received this period's email. Opt out of
        // Cloudflare's automatic retry rather than risk a duplicate send to
        // everyone — a partial failure here needs a human to look at the
        // logs, not a silent full replay.
        event.noRetry();
      }
      throw err;
    }
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/health') {
      return Response.json({
        status: 'ok',
        service: 'flarelytics-email-reports',
        analytics_worker: env.ANALYTICS_WORKER_URL,
        email_configured: !!env.EMAIL_API_URL && !!env.EMAIL_API_KEY,
      });
    }

    // All other endpoints require auth
    if (!isAuthenticated(request, env)) {
      return new Response('Unauthorized', { status: 401 });
    }

    // Authenticated, read-only smoke check of the actual reporting contract.
    if (pathname === '/diagnostics' && request.method === 'GET') {
      const { failedQueries } = await generateReport(env);
      return Response.json({ ok: failedQueries.length === 0, site: siteHost(env), failedQueries }, {
        status: failedQueries.length === 0 ? 200 : 503,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    // List recipients
    if (pathname === '/recipients' && request.method === 'GET') {
      const recipients = await getRecipients(env);
      return Response.json({ recipients });
    }

    // Add recipient
    if (pathname === '/recipients' && request.method === 'POST') {
      const body = await readJsonObject(request);
      if (!body) return invalidBodyResponse();
      const email = body.email;
      if (!isValidEmail(email)) return invalidEmailResponse();
      await env.REPORT_RECIPIENTS.put(email, new Date().toISOString());
      return Response.json({ ok: true, email });
    }

    // Remove recipient. Only a valid email address may be deleted: the same
    // KV namespace holds the `sent:weekly:*` markers, and an unchecked key
    // here would let a caller delete those.
    if (pathname === '/recipients' && request.method === 'DELETE') {
      const body = await readJsonObject(request);
      if (!body) return invalidBodyResponse();
      const email = body.email;
      if (!isValidEmail(email)) return invalidEmailResponse();
      await env.REPORT_RECIPIENTS.delete(email);
      return Response.json({ ok: true, removed: email });
    }

    // Send test report
    if (pathname === '/test' && request.method === 'POST') {
      const body = await readJsonObject(request);
      if (!body) return invalidBodyResponse();
      const email = body.email;
      if (!isValidEmail(email)) return invalidEmailResponse();

      const { subject, html, text, failedQueries } = await generateReport(env);
      if (failedQueries.length > 0) {
        return Response.json({ ok: false, failedQueries }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
      }
      const ok = await sendEmail(env, email, subject, html, text);
      return Response.json({ ok, subject, sentTo: email });
    }

    return new Response('Not Found', { status: 404 });
  },
};
