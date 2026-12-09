/**
 * Sites are keyed by their bare hostname. /track strips a leading `www.` from
 * the Origin before writing blob10, so `www.example.com` and `example.com` are
 * the same site everywhere: in AE rows, site claims, ownership and `?site=`.
 */
export function bareHostname(host: string): string {
  return host.replace(/^www\./i, '');
}
