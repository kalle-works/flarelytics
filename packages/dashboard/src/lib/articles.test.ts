import { describe, it, expect } from 'vitest';
import { topArticlesQueryParams, parseArticlePrefixInput } from './articles';

describe('topArticlesQueryParams', () => {
  it('hides the panel (no query) for a site without an article prefix', () => {
    expect(topArticlesQueryParams(undefined)).toBeNull();
    expect(topArticlesQueryParams(null)).toBeNull();
  });

  it('queries with the site\'s own prefix', () => {
    expect(topArticlesQueryParams('/blog/')).toEqual({ prefix: '/blog/' });
  });
});

describe('parseArticlePrefixInput', () => {
  it('treats an empty field as clearing the prefix', () => {
    expect(parseArticlePrefixInput('  ')).toEqual({ ok: true, value: null });
  });

  it('adds missing slashes, so `blog` means /blog/', () => {
    expect(parseArticlePrefixInput('blog')).toEqual({ ok: true, value: '/blog/' });
  });

  it('rejects characters the worker would refuse', () => {
    expect(parseArticlePrefixInput('/a%/')).toEqual({ ok: false });
  });
});
