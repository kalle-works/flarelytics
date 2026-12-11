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
