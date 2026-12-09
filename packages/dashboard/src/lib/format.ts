// Pure number/currency/duration formatting shared by the KPI cards, tables
// and charts. No DOM access — safe to unit test in isolation.

export function num(n: unknown): string {
  const parsed = typeof n === 'number' ? n : parseFloat(String(n));
  if (n == null || Number.isNaN(parsed)) return '0';
  return Math.round(parsed).toLocaleString('en-US');
}

export function fmtCurrency(n: number): string {
  if (n === 0) return '0.00';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtSeconds(s: number): string {
  const n = Math.round(s);
  if (n < 60) return n + 's';
  return Math.floor(n / 60) + 'm ' + (n % 60) + 's';
}

// Week-over-week style percentage: "+12.3%" / "-4.5%". Returns null when
// there is nothing to compare against, so callers can render a blank badge.
export function fmtPercentChange(pct: number | null): string | null {
  if (pct == null || Number.isNaN(pct)) return null;
  const sign = pct >= 0 ? '+' : '';
  return sign + pct.toFixed(1) + '%';
}

// Truncates an ISO date ("2026-09-05") to a short chart axis label ("09-05").
export function chartDateLabel(date: unknown): string {
  return String(date || '').slice(5);
}

// Count for a value that may be absent: missing or non-numeric becomes an
// em dash, while a real zero stays "0". `num` collapses both to "0", which
// would present a failed or unknown bucket as zero.
export function numOrDash(n: unknown): string {
  if (n == null) return '—';
  const parsed = typeof n === 'number' ? n : parseFloat(String(n));
  return Number.isNaN(parsed) ? '—' : num(parsed);
}

// Events per pageview as a ratio ("0.42"), not a percentage: a page can fire
// several custom events, so the value can exceed 1.
export function fmtRatio(events: number, pageviews: number): string {
  if (pageviews <= 0) return '-';
  return (events / pageviews).toFixed(2);
}

// Percentage with up to two decimals and no trailing zeros ("2.5%", "3%").
export function fmtPercent(n: unknown): string {
  if (n == null) return '—';
  const parsed = Number(n);
  if (Number.isNaN(parsed)) return '—';
  return parsed.toFixed(2).replace(/\.?0+$/, '') + '%';
}

export function fmtScore(n: unknown): string {
  if (n == null) return '—';
  const parsed = Number(n);
  return Number.isNaN(parsed) ? '—' : parsed.toFixed(1);
}

// Whole days between an ISO timestamp and `now`, as "today" / "3 days ago".
export function daysAgo(iso: unknown, now: number = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(String(iso));
  if (Number.isNaN(t)) return '';
  const d = Math.max(0, Math.round((now - t) / 86400000));
  if (d === 0) return 'today';
  if (d === 1) return '1 day ago';
  return d + ' days ago';
}
