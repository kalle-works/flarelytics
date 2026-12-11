import { describe, it, expect } from 'vitest';
import { num, fmtCurrency, fmtSeconds, fmtPercentChange, chartDateLabel, numOrDash, fmtRatio, daysAgo } from './format';

describe('num', () => {
  it('rounds and thousands-separates', () => {
    expect(num(1234.6)).toBe('1,235');
  });

  it('treats null/undefined/NaN as zero', () => {
    expect(num(null)).toBe('0');
    expect(num(undefined)).toBe('0');
    expect(num(NaN)).toBe('0');
    expect(num('not-a-number')).toBe('0');
  });

  it('parses numeric strings', () => {
    expect(num('42')).toBe('42');
  });
});

describe('fmtCurrency', () => {
  it('renders zero without a currency symbol as plain 0.00', () => {
    expect(fmtCurrency(0)).toBe('0.00');
  });

  it('does not render negative zero as "-0.00"', () => {
    expect(fmtCurrency(-0)).toBe('0.00');
  });

  it('renders two decimal places with thousands separators', () => {
    expect(fmtCurrency(1234.5)).toBe('1,234.50');
  });
});

describe('fmtSeconds', () => {
  it('renders sub-minute durations as seconds', () => {
    expect(fmtSeconds(45)).toBe('45s');
  });

  it('renders minute+second durations', () => {
    expect(fmtSeconds(125)).toBe('2m 5s');
  });
});

describe('fmtPercentChange', () => {
  it('prefixes positive changes with a plus sign', () => {
    expect(fmtPercentChange(12.34)).toBe('+12.3%');
  });

  it('does not double up the minus sign for negative changes', () => {
    expect(fmtPercentChange(-4.5)).toBe('-4.5%');
  });

  it('returns null when there is nothing to compare', () => {
    expect(fmtPercentChange(null)).toBeNull();
  });

  it('prefixes exactly-zero change with a plus sign (unchanged, not negative)', () => {
    expect(fmtPercentChange(0)).toBe('+0.0%');
  });
});

describe('numOrDash', () => {
  it('shows a missing value as a dash but keeps a real zero', () => {
    expect(numOrDash(null)).toBe('—');
    expect(numOrDash(undefined)).toBe('—');
    expect(numOrDash('n/a')).toBe('—');
    expect(numOrDash(0)).toBe('0');
    expect(numOrDash(1234)).toBe('1,234');
  });
});

describe('fmtRatio', () => {
  it('renders events per pageview as a ratio that can exceed 1', () => {
    expect(fmtRatio(30, 100)).toBe('0.30');
    expect(fmtRatio(250, 100)).toBe('2.50');
  });

  it('shows a dash without pageviews instead of dividing by zero', () => {
    expect(fmtRatio(5, 0)).toBe('-');
  });
});

describe('daysAgo', () => {
  const now = Date.parse('2026-01-10T12:00:00Z');

  it('counts whole days and clamps future timestamps to today', () => {
    expect(daysAgo('2026-01-10T01:00:00Z', now)).toBe('today');
    expect(daysAgo('2026-01-09T12:00:00Z', now)).toBe('1 day ago');
    expect(daysAgo('2026-01-05T12:00:00Z', now)).toBe('5 days ago');
    expect(daysAgo('2026-01-20T12:00:00Z', now)).toBe('today');
  });

  it('returns an empty string for missing or invalid input', () => {
    expect(daysAgo(null, now)).toBe('');
    expect(daysAgo('not a date', now)).toBe('');
  });
});

describe('chartDateLabel', () => {
  it('truncates an ISO date to MM-DD', () => {
    expect(chartDateLabel('2026-09-05')).toBe('09-05');
  });

  it('handles missing dates', () => {
    expect(chartDateLabel(undefined)).toBe('');
  });
});
