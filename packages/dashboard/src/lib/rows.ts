// Pure row -> table mappers. These turn worker `/query` responses
// (attacker-influenced: page paths, referrers, UTM values, custom event
// properties all originate from POST /track, which the tracker or an
// X-API-Key server-side caller can set to arbitrary strings) into HTML
// fragments. Every value that reaches innerHTML goes
// through esc(); nothing here ever builds an inline event-handler
// attribute (onclick="...") from row data — see renderTopPageRowHtml /
// renderTopStoryRowHtml, which is the fix for the stored-XSS finding.
import { esc } from './escape';
import { num, fmtCurrency, fmtSeconds } from './format';
import { isValidFilterValue } from './filters';

export type Row = Record<string, unknown>;
export type QueryResponse = Row[] | { data?: Row[] } | null | undefined;

export function rows(d: QueryResponse): Row[] {
  if (Array.isArray(d)) return d;
  if (d && Array.isArray((d as { data?: Row[] }).data)) return (d as { data: Row[] }).data;
  return [];
}

export function sum(arr: Row[], field: string): number {
  return arr.reduce((acc, r) => acc + (parseFloat(String(r[field])) || 0), 0);
}

// Splits a "|"-separated custom-event properties string into its parts,
// e.g. blob5 "click|/pricing" -> ["click", "/pricing"].
export function parsePropsList(raw: unknown): string[] {
  const s = raw == null ? '' : String(raw).trim();
  if (!s) return [];
  return s
    .split('|')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

// A `share` custom event's properties are positional: part[0] is the share
// action/platform, part[1] is the shared URL. Returns the pathname of that
// URL, or null if it's missing/unparseable.
export function parseShareTargetPath(propertiesRaw: unknown): string | null {
  const raw = propertiesRaw == null ? '' : String(propertiesRaw);
  const parts = raw.split('|');
  const rawUrl = parts[1] || '';
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return null;
  }
}

// Aggregates share counts per page path from the custom-events rows, for
// the "Shares" column on the Top Pages table.
export function buildShareMap(eventRows: Row[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const row of eventRows) {
    if (row.event !== 'share' || !row.properties) continue;
    const path = parseShareTargetPath(row.properties);
    if (!path) continue;
    map[path] = (map[path] || 0) + (parseFloat(String(row.count)) || 1);
  }
  return map;
}

// Period-over-period change for a daily series: the last `days` whole calendar
// days against the `days` before them. Today is excluded because it is only
// partly over and would read as a drop. Analytics Engine's daily queries
// GROUP BY date and omit any day with no traffic, so the windows are taken
// from each row's own `date`, never from array position (position drifts onto
// the wrong days as soon as one day in the range is empty).
export function dayWindows(now: Date, days: number): {
  current: { start: string; end: string };
  previous: { start: string; end: string };
} {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const iso = (offsetDays: number) => new Date(today + offsetDays * 86400000).toISOString().slice(0, 10);
  return {
    current: { start: iso(-days), end: iso(-1) },
    previous: { start: iso(-2 * days), end: iso(-days - 1) },
  };
}

export function sumInWindow(allRows: Row[], field: string, start: string, end: string): number {
  return sum(
    allRows.filter((r) => {
      const d = String(r.date ?? '');
      return d >= start && d <= end;
    }),
    field
  );
}

// Returns the percentage change, or null when there is nothing trustworthy to
// compare: no traffic in the previous window, or a series that starts after
// the previous window does (a site younger than two periods, or a query that
// reached back less far than asked, would otherwise show a fake increase).
export function computePeriodChange(allRows: Row[], valueField: string, days: number, now: Date): number | null {
  const { current, previous } = dayWindows(now, days);
  const earliest = allRows.reduce((min, r) => {
    const d = String(r.date ?? '');
    return d && (!min || d < min) ? d : min;
  }, '');
  if (!earliest || earliest > previous.start) return null;
  const prevSum = sumInWindow(allRows, valueField, previous.start, previous.end);
  if (prevSum === 0) return null;
  const currSum = sumInWindow(allRows, valueField, current.start, current.end);
  return ((currSum - prevSum) / prevSum) * 100;
}

export interface ColumnSpec {
  key: string;
  // Column header used when the table is exported to CSV.
  label?: string;
  align?: 'left' | 'right';
  fmt?: 'num' | 'currency' | 'seconds' | 'props';
  // Clicking the cell adds `filter[<filter>]=<value>` to every query.
  filter?: string;
  // Render the value in the monospace face (hostnames, user agents).
  mono?: boolean;
}

