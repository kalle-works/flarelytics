/**
 * Sites panel helpers.
 */

/**
 * Whether the add-site form offers a label. An API-key session adds sites to
 * the worker's allowlist, which lists them by hostname and keeps no label (the
 * worker refuses one); an SSO session's org list stores it.
 */
export function siteLabelsSupported(sessionKind: unknown): boolean {
  return sessionKind !== 'api_key';
}

/** JSON body for POST /admin/sites and /admin/sites/verify. */
export function addSiteBody(sessionKind: unknown, hostname: string, label: string): { hostname: string; label?: string } {
  if (!siteLabelsSupported(sessionKind)) return { hostname };
  return { hostname, label: label.trim() || hostname };
}
