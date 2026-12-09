import { describe, it, expect } from 'vitest';
import {
  rows,
  sum,
  parsePropsList,
  parseShareTargetPath,
  buildShareMap,
  dayWindows,
  computePeriodChange,
  computeMaxVals,
  exportTable,
  renderTableRowsHtml,
  renderTopPageRowHtml,
  renderTopStoryRowHtml,
} from './rows';

describe('rows', () => {
  it('unwraps the {data:[...]} envelope', () => {
    expect(rows({ data: [{ a: 1 }] })).toEqual([{ a: 1 }]);
  });

  it('passes a bare array through unchanged', () => {
    expect(rows([{ a: 1 }])).toEqual([{ a: 1 }]);
  });

  it('returns [] for null/undefined/malformed responses', () => {
    expect(rows(null)).toEqual([]);
    expect(rows(undefined)).toEqual([]);
    expect(rows({} as never)).toEqual([]);
  });
});

describe('sum', () => {
  it('sums a numeric field across rows, treating unparsable values as 0', () => {
    expect(sum([{ v: '3' }, { v: 4 }, { v: 'x' }], 'v')).toBe(7);
  });
});

describe('parsePropsList', () => {
  it('splits pipe-separated properties and trims whitespace', () => {
    expect(parsePropsList(' click | /pricing ')).toEqual(['click', '/pricing']);
  });

  it('drops empty segments', () => {
    expect(parsePropsList('a||b')).toEqual(['a', 'b']);
  });

  it('returns [] for empty/missing input', () => {
    expect(parsePropsList('')).toEqual([]);
    expect(parsePropsList(null)).toEqual([]);
  });
});

describe('parseShareTargetPath', () => {
  it('extracts the pathname from the second positional field', () => {
    expect(parseShareTargetPath('bluesky|https://example.com/a/my-article')).toBe('/a/my-article');
  });

  it('returns null when the URL field is missing or invalid', () => {
    expect(parseShareTargetPath('bluesky')).toBeNull();
    expect(parseShareTargetPath('bluesky|not-a-url')).toBeNull();
  });
});

describe('buildShareMap', () => {
  it('aggregates share counts by target path, ignoring non-share events', () => {
    const map = buildShareMap([
      { event: 'share', properties: 'bluesky|https://x.com/a/foo', count: '2' },
      { event: 'share', properties: 'x|https://x.com/a/foo', count: '1' },
      { event: 'click', properties: 'bluesky|https://x.com/a/foo', count: '5' },
    ]);
    expect(map).toEqual({ '/a/foo': 3 });
  });
});

describe('dayWindows', () => {
  it('uses whole days only: yesterday back N days, and the N days before that', () => {
    expect(dayWindows(new Date('2026-01-14T15:30:00Z'), 7)).toEqual({
      current: { start: '2026-01-07', end: '2026-01-13' },
      previous: { start: '2025-12-31', end: '2026-01-06' },
    });
  });

  it('stays on UTC calendar days right around midnight', () => {
    const lastSecond = dayWindows(new Date('2026-01-14T23:59:59Z'), 7);
    const firstSecond = dayWindows(new Date('2026-01-15T00:00:00Z'), 7);
    expect(lastSecond.current.end).toBe('2026-01-13');
    expect(firstSecond.current.end).toBe('2026-01-14');
    expect(firstSecond.previous.start).toBe('2026-01-01');
  });
});

describe('computePeriodChange', () => {
  const now = new Date('2026-01-14T12:00:00Z');

  // 7-day windows for this `now`: current 01-07..01-13, previous 12-31..01-06.
  const series = (fill: (date: string) => number | null) =>
    Array.from({ length: 15 }, (_, i) => {
      const date = new Date(Date.UTC(2025, 11, 31 + i)).toISOString().slice(0, 10);
      return { date, views: fill(date) };
    }).filter((r) => r.views !== null);

  it('returns null when the previous window has no traffic to compare against', () => {
    expect(computePeriodChange([], 'views', 7, now)).toBeNull();
    expect(computePeriodChange(series((d) => (d >= '2026-01-07' ? 5 : 0)), 'views', 7, now)).toBeNull();
  });

  it('reads a flat series as 0% even though today is only partly over', () => {
    const r = series((d) => (d === '2026-01-14' ? 20 : 100));
    expect(computePeriodChange(r, 'views', 7, now)).toBe(0);
  });

  it('counts rows on all four window boundaries', () => {
    const r = [
      { date: '2025-12-31', views: 10 }, // previous.start
      { date: '2026-01-06', views: 20 }, // previous.end
      { date: '2026-01-07', views: 30 }, // current.start
      { date: '2026-01-13', views: 70 }, // current.end
    ];
    // current 100 vs previous 30; dropping any one boundary row changes the result.
    expect(computePeriodChange(r, 'views', 7, now)).toBeCloseTo(233.33, 1);
  });

  it('compares calendar windows by date even when quiet days are missing from the series', () => {
    // Analytics Engine omits days without traffic. Splitting by array
    // position would pair 01-02 (10) with 01-09 (30) and report +200%.
    const r = [
      { date: '2025-12-31', views: 0 },
      { date: '2026-01-02', views: 10 },
      { date: '2026-01-05', views: 10 },
      { date: '2026-01-09', views: 30 },
    ];
    expect(computePeriodChange(r, 'views', 7, now)).toBe(50);
  });

  it('returns null when the data does not reach back to the start of the previous window', () => {
    // 90-day periods ask for 180 days, but only about 92 days exist.
    const r = Array.from({ length: 92 }, (_, i) => ({
      date: new Date(Date.UTC(2025, 9, 14 + i)).toISOString().slice(0, 10),
      views: 10,
    }));
    expect(computePeriodChange(r, 'views', 90, new Date('2026-01-14T12:00:00Z'))).toBeNull();
  });

  it('returns null for a young site instead of a fake increase', () => {
    const r = series((d) => (d >= '2026-01-04' ? 50 : null));
    expect(computePeriodChange(r, 'views', 7, now)).toBeNull();
  });
});

