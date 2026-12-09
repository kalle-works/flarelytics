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
  it('splits the last 2N calendar days into the current and the previous N', () => {
    expect(dayWindows(new Date('2026-01-14T15:30:00Z'), 7)).toEqual({
      current: { start: '2026-01-08', end: '2026-01-14' },
      previous: { start: '2026-01-01', end: '2026-01-07' },
    });
  });
});

describe('computePeriodChange', () => {
  const now = new Date('2026-01-14T12:00:00Z');

  it('returns null when the previous window has no traffic to compare against', () => {
    expect(computePeriodChange([], 'views', 7, now)).toBeNull();
    expect(computePeriodChange([{ date: '2026-01-10', views: 5 }], 'views', 7, now)).toBeNull();
  });

  it('compares calendar windows by date even when quiet days are missing from the series', () => {
    // Analytics Engine omits days without traffic: the previous week has two
    // rows and the current week one. Splitting by array position would pair
    // 01-02 (10) with 01-09 (30) and report +200%.
    const r = [
      { date: '2026-01-02', views: 10 },
      { date: '2026-01-05', views: 10 },
      { date: '2026-01-09', views: 30 },
    ];
    expect(computePeriodChange(r, 'views', 7, now)).toBe(50);
  });

  it('ignores rows older than the previous window', () => {
    const r = [
      { date: '2025-12-20', views: 1000 },
      { date: '2026-01-03', views: 10 },
      { date: '2026-01-10', views: 5 },
    ];
    expect(computePeriodChange(r, 'views', 7, now)).toBe(-50);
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
    const html = renderTableRowsHtml(
      [{ country: `');alert(1);('`, views: 5 }],
      [{ key: 'country', filter: 'country' }, { key: 'views', align: 'right', fmt: 'num' }],
      { views: 5 }
    );
    expect(html).not.toContain('onclick=');
    expect(html).toContain('<button type="button" class="cell-filter"');
    expect(html).toContain('data-filter-val="&#39;);alert(1);(&#39;"');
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
  it('renders the relative-views bar at the given percentage', () => {
    const html = renderTopStoryRowHtml({ path: '/a/x', views: 5, visitors: 2 }, 40);
    expect(html).toContain('width:40%');
  });
});
