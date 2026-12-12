/**
 * Sites are keyed by their bare hostname: lowercase, without leading `www.`
 * labels (all of them, so the result is already bare and normalizing twice
 * changes nothing). /track derives blob10 this way, so `WWW.Example.com`,
 * `www.www.example.com` and `example.com` are the same site everywhere: in AE
 * rows, site claims, ownership and `?site=`.
 */
/**
 * True when `site` contains only hostname characters. Every `?site=` value is
 * interpolated into Analytics Engine SQL, so this is the injection guard; it
 * does not prove the value is a real hostname.
 */
export function isSqlSafeHostname(site: string): boolean {
  return /^[a-zA-Z0-9.\-]+$/.test(site);
}

export function bareHostname(host: string): string {
  return host.toLowerCase().replace(/^(www\.)+/, '');
}

/**
 * Accepts a bare hostname or an origin URL and returns the site's bare hostname
 * (lowercase, leading `www.` removed, as /track stores it in blob10), or null
 * if invalid.
 */
export function normalizeHostname(input: string | undefined): string | null {
  const raw = (input || '').trim();
  if (!raw) return null;
  let host = raw;
  if (raw.includes('://')) {
    try { host = new URL(raw).hostname; } catch { return null; }
  } else if (raw.includes('/')) {
    host = raw.split('/')[0];
  }
  host = bareHostname(host.toLowerCase());
  // Require a real dotted hostname: labels of [a-z0-9-] (no leading/trailing
  // hyphen), at least two labels, no leading/trailing/double dots.
  const HOSTNAME = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;
  return HOSTNAME.test(host) ? host : null;
}

/**
 * Hostnames that name the local machine. Origins like http://localhost:4321
 * belong in ALLOWED_ORIGINS for local development; they are not sites.
 */
export function isLoopbackHostname(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost')
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
    || host === '0.0.0.0' || host === '[::1]' || host === '::1';
}

/**
 * The site an allowlist origin belongs to (bare hostname, any scheme or
 * port), or null for loopback and anything normalizeHostname rejects.
 */
export function siteHostnameOfOrigin(origin: string): string | null {
  const host = normalizeHostname(origin);
  return host && !isLoopbackHostname(host) ? host : null;
}
