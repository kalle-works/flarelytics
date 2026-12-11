import { describe, it, expect } from 'vitest';
import { isValidArticlePrefix } from './article-prefix';

describe('isValidArticlePrefix', () => {
  it.each(['/a/', '/blog/', '/blog/posts/', '/news_fi/', '/v1.2~x-y/'])('accepts %s', (prefix) => {
    expect(isValidArticlePrefix(prefix)).toBe(true);
  });

  it.each([
    ['a LIKE wildcard', '/a%/'],
    ['a quote', "/a'/"],
    ['no trailing slash', '/a'],
    ['no leading slash', 'a/'],
    ['the root alone', '/'],
    ['an empty segment', '/a//b/'],
    ['whitespace', '/a b/'],
    ['over 64 characters', '/' + 'a'.repeat(63) + '/'],
    ['a non-string', 42],
  ])('rejects %s', (_label, prefix) => {
    expect(isValidArticlePrefix(prefix)).toBe(false);
  });
});
