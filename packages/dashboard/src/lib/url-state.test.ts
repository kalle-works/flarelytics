import { describe, it, expect } from 'vitest';
import { parseUrlState, withUrlState, nearestPeriod } from './url-state';

describe('parseUrlState', () => {
  it('reads site and period from the query string', () => {
    expect(parseUrlState('?site=foo.com&period=30d')).toEqual({ site: 'foo.com', period: '30d' });
  });

  it('rejects a period that is not a number of days', () => {
    expect(parseUrlState('?period=forever').period).toBeNull();
  });

  it('validates the period against the page-specific set', () => {
    const loopPeriods = ['7d', '14d', '30d'];
    expect(parseUrlState('?period=14d', loopPeriods).period).toBe('14d');
    expect(parseUrlState('?period=90d', loopPeriods).period).toBe('30d');
  });

  it('returns nulls when nothing is present', () => {
    expect(parseUrlState('')).toEqual({ site: null, period: null });
  });
});

describe('withUrlState', () => {
  it('adds site and period without disturbing other params', () => {
    const qs = withUrlState('?worker=http://localhost:8787', { site: 'foo.com', period: '90d' });
    const usp = new URLSearchParams(qs);
    expect(usp.get('worker')).toBe('http://localhost:8787');
    expect(usp.get('site')).toBe('foo.com');
    expect(usp.get('period')).toBe('90d');
  });

  it('leaves an existing param untouched when the new value is falsy', () => {
    const qs = withUrlState('?site=old.com', { site: null, period: '7d' });
    expect(new URLSearchParams(qs).get('site')).toBe('old.com');
  });
});

describe('nearestPeriod', () => {
  const loop = ['7d', '14d', '30d'];
  const main = ['7d', '30d', '90d'];

  it('keeps a period the page offers and maps others to the closest one', () => {
    expect(nearestPeriod('14d', loop)).toBe('14d');
    expect(nearestPeriod('90d', loop)).toBe('30d');
    expect(nearestPeriod('14d', main)).toBe('7d');
  });

  it('breaks ties towards the shorter period', () => {
    expect(nearestPeriod('18d', ['14d', '22d'])).toBe('14d');
  });

  it('returns null for something that is not a number of days', () => {
    expect(nearestPeriod('weekly', main)).toBeNull();
    expect(nearestPeriod(null, main)).toBeNull();
  });
});