export function computeMaxVals(allRows: Row[], cols: ColumnSpec[]): Record<string, number> {
  const maxVals: Record<string, number> = {};
  for (const c of cols) {
    if (c.fmt === 'num') {
      maxVals[c.key] = allRows.reduce((max, row) => Math.max(max, parseFloat(String(row[c.key])) || 0), 0);
    }
  }
  return maxVals;
}

// Header and cell values of a table for CSV export. Takes the complete
// dataset, not the visible page, and raw values rather than formatted text,
// so a spreadsheet gets every row as a number it can sum.
export function exportTable(allRows: Row[], cols: ColumnSpec[]): { header: string[]; rows: unknown[][] } {
  return {
    header: cols.map((c) => c.label || c.key),
    rows: allRows.map((row) => cols.map((c) => row[c.key])),
  };
}

// Generic table row renderer shared by every `<table class="tbl">` in the
// dashboard. Filterable cells wrap their text in a real <button> carrying
// data-filter-key/data-filter-val (read by a single delegated click
// listener) rather than an inline onclick — safe because attribute-context
// HTML escaping (esc()) is sufficient there, unlike inside a
// onclick="...js..." string. Styling lives in styles/dashboard.css; nothing
// here emits inline style except the --pct custom property for bar cells.
export function renderTableRowsHtml(r: Row[], cols: ColumnSpec[], maxVals: Record<string, number>): string {
  let html = '';
  r.forEach((row) => {
    html += '<tr>';
    cols.forEach((c) => {
      const v = row[c.key];
      const classes: string[] = [];
      if (c.align === 'right') classes.push('num');
      if (c.mono) classes.push('mono');
      let style = '';
      let inner: string;

      if (c.fmt === 'num') {
        const rawNum = parseFloat(String(v)) || 0;
        const pct = maxVals[c.key] > 0 ? (rawNum / maxVals[c.key]) * 100 : 0;
        classes.push('cell-bar');
        style = ' style="--pct:' + pct.toFixed(1) + '%"';
        inner = num(v);
      } else if (c.fmt === 'currency') {
        inner = fmtCurrency(parseFloat(String(v)) || 0);
      } else if (c.fmt === 'seconds') {
        inner = fmtSeconds(parseFloat(String(v)) || 0);
      } else if (c.fmt === 'props') {
        const rawStr = v == null ? '' : String(v).trim();
        inner = rawStr
          ? parsePropsList(rawStr)
              .map((p) => '<span class="prop-tag">' + esc(p) + '</span>')
              .join('')
          : '-';
      } else {
        inner = esc(v) || '-';
      }

      const rawVal = v == null ? '' : String(v);
      // Only values the worker will actually apply become buttons; anything else
      // stays plain text instead of promising a filter that is silently ignored.
      if (c.filter && rawVal && isValidFilterValue(c.filter, rawVal)) {
        inner =
          '<button type="button" class="cell-filter" data-filter-key="' + esc(c.filter) +
          '" data-filter-val="' + esc(rawVal) + '">' + inner + '</button>';
      }
      const classAttr = classes.length ? ' class="' + classes.join(' ') + '"' : '';
      html += '<td' + classAttr + style + '>' + inner + '</td>';
    });
    html += '</tr>';
  });
  return html;
}

export interface TopPageRow {
  path?: unknown;
  views?: unknown;
  visitors?: unknown;
}

// Top Pages / Top Articles row builder. `shares` is null when the shares
// column isn't shown at all. The path is only ever placed in a data-path
// attribute (attribute-context escaping via esc()) — never concatenated
// into an onclick handler, which is what let a path like
// "');alert(1);('" execute arbitrary JS in the previous implementation.
export function renderTopPageRowHtml(row: TopPageRow, shares: number | null): string {
  const rawPath = row.path == null ? '' : String(row.path);
  let html =
    '<tr class="drilldown-row" tabindex="0" data-path="' + esc(rawPath) + '">' +
    '<td>' + (esc(rawPath) || '-') + '</td>' +
    '<td class="num">' + num(row.views) + '</td>' +
    '<td class="num">' + num(row.visitors) + '</td>';
  if (shares != null) {
    html += '<td class="num">' + (shares > 0 ? num(shares) : '-') + '</td>';
  }
  html += '</tr>';
  return html;
}

export function renderTopStoryRowHtml(row: TopPageRow, pct: number): string {
  const rawPath = row.path == null ? '' : String(row.path);
  return (
    '<tr class="drilldown-row" tabindex="0" data-path="' + esc(rawPath) + '">' +
    '<td>' + (esc(rawPath) || '-') + '</td>' +
    '<td class="num">' + num(row.views) + '</td>' +
    '<td class="num">' + num(row.visitors) + '</td>' +
    '<td class="col-bar"><div class="mini-track"><div class="mini-fill" style="width:' + pct + '%"></div></div></td>' +
    '</tr>'
  );
}
