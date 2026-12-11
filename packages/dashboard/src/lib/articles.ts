// Top Articles panel and the per-site article path prefix that drives it.
// A site opts in by storing `article_prefix` (e.g. `/a/`, `/blog/`) through
// PATCH /admin/sites; the panel queries `top-pages-stories` with that prefix
// and stays hidden for sites without one. The pattern mirrors the worker's
// validation (packages/worker/src/article-prefix.ts), which is authoritative.

const ARTICLE_PREFIX_PATTERN = /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*\/$/;
const ARTICLE_PREFIX_MAX_LENGTH = 64;

export const ARTICLE_PREFIX_FORMAT_HINT =
  'Use a path such as /a/ or /blog/posts/: letters, digits and . _ ~ - between slashes, at most 64 characters.';

function isValidArticlePrefix(value: unknown): value is string {
  return typeof value === 'string' && value.length <= ARTICLE_PREFIX_MAX_LENGTH && ARTICLE_PREFIX_PATTERN.test(value);
}

// Extra query params for the Top Articles panel, or null when the site has no
// (valid) article prefix: then the panel is hidden and nothing is queried.
export function topArticlesQueryParams(articlePrefix: unknown): { prefix: string } | null {
  return isValidArticlePrefix(articlePrefix) ? { prefix: articlePrefix } : null;
}

// Reads the Sites panel field. Empty clears the prefix (value null); missing
// leading/trailing slashes are added, so `blog` means `/blog/`.
export function parseArticlePrefixInput(raw: string): { ok: true; value: string | null } | { ok: false } {
  let v = raw.trim();
  if (!v) return { ok: true, value: null };
  if (!v.startsWith('/')) v = '/' + v;
  if (!v.endsWith('/')) v = v + '/';
  return isValidArticlePrefix(v) ? { ok: true, value: v } : { ok: false };
}
