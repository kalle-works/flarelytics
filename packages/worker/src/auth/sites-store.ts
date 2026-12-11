/**
 * Org→site ownership store with DNS-TXT domain verification.
 *
 * A hostname may belong to exactly one organization, and an org may only claim
 * a hostname it provably controls. This is the authorization layer above
 * Analytics Engine: AE rows stay scoped by `blob10` (hostname); this decides
 * which hostnames a given org may pass as `?site=`. Without verification a user
 * could add another tenant's hostname to their own org and read its analytics.
 *
 * KV layout (all in SITE_CONFIG):
 *   org:<orgId>:sites        → [{hostname,label}]   verified sites an org can query
 *   site_owner:<hostname>    → orgId                 global exclusive owner
 *   site_claim:<orgId>:<host>→ token                 pending (unverified) claim
 *   site_settings:<hostname> → {article_prefix}      per-site dashboard settings
 *   allowed_origins          → string[]              runtime part of the /track CORS
 *                                                    list (see allowed-origins.ts)
 *
 * Hostnames are stored bare (lowercase, no leading `www.`), matching what
 * /track writes to blob10. Only bare keys and bare list entries grant anything.
 * Owner keys and list entries written under the `www.` form by older releases
 * are inert until scripts/migrate-www-ownership.mjs resolves them.
 *
 * Verification: the claimer adds a DNS TXT record at `_flarelytics.<hostname>`
 * (the apex, never `www.`) containing the claim token; the worker confirms it
 * via DNS-over-HTTPS before granting ownership. Proof at the apex covers the
 * `www.` form too, because both write the same blob10. The reverse does not
 * hold: `www` can be delegated to another party, and `www.<public suffix>`
 * normalizes to the suffix itself.
 */

import { base64urlEncode, randomBytes } from './crypto';
import { addKvAllowedOrigins, removeKvAllowedOrigins, assertKvAllowedOriginsWritable, fetchAllowedOrigins } from '../allowed-origins';
import { bareHostname, siteHostnameOfOrigin } from '../hostname';
import { isValidArticlePrefix } from '../article-prefix';

const CLAIM_TTL_SECS = 30 * 24 * 60 * 60; // pending claims expire after 30 days
const TXT_RECORD_NAME = (hostname: string) => `_flarelytics.${hostname}`;
const TXT_PREFIX = 'flarelytics-site-verification=';
const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';

export interface OrgSite {
  hostname: string;
  label: string;
}

/** A site as the dashboard receives it: article_prefix only when one is set. */
export interface SiteWithSettings extends OrgSite {
  article_prefix?: string;
}

export interface PendingClaim {
  pending: true;
  hostname: string;
  verification: { type: 'dns-txt'; name: string; value: string };
}

function orgKey(orgId: string): string { return `org:${orgId}:sites`; }
function ownerKey(hostname: string): string { return `site_owner:${hostname}`; }
function claimKey(orgId: string, hostname: string): string { return `site_claim:${orgId}:${hostname}`; }
function settingsKey(hostname: string): string { return `site_settings:${hostname}`; }

/**
 * The site's article path prefix, or null when none is set. A stored value
 * that no longer validates reads as unset, so it can never reach SQL.
 */
export async function getArticlePrefix(kv: KVNamespace, hostname: string): Promise<string | null> {
  if (!kv || !hostname) return null;
  const raw = await kv.get(settingsKey(bareHostname(hostname)));
  if (!raw) return null;
  try {
    const prefix = (JSON.parse(raw) as { article_prefix?: unknown })?.article_prefix;
    return isValidArticlePrefix(prefix) ? prefix : null;
  } catch {
    return null;
  }
}

/** Store (or, with null, clear) the site's article prefix. The caller validates it and checks authorization. */
export async function setArticlePrefix(kv: KVNamespace, hostname: string, prefix: string | null): Promise<void> {
  const key = settingsKey(bareHostname(hostname));
  if (prefix === null) await kv.delete(key);
  else await kv.put(key, JSON.stringify({ article_prefix: prefix }));
}

/** Attach each site's article_prefix (omitted when unset) for the dashboard. */
export async function withArticlePrefixes(kv: KVNamespace, sites: OrgSite[]): Promise<SiteWithSettings[]> {
  const prefixes = await Promise.all(sites.map((s) => getArticlePrefix(kv, s.hostname)));
  return sites.map((s, i) => (prefixes[i] ? { ...s, article_prefix: prefixes[i] as string } : s));
}

