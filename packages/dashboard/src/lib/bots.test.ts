import { describe, it, expect } from 'vitest';
import { categorizeBot, summarizeBotCategories, UNLISTED_BOTS_LABEL } from './bots';

describe('categorizeBot', () => {
  it('matches known crawlers case-insensitively and falls back to Other', () => {
    expect(categorizeBot('Mozilla/5.0 (compatible; GPTBot/1.1)')).toBe('AI crawlers');
    expect(categorizeBot('Googlebot/2.1')).toBe('Search engines');
    expect(categorizeBot('curl/8.0')).toBe('Other');
    expect(categorizeBot(undefined)).toBe('Other');
  });
});

describe('summarizeBotCategories', () => {
  it('adds the hits outside the listed user agents so the shares add up to 100%', () => {
    // 80 hits come from the listed top user agents, 20 from the long tail.
    const out = summarizeBotCategories(
      [
        { user_agent: 'Googlebot/2.1', hits: '50' },
        { user_agent: 'GPTBot/1.1', hits: '30' },
      ],
      100
    );
    expect(out.reduce((acc, c) => acc + c.pct, 0)).toBeCloseTo(100);
    expect(out.find((c) => c.label === UNLISTED_BOTS_LABEL)?.hits).toBe(20);
    expect(out.find((c) => c.label === 'Search engines')?.pct).toBe(50);
  });

  it('adds no extra bucket when the listed rows cover the total', () => {
    const out = summarizeBotCategories([{ user_agent: 'Googlebot/2.1', hits: 10 }], 10);
    expect(out.map((c) => c.label)).toEqual(['Search engines']);
  });

  it('returns nothing when there are no bot hits', () => {
    expect(summarizeBotCategories([], 0)).toEqual([]);
  });
});
