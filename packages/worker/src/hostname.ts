/**
 * Sites are keyed by their bare hostname: lowercase, without a leading `www.`.
 * /track derives blob10 this way, so `WWW.Example.com`, `www.example.com` and
 * `example.com` are the same site everywhere: in AE rows, site claims,
 * ownership and `?site=`.
 */
export function bareHostname(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}
