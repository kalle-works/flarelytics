import { describe, it, expect } from 'vitest';
import { QUERY_TEMPLATES, PERIOD_MAP, FILTER_BLOB, injectFilters } from './v0';
import { parseFilters as parseFiltersGuard, FILTER_BLOB as FILTER_BLOB_GUARD, FILTER_PATTERN as FILTER_PATTERN_GUARD } from './v0';

// Fixed fixtures for every template call — none contain characters (quotes)
// that would need escaping, since real callers validate site/page/event_name
// against strict regexes before ever reaching .sql(). What we're guarding
// here is that every template (a) scopes each dataset scan to the site
// (the anchor injectFilters depends on), (b) actually reads from the given
// dataset, (c) plugs in the period param unless it's a live query, and
// (d) fully interpolates its placeholders (no leftover ${...}, no unbalanced
// quoting).
const FIXTURE_DATASET = 'fixture_dataset';
const FIXTURE_SITE = 'fixture-site.example';
const FIXTURE_EVENT = 'fixture_event';
const FIXTURE_PAGE = '/fixture/page';
const FIXTURE_PERIOD = PERIOD_MAP['30d'];

const FILTER_SAMPLE: Record<string, string> = {
  country: 'FI',
  referrer: 'news.ycombinator.com',
  page: '/pricing',
  device: 'mobile',
  browser: 'Chrome',
  os: 'macOS',
  utm_source: 'newsletter',
  utm_campaign: 'spring launch',
};

describe('filter keys', () => {
  it('every documented filter key has a validation pattern and parses a valid value', () => {
    for (const key of Object.keys(FILTER_BLOB_GUARD)) {
      expect(FILTER_PATTERN_GUARD[key], `missing FILTER_PATTERN for ${key}`).toBeInstanceOf(RegExp);
      const url = new URL(`https://w.test/query?q=top-pages&filter[${key}]=${encodeURIComponent(FILTER_SAMPLE[key])}`);
      expect(parseFiltersGuard(url)).toBe(`AND ${FILTER_BLOB_GUARD[key]} = '${FILTER_SAMPLE[key]}'`);
    }
  });
});

