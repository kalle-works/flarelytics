import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERIOD_MAP, QUERY_TEMPLATES } from '../../../worker/src/queries/v0';

// Requirement: the query names and periods a reader can find in the docs are
// exactly the ones the worker serves. A documented query that doesn't exist
// sends people to a 400; a query that exists but isn't documented can't be
// found. The worker's QUERY_TEMPLATES and PERIOD_MAP are the source of truth.

const repoRoot = resolve(import.meta.dirname, '../../../..');
const read = (path: string) => readFileSync(resolve(repoRoot, path), 'utf8');

const NAME = /^[a-z]+(-[a-z]+)*$/;
const workerQueries = Object.keys(QUERY_TEMPLATES).sort();
const workerPeriods = Object.keys(PERIOD_MAP).sort();

/** Query names from `**Category:** \`a\`, \`b\` (?x=)` lines. */
function namesFromCategoryLines(markdown: string, section: string, skip: string[]): string[] {
  const body = markdown.split(section)[1]?.split(/\n## /)[0] ?? '';
  const names: string[] = [];
  for (const line of body.split('\n')) {
    const label = line.match(/^\*\*([^:*]+):\*\*(.*)$/);
    if (!label || skip.includes(label[1])) continue;
    for (const segment of label[2].split(',')) {
      const token = segment.match(/`([^`]+)`/)?.[1];
      if (token && NAME.test(token)) names.push(token);
    }
  }
  return names;
}

/** Query names from table rows whose first cell is a backticked name. */
function namesFromTableRows(markdown: string): string[] {
  return [...markdown.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]).filter((n) => NAME.test(n));
}

function periodsIn(text: string): string[] {
  return [...new Set([...text.matchAll(/\b\d+d\b/g)].map((m) => m[0]))].sort();
}

const apiPage = read('packages/landing/src/pages/docs/api.astro');
const playground = read('packages/landing/src/pages/docs/playground.astro');
const readme = read('README.md');
const queryRules = read('.claude/rules/queries.md');
const skillQueries = read('.claude/skills/flarelytics/references/queries.md');

const readmeQueries = readme.split('#### Available queries')[1]?.split('#### Example')[0] ?? '';
const queryRulesPeriods = queryRules.match(/^Periods: .*$/m)?.[0] ?? '';
const readmePeriods = readme.match(/^\*\*Periods:\*\* .*$/m)?.[0] ?? '';
const skillPeriods = skillQueries.match(/^\*\*Periods:\*\* .*$/m)?.[0] ?? '';
const apiPeriods = apiPage.match(/param-name">period<.*?<td>([^<]*)<\/td><td>Time window/)?.[1] ?? '';
const playgroundPeriods = [...playground.matchAll(/<option value="(\d+d)"/g)].map((m) => m[1]);

const documented: Record<string, string[]> = {
  'landing api.astro': [...apiPage.matchAll(/\bname: '([a-z-]+)'/g)].map((m) => m[1]),
  'landing playground.astro': [...playground.matchAll(/\bname: '([a-z-]+)'/g)].map((m) => m[1]),
  'rules queries.md': namesFromCategoryLines(queryRules, '## Available Queries', ['Query filters', 'Server-side tracking']),
  'README.md': namesFromTableRows(readmeQueries),
  'skill queries.md': namesFromTableRows(skillQueries.split('## Event Types')[0]),
};

const periodsDocs: Record<string, string[]> = {
  'landing api.astro': periodsIn(apiPeriods),
  'landing playground.astro': [...playgroundPeriods].sort(),
  'rules queries.md': periodsIn(queryRulesPeriods),
  'README.md': periodsIn(readmePeriods),
  'skill queries.md': periodsIn(skillPeriods),
};

describe('documented queries match the worker', () => {
  it('extracts names from every docs source (guards the extraction itself)', () => {
    expect(workerQueries.length).toBeGreaterThan(40);
    for (const [source, names] of Object.entries(documented)) {
      expect(names.length, `no query names extracted from ${source}`).toBeGreaterThan(20);
    }
  });

  for (const [source, names] of Object.entries(documented)) {
    it(`${source} documents no query the worker lacks and omits none it has`, () => {
      const unique = [...new Set(names)].sort();
      expect(unique.filter((n) => !workerQueries.includes(n)), 'documented but not in the worker').toEqual([]);
      expect(workerQueries.filter((n) => !unique.includes(n)), 'in the worker but undocumented').toEqual([]);
    });
  }
});

describe('documented periods match the worker', () => {
  for (const [source, periods] of Object.entries(periodsDocs)) {
    it(`${source} lists exactly the worker's periods`, () => {
      expect(periods).toEqual(workerPeriods);
    });
  }
});

describe('documented query counts match the worker', () => {
  const sources: Record<string, string> = {
    'rules queries.md': queryRules,
    'ROADMAP.md': read('ROADMAP.md'),
    'skill SKILL.md': read('.claude/skills/flarelytics/SKILL.md'),
    'skill queries.md': skillQueries,
    'landing docs-nav.ts': read('packages/landing/src/lib/docs-nav.ts'),
    'landing index.astro': read('packages/landing/src/pages/index.astro'),
  };

  for (const [source, text] of Object.entries(sources)) {
    it(`${source} states the worker's query count wherever it states one`, () => {
      const counts = [...text.matchAll(/\b(\d+) (?:(?:v0|predefined|built-in) )?quer(?:y|ies)\b/g)].map((m) => Number(m[1]));
      expect(counts.length, `no query count found in ${source}`).toBeGreaterThan(0);
      for (const count of counts) expect(count).toBe(workerQueries.length);
    });
  }
});