describe('computeMaxVals', () => {
  it('finds the max only for num-formatted columns', () => {
    const cols = [{ key: 'views', fmt: 'num' as const }, { key: 'path' }];
    const max = computeMaxVals([{ views: 3 }, { views: 9 }], cols);
    expect(max).toEqual({ views: 9 });
  });
});

describe('exportTable', () => {
  it('exports every row with raw values and the column labels, not one page of formatted text', () => {
    const all = Array.from({ length: 25 }, (_, i) => ({ path: '/p' + i, views: 1000 + i }));
    const out = exportTable(all, [{ key: 'path', label: 'Path' }, { key: 'views', fmt: 'num' }]);
    expect(out.header).toEqual(['Path', 'views']);
    expect(out.rows).toHaveLength(25);
    expect(out.rows[24]).toEqual(['/p24', 1024]);
  });
});

describe('renderTableRowsHtml', () => {
  it('puts filter values in data attributes of a real button, never in an onclick handler', () => {
    const html = renderTableRowsHtml([{ country: 'FI', views: 5 }], [{ key: 'country', filter: 'country' }], {});
    expect(html).not.toContain('onclick=');
    expect(html).toContain('<button type="button" class="cell-filter" data-filter-key="country" data-filter-val="FI">');
  });

  it('escapes a hostile value that cannot become a filter', () => {
    const html = renderTableRowsHtml([{ country: `');alert(1);('` }], [{ key: 'country', filter: 'country' }], {});
    expect(html).not.toContain(`');alert(1);('`);
    expect(html).not.toContain('<button');
  });

  it('leaves a value the worker would ignore as plain text, not a filter button', () => {
    const html = renderTableRowsHtml([{ country: 'Finland' }], [{ key: 'country', filter: 'country' }], {});
    expect(html).not.toContain('cell-filter');
    expect(html).toContain('Finland');
  });

  it('loads no third-party resources for referrer hostnames', () => {
    const html = renderTableRowsHtml([{ referrer: 'news.example' }], [{ key: 'referrer', mono: true }], {});
    expect(html).not.toContain('<img');
    expect(html).not.toContain('google.com');
  });
});

describe('renderTopPageRowHtml', () => {
  it('escapes the path into a data-path attribute and emits no inline handler', () => {
    const maliciousPath = `');alert(1);('`;
    const html = renderTopPageRowHtml({ path: maliciousPath, views: 1, visitors: 1 }, null);
    expect(html).not.toContain('onclick');
    expect(html).toContain('data-path="&#39;);alert(1);(&#39;"');
    expect(html).not.toContain(maliciousPath);
  });

  it('is keyboard-focusable so the drill-down trigger is not mouse-only', () => {
    const html = renderTopPageRowHtml({ path: '/a', views: 1, visitors: 1 }, null);
    expect(html).toContain('tabindex="0"');
  });

  it('includes the shares column only when shares is non-null', () => {
    const withShares = renderTopPageRowHtml({ path: '/a', views: 1, visitors: 1 }, 3);
    const withoutShares = renderTopPageRowHtml({ path: '/a', views: 1, visitors: 1 }, null);
    expect(withShares).toContain('>3<');
    expect(withoutShares.match(/<td/g)?.length).toBe(3);
    expect(withShares.match(/<td/g)?.length).toBe(4);
  });
});

describe('renderTopStoryRowHtml', () => {
  it('escapes the path into a data-path attribute and emits no inline handler', () => {
    const maliciousPath = `');alert(1);('`;
    const html = renderTopStoryRowHtml({ path: maliciousPath, views: 1, visitors: 1 }, 50);
    expect(html).not.toContain('onclick');
    expect(html).toContain('data-path="&#39;);alert(1);(&#39;"');
    expect(html).not.toContain(maliciousPath);
  });

  it('renders the relative-views bar at the given percentage', () => {
    const html = renderTopStoryRowHtml({ path: '/a/x', views: 5, visitors: 2 }, 40);
    expect(html).toContain('width:40%');
  });
});