describe('QUERY_TEMPLATES (table-driven)', () => {
  for (const [name, template] of Object.entries(QUERY_TEMPLATES)) {
    describe(name, () => {
      const sql = template.sql(FIXTURE_DATASET, FIXTURE_PERIOD, FIXTURE_SITE, FIXTURE_EVENT, FIXTURE_PAGE);
      const fromCount = (sql.match(new RegExp(`FROM ${FIXTURE_DATASET}\\b`, 'g')) || []).length;
      const anchorCount = (sql.match(new RegExp(`AND blob10 = '${FIXTURE_SITE}'`, 'g')) || []).length;

      it('reads from the given dataset', () => {
        expect(fromCount).toBeGreaterThan(0);
      });

      it('scopes every dataset scan to the site with exactly one anchor per FROM <dataset> (injectFilters needs this)', () => {
        expect(anchorCount).toBe(fromCount);
      });

      if (template.live) {
        it('is a live query and ignores the period param (hardcoded short interval instead)', () => {
          expect(sql).not.toContain(FIXTURE_PERIOD);
        });
      } else {
        it('uses the period param', () => {
          expect(sql).toContain(FIXTURE_PERIOD);
        });
      }

      // Analytics Engine samples at high volume: each row then stands for
      // _sample_interval events. AVG() and COUNT() over sampled rows give
      // unweighted (wrong) answers; aggregates must weight by _sample_interval.
      it('uses no unweighted AVG() or COUNT() aggregate', () => {
        expect(sql).not.toMatch(/\bAVG\(/i);
        expect(sql).not.toMatch(/\bCOUNT\(\s*\)/i);
      });

      it('guards every division by the sample sum against zero rows (no NaN)', () => {
        const divisions = (sql.match(/\/\s*SUM\(_sample_interval\)/g) || []).length;
        const guards = (sql.match(/if\(SUM\(_sample_interval\) > 0,/g) || []).length;
        expect(guards).toBe(divisions);
      });

      it('contains no unescaped raw input: every placeholder interpolated, quoting stays balanced', () => {
        expect(sql).not.toContain('${');
        const quoteCount = (sql.match(/'/g) || []).length;
        expect(quoteCount % 2).toBe(0);
      });

      it('injectFilters inserts a filter clause after every site anchor', () => {
        const filterClause = "AND blob3 = 'FI'";
        const withFilter = injectFilters(sql, filterClause);
        const inserted = withFilter.split(filterClause).length - 1;
        expect(anchorCount).toBeGreaterThan(0);
        expect(inserted).toBe(anchorCount);
      });
    });
  }
});

describe('FILTER_BLOB maps every filter key to its documented Analytics Engine blob', () => {
  it('matches the schema documented in .claude/rules/events-and-schema.md exactly', () => {
    expect(FILTER_BLOB).toEqual({
      country: 'blob3',
      referrer: 'blob2',
      page: 'blob1',
      device: 'blob11',
      browser: 'blob12',
      os: 'blob13',
      utm_source: 'blob6',
      utm_campaign: 'blob8',
    });
  });
});

describe('conversion-sources', () => {
  it('matches every listed event both when selecting rows and when counting conversions', () => {
    const sql = QUERY_TEMPLATES['conversion-sources'].sql(FIXTURE_DATASET, FIXTURE_PERIOD, FIXTURE_SITE, 'contact_draft,phone_click', FIXTURE_PAGE);
    expect(sql).toContain("blob4 IN ('pageview', 'contact_draft', 'phone_click')");
    expect(sql).toContain("countIf(blob4 IN ('contact_draft', 'phone_click'))");
  });

  it('ranks only pageviews for attribution, so a conversion row can never become the source or landing page', () => {
    const sql = QUERY_TEMPLATES['conversion-sources'].sql(FIXTURE_DATASET, FIXTURE_PERIOD, FIXTURE_SITE, 'signup', FIXTURE_PAGE);
    const rank = "if(blob4 = 'pageview', timestamp, NOW() + INTERVAL '1' DAY)";
    for (const blob of ['blob2', 'blob6', 'blob1']) expect(sql).toContain(`argMin(${blob}, ${rank})`);
    expect(sql).toContain("if(pageviews > 0, if(first_source IN");
    expect(sql).toContain('SUM(weight) AS visits');
  });
});

describe('historical internal referral exclusion', () => {
  for (const name of ['referrers', 'referrers-by-page', 'live-referrers']) {
    it(`${name} excludes both own hostname variants before ranking and limiting`, () => {
      const sql = QUERY_TEMPLATES[name].sql(FIXTURE_DATASET, FIXTURE_PERIOD, 'tyonantajajuristit.fi', '', '/tyooikeus/');
      expect(sql).toContain("blob2 NOT IN ('direct', 'tyonantajajuristit.fi', 'www.tyonantajajuristit.fi')");
      expect(sql.indexOf('NOT IN')).toBeLessThan(sql.indexOf('GROUP BY'));
    });
  }
  it('does not invent an external source for historical contact visits starting on an internal referral', () => {
    const sql = QUERY_TEMPLATES['conversion-sources'].sql(FIXTURE_DATASET, FIXTURE_PERIOD, 'tyonantajajuristit.fi', 'email_click', '');
    expect(sql).toContain("if(first_source IN ('tyonantajajuristit.fi', 'www.tyonantajajuristit.fi'), '(unattributed)', first_source)");
    expect(sql).toContain('argMin(blob2,');
  });
});

describe('time-on-page averages', () => {
  // The average must come from timing rows only, each weighted by how many
  // events it stands for under sampling.
  for (const name of ['page-timing', 'timing-by-page']) {
    it(`${name} averages timing rows weighted by _sample_interval`, () => {
      const sql = QUERY_TEMPLATES[name].sql(FIXTURE_DATASET, FIXTURE_PERIOD, FIXTURE_SITE, FIXTURE_EVENT, FIXTURE_PAGE);
      expect(sql).toMatch(/WHERE[^]*blob4 = 'timing'/);
      expect(sql).toContain('SUM(_sample_interval * double2)');
    });
  }
});

describe('custom-event queries exclude every reserved event', () => {
  // timing, scroll_depth and bot_hit rows are written by the tracker/worker,
  // not by site code; counting them as custom events or conversions inflates
  // every number on the custom-events, page-performance and funnel views.
  for (const name of ['custom-events', 'page-performance', 'conversion-funnel']) {
    it(name, () => {
      const sql = QUERY_TEMPLATES[name].sql(FIXTURE_DATASET, FIXTURE_PERIOD, FIXTURE_SITE, FIXTURE_EVENT, FIXTURE_PAGE);
      const excluded = sql.match(/blob4 NOT IN \(([^)]*)\)/);
      expect(excluded, 'no blob4 NOT IN (...) clause').not.toBeNull();
      const names = excluded![1].split(',').map((e) => e.trim().replace(/'/g, ''));
      // Literal on purpose: a name dropped from RESERVED_EVENTS must fail here too.
      for (const reserved of ['pageview', 'outbound', 'timing', 'scroll_depth', 'bot_hit']) expect(names).toContain(reserved);
    });
  }
});
