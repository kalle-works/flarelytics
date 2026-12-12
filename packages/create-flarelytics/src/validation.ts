/**
 * Input rules for every value that ends up in wrangler.toml or a wrangler
 * argument: typed by the user, or read back from a generated wrangler.toml on
 * update. Invalid input is rejected, never escaped.
 */

/** scheme://host[:port]; anything else never equals a browser's Origin header. */
export const ORIGIN_PATTERN = /^https?:\/\/[A-Za-z0-9.-]+(:[0-9]+)?$/;
export const ACCOUNT_ID_PATTERN = /^[0-9a-f]{32}$/;
export const KV_NAMESPACE_ID_PATTERN = /^[0-9a-f]{32}$/;
/** Analytics Engine dataset names. */
export const DATASET_NAME_PATTERN = /^[a-z0-9_-]+$/;
export const API_TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
/** Worker script names: lowercase letters, digits and hyphens, at most 63 characters. */
export const WORKER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Parses the comma-separated origin list the worker reads from ALLOWED_ORIGINS.
 * Each origin is normalized the way browsers send the Origin header
 * (lowercase host, default port dropped); duplicates are removed.
 */
export function parseOrigins(input: string): Parsed<string[]> {
  const entries = input.split(',').map((o) => o.trim()).filter(Boolean);
  if (entries.length === 0) {
    return { ok: false, error: 'Enter at least one origin, e.g. https://mysite.com' };
  }
  const origins: string[] = [];
  for (const entry of entries) {
    const invalid = {
      ok: false as const,
      error: `"${entry}" is not an origin. Use scheme and host only, without a path or trailing slash, e.g. https://mysite.com or http://localhost:3000`,
    };
    if (!ORIGIN_PATTERN.test(entry)) return invalid;
    try {
      origins.push(new URL(entry).origin);
    } catch {
      // e.g. a port above 65535
      return invalid;
    }
  }
  return { ok: true, value: [...new Set(origins)] };
}

function check(pattern: RegExp, message: string) {
  return (input: string): Parsed<string> => {
    const value = input.trim();
    return pattern.test(value) ? { ok: true, value } : { ok: false, error: message };
  };
}

export const parseAccountId = check(ACCOUNT_ID_PATTERN, 'Expected 32 lowercase hex characters.');
export const parseKvNamespaceId = check(KV_NAMESPACE_ID_PATTERN, 'Expected 32 lowercase hex characters.');
export const parseDatasetName = check(
  DATASET_NAME_PATTERN,
  'Use only lowercase letters, digits, hyphens and underscores.',
);
export const parseApiToken = check(
  API_TOKEN_PATTERN,
  "A Cloudflare API token contains only letters, digits, '_' and '-'.",
);
export const parseWorkerName = check(
  WORKER_NAME_PATTERN,
  'Use 1-63 lowercase letters, digits and hyphens, not starting or ending with a hyphen.',
);
