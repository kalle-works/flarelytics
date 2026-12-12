/**
 * Article path prefix: the path segment under which a site publishes articles
 * (e.g. `/a/` on kiiru.fi, `/blog/` elsewhere). `top-pages-stories` takes it
 * as `?prefix=`, and each site can store one (`article_prefix`) so the
 * dashboard knows whether to show its Top Articles panel.
 *
 * The value reaches Analytics Engine SQL, so it is validated strictly: one or
 * more unreserved-character segments, leading and trailing slash, at most 64
 * chars. That leaves no quote, backslash, `%` or whitespace. The query matches
 * it with startsWith(), not LIKE, so `_` (allowed in paths, a LIKE wildcard)
 * and any other character always match literally.
 */

export const ARTICLE_PREFIX_MAX_LENGTH = 64;

const ARTICLE_PREFIX_PATTERN = /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*\/$/;

export const ARTICLE_PREFIX_HINT =
  'The article prefix is a path such as /a/ or /blog/posts/: it starts and ends with /, uses only letters, digits and . _ ~ -, and is at most 64 characters.';

export function isValidArticlePrefix(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= ARTICLE_PREFIX_MAX_LENGTH
    && ARTICLE_PREFIX_PATTERN.test(value);
}