/** List the verified sites an org can query. Empty array when none. */
export async function listSites(kv: KVNamespace, orgId: string): Promise<OrgSite[]> {
  if (!kv || !orgId) return [];
  const raw = await kv.get(orgKey(orgId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * The sites an org can actually query: bare list entries whose owner key names
 * the org. Legacy `www.` entries and entries whose ownership moved elsewhere
 * are left out, so what the dashboard shows matches what /query allows.
 */
export async function listOwnedSites(kv: KVNamespace, orgId: string): Promise<OrgSite[]> {
  const sites = (await listSites(kv, orgId)).filter((s) => typeof s?.hostname === 'string' && bareHostname(s.hostname) === s.hostname);
  const owners = await Promise.all(sites.map((s) => siteOwner(kv, s.hostname)));
  return sites.filter((_, i) => owners[i] === orgId);
}

/**
 * Every site on the /track allowlist (ALLOWED_ORIGINS plus the KV list) as
 * bare hostnames. This is the site list of an API-key session, which belongs
 * to no organization and may query any site. Loopback origins
 * (http://localhost:4321 and the like) are local development entries, not
 * sites: they are left out and managed in ALLOWED_ORIGINS.
 */
export async function listAllowlistedSites(env: { ALLOWED_ORIGINS?: string; SITE_CONFIG: KVNamespace }): Promise<OrgSite[]> {
  const origins = await fetchAllowedOrigins({ ALLOWED_ORIGINS: env.ALLOWED_ORIGINS || '', SITE_CONFIG: env.SITE_CONFIG });
  const hosts = new Set<string>();
  for (const origin of origins) {
    const host = siteHostnameOfOrigin(origin);
    if (host) hosts.add(host);
  }
  return [...hosts].map((hostname) => ({ hostname, label: hostname }));
}

/**
 * The org that owns a hostname, or null if unclaimed. Reads only the bare
 * owner key; a legacy `site_owner:www.<host>` key grants nothing.
 */
export async function siteOwner(kv: KVNamespace, hostname: string): Promise<string | null> {
  if (!kv || !hostname) return null;
  return kv.get(ownerKey(bareHostname(hostname)));
}

/**
 * Begin (or resume) a claim on a hostname.
 * - Already owned by this org → adds to the org's site list and returns OrgSite[].
 * - Owned by another org → throws SiteConflictError.
 * - Otherwise → returns a PendingClaim with the DNS TXT record to add. The token
 *   is stable across retries so the displayed record doesn't change on reload.
 */
export async function claimSite(
  kv: KVNamespace, orgId: string, hostname: string, label?: string,
): Promise<OrgSite[] | PendingClaim> {
  hostname = bareHostname(hostname);
  const owner = await siteOwner(kv, hostname);
  if (owner && owner !== orgId) throw new SiteConflictError(hostname);
  if (owner === orgId) {
    return grantOwnedSite(kv, orgId, hostname, label);
  }

  let token = await kv.get(claimKey(orgId, hostname));
  if (!token) {
    token = base64urlEncode(randomBytes(18));
    await kv.put(claimKey(orgId, hostname), token, { expirationTtl: CLAIM_TTL_SECS });
  }
  return {
    pending: true,
    hostname,
    verification: { type: 'dns-txt', name: TXT_RECORD_NAME(hostname), value: TXT_PREFIX + token },
  };
}

/**
 * Verify a pending claim by checking the DNS TXT record. On success the org
 * becomes the exclusive owner, the site is added to its list, and the origin is
 * unioned into the global /track CORS allowlist. Returns the updated site list.
 * Throws SiteConflictError (taken), NoClaimError (nothing pending), or
 * VerificationError (TXT record missing/mismatched).
 */
export async function verifySite(
  kv: KVNamespace, orgId: string, hostname: string, label?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OrgSite[]> {
  hostname = bareHostname(hostname);
  const owner = await siteOwner(kv, hostname);
  if (owner && owner !== orgId) throw new SiteConflictError(hostname);
  if (owner === orgId) return grantOwnedSite(kv, orgId, hostname, label);

  const token = await kv.get(claimKey(orgId, hostname));
  if (!token) throw new NoClaimError(hostname);

  // Only the apex record proves control of the site (see the file header).
  const expected = TXT_PREFIX + token;
  if (!(await dnsTxtContains(hostname, expected, fetchImpl))) {
    throw new VerificationError(hostname, TXT_RECORD_NAME(hostname), expected);
  }

  // Re-check ownership right before committing to narrow the claim race.
  const ownerNow = await siteOwner(kv, hostname);
  if (ownerNow && ownerNow !== orgId) throw new SiteConflictError(hostname);
  // A concurrent verify by the same org got there first: the site is already
  // ours, and its settings may already be in use, so keep them.
  if (ownerNow === orgId) {
    await kv.delete(claimKey(orgId, hostname));
    return grantOwnedSite(kv, orgId, hostname, label);
  }

  // A new owner starts without settings, whatever an earlier owner or the
  // X-API-Key path left behind.
  await kv.delete(settingsKey(hostname));
  await kv.put(ownerKey(hostname), orgId);
  await kv.delete(claimKey(orgId, hostname));
  return grantOwnedSite(kv, orgId, hostname, label);
}

/**
 * Remove a site from an org and release its global ownership + any pending
 * claim. Once no org owns the hostname, also releases the /track origins that
 * verifySite granted; otherwise /track keeps accepting (and billing) events
 * for a site no org can query anymore.
 *
 * Throws CorruptAllowedOriginsError before writing anything if the origin
 * list cannot be updated. The org's list entry is written last, so a call
 * that fails halfway can be retried and still releases the origins.
 */
export async function removeSite(kv: KVNamespace, orgId: string, hostname: string): Promise<OrgSite[]> {
  hostname = bareHostname(hostname);
  await assertKvAllowedOriginsWritable(kv);
  const listed = await listSites(kv, orgId);
  const wasListed = listed.some((s) => s.hostname === hostname);
  const owned = (await siteOwner(kv, hostname)) === orgId;
  if (owned) {
    // Settings belong to the owner; whoever claims the hostname next starts
    // clean. Deleted before the owner key, so a retry after a failure in
    // between still sees the org as owner and clears them.
    await kv.delete(settingsKey(hostname));
    await kv.delete(ownerKey(hostname));
  }
  // Release on "no bare owner key left", not on "released in this call", so a
  // retry after a failure releases too. Requiring a stake (owned or listed)
  // keeps an org from revoking origins of a site it never had, such as one
  // added through the X-API-Key API.
  if ((owned || wasListed) && !(await siteOwner(kv, hostname))) {
    await removeKvAllowedOrigins(kv, siteOrigins(hostname));
  }
  const sites = listed.filter((s) => s.hostname !== hostname);
  await kv.put(orgKey(orgId), JSON.stringify(sites));
  await kv.delete(claimKey(orgId, hostname));
  return sites;
}

/** The /track origins a verified site gets: the bare host and its www. form. */
export function siteOrigins(hostname: string): string[] {
  return [`https://${hostname}`, `https://www.${hostname}`];
}

/**
 * Everything an owned site gets: a place in the org's list and both /track
 * origins. Idempotent, so it also completes sites verified by older releases,
 * which granted only `https://<host>`.
 */
async function grantOwnedSite(kv: KVNamespace, orgId: string, hostname: string, label?: string): Promise<OrgSite[]> {
  const sites = await ensureInList(kv, orgId, hostname, label);
  await addKvAllowedOrigins(kv, siteOrigins(hostname));
  return sites;
}

async function ensureInList(kv: KVNamespace, orgId: string, hostname: string, label?: string): Promise<OrgSite[]> {
  const sites = await listSites(kv, orgId);
  if (!sites.some((s) => s.hostname === hostname)) {
    sites.push({ hostname, label: label || hostname });
    await kv.put(orgKey(orgId), JSON.stringify(sites));
  }
  return sites;
}

/** DNS-over-HTTPS TXT lookup at `_flarelytics.<hostname>`; true if any record contains `expected`. */
async function dnsTxtContains(hostname: string, expected: string, fetchImpl: typeof fetch): Promise<boolean> {
  const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(TXT_RECORD_NAME(hostname))}&type=TXT`;
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { accept: 'application/dns-json' } });
  } catch {
    return false;
  }
  if (!res.ok) return false;
  let data: { Answer?: Array<{ data?: string }> };
  try { data = await res.json(); } catch { return false; }
  const answers = data.Answer || [];
  return answers.some((a) => typeof a.data === 'string' && a.data.replace(/"/g, '').includes(expected));
}

export class SiteConflictError extends Error {
  constructor(public hostname: string) { super(`Hostname ${hostname} is owned by another organization`); }
}
export class NoClaimError extends Error {
  constructor(public hostname: string) { super(`No pending claim for ${hostname}`); }
}
export class VerificationError extends Error {
  constructor(public hostname: string, public recordName: string, public recordValue: string) {
    super(`DNS TXT verification failed for ${hostname}`);
  }
}
