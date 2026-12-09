/**
 * Pure planning logic for migrate-www-ownership.mjs: given the relevant
 * SITE_CONFIG keys and values, decide which writes resolve the ownership data
 * older releases stored under the `www.` form. No I/O here, so it can be
 * tested over a fake listing.
 *
 * Only bare keys grant anything at runtime (src/auth/sites-store.ts). The plan:
 * - `site_owner:www.<h>` with no `site_owner:<h>`: the holder never proved the
 *   apex. Delete the www. key and list entry; the org must claim <h> again,
 *   unless the operator passes `--grant <h>=<org>` after checking by hand.
 * - `site_owner:www.<h>` and `site_owner:<h>` held by different orgs (split):
 *   delete the www. key and list entry; the bare owner keeps the site.
 * - both held by the same org: delete the www. key, dedupe the list to <h>.
 * - `site_claim:<org>:www.<h>`: stale pending claim, delete.
 */

const OWNER_PREFIX = 'site_owner:';
const CLAIM_PREFIX = 'site_claim:';
const ALLOWED_ORIGINS_KEY = 'allowed_origins';
const ORG_LIST = /^org:(.+):sites$/;

/** Same normalization as src/hostname.ts bareHostname. Keep the two in step. */
export function bareHostname(host) {
  return host.toLowerCase().replace(/^(www\.)+/, '');
}

/**
 * @param {Record<string, string>} entries  every `site_owner:*`, `site_claim:*`,
 *   `org:*:sites` key with its value, plus `allowed_origins` if present
 * @param {Record<string, string>} grants   bare host → orgId the operator confirmed by hand
 * @returns {{
 *   sites: Array<{ host: string, kind: 'split' | 'same-org' | 'needs-reverification' | 'granted', bareOwner: string | null, grantedTo: string | null, wwwOwners: Array<{ key: string, org: string }> }>,
 *   lists: Array<{ key: string, changes: string[] }>,
 *   staleClaims: string[],
 *   actions: Array<{ op: 'put', key: string, value: string } | { op: 'delete', key: string }>,
 *   errors: string[],
 * }}
 */
export function planWwwOwnershipMigration(entries, grants = {}) {
  const errors = [];
  const puts = [];
  const deletes = [];

  // 1. Owner keys stored under a non-bare form, grouped by bare host.
  const legacyOwners = new Map();
  for (const [key, org] of Object.entries(entries)) {
    if (!key.startsWith(OWNER_PREFIX)) continue;
    const host = key.slice(OWNER_PREFIX.length);
    const bare = bareHostname(host);
    if (bare === host) continue;
    if (!legacyOwners.has(bare)) legacyOwners.set(bare, []);
    legacyOwners.get(bare).push({ key, org });
  }

  const sites = [];
  const owners = new Map(); // bare host → owner after the migration
  const grantedHosts = [];
  for (const bare of [...legacyOwners.keys()].sort()) {
    const wwwOwners = legacyOwners.get(bare);
    const bareOwner = entries[OWNER_PREFIX + bare] ?? null;
    let kind;
    if (bareOwner) {
      kind = wwwOwners.every((o) => o.org === bareOwner) ? 'same-org' : 'split';
      owners.set(bare, bareOwner);
    } else if (grants[bare] !== undefined) {
      if (!wwwOwners.some((o) => o.org === grants[bare])) {
        errors.push(`--grant ${bare}=${grants[bare]}: no www. owner key for ${bare} names that org (found: ${wwwOwners.map((o) => o.org).join(', ')})`);
        continue;
      }
      kind = 'granted';
      owners.set(bare, grants[bare]);
      grantedHosts.push(bare);
      puts.push({ op: 'put', key: OWNER_PREFIX + bare, value: grants[bare] });
    } else {
      kind = 'needs-reverification';
    }
    for (const { key } of wwwOwners) deletes.push({ op: 'delete', key });
    sites.push({ host: bare, kind, bareOwner, grantedTo: kind === 'granted' ? grants[bare] : null, wwwOwners });
  }

  for (const host of Object.keys(grants)) {
    if (!legacyOwners.has(host) || entries[OWNER_PREFIX + host]) {
      errors.push(`--grant ${host}=${grants[host]}: ${host} is not a www.-only owner, so there is nothing to grant`);
    }
  }

  // 2. Org site lists: keep bare entries, turn a non-bare entry into the bare
  //    host when the org owns it after the migration, drop it otherwise.
  const ownerOf = (bare) => owners.get(bare) ?? entries[OWNER_PREFIX + bare] ?? null;
  const lists = [];
  for (const key of Object.keys(entries).sort()) {
    const match = ORG_LIST.exec(key);
    if (!match) continue;
    const orgId = match[1];
    let list;
    try {
      list = JSON.parse(entries[key]);
    } catch {
      errors.push(`${key} is not valid JSON; fix it by hand`);
      continue;
    }
    if (!Array.isArray(list)) {
      errors.push(`${key} is not a JSON array; fix it by hand`);
      continue;
    }
    const next = [];
    const changes = [];
    const listed = (host) => next.some((s) => s.hostname === host);
    // Bare entries first, so a www. entry is recognised as a duplicate.
    for (const site of list) {
      if (typeof site?.hostname === 'string' && bareHostname(site.hostname) === site.hostname && !listed(site.hostname)) next.push(site);
    }
    for (const site of list) {
      if (typeof site?.hostname !== 'string' || bareHostname(site.hostname) === site.hostname) continue;
      const bare = bareHostname(site.hostname);
      if (ownerOf(bare) !== orgId) {
        changes.push(`drop ${site.hostname} (org does not own ${bare})`);
      } else if (listed(bare)) {
        changes.push(`drop ${site.hostname} (${bare} already listed)`);
      } else {
        const label = !site.label || site.label === site.hostname ? bare : site.label;
        next.push({ hostname: bare, label });
        changes.push(`${site.hostname} -> ${bare}`);
      }
    }
    // A granted host the org did not list yet still has to show up for it.
    for (const host of grantedHosts) {
      if (owners.get(host) === orgId && !listed(host)) {
        next.push({ hostname: host, label: host });
        changes.push(`add ${host} (granted)`);
      }
    }
    if (changes.length > 0) {
      lists.push({ key, changes });
      puts.push({ op: 'put', key, value: JSON.stringify(next) });
    }
  }

  // 3. Granted hosts get both /track origins, as a fresh verification would.
  if (grantedHosts.length > 0) {
    let origins = [];
    let originsOk = true;
    if (entries[ALLOWED_ORIGINS_KEY] !== undefined) {
      try {
        origins = JSON.parse(entries[ALLOWED_ORIGINS_KEY]);
        if (!Array.isArray(origins) || !origins.every((o) => typeof o === 'string')) throw new Error();
      } catch {
        originsOk = false;
        errors.push(`${ALLOWED_ORIGINS_KEY} is not a JSON array of strings; fix it before granting`);
      }
    }
    if (originsOk) {
      const wanted = grantedHosts.flatMap((h) => [`https://${h}`, `https://www.${h}`]);
      const merged = [...origins, ...wanted.filter((o) => !origins.includes(o))];
      if (merged.length !== origins.length) puts.push({ op: 'put', key: ALLOWED_ORIGINS_KEY, value: JSON.stringify(merged) });
    }
  }

  // 4. Pending claims under a non-bare host can never be verified any more.
  const staleClaims = [];
  for (const key of Object.keys(entries).sort()) {
    if (!key.startsWith(CLAIM_PREFIX)) continue;
    const host = key.slice(key.lastIndexOf(':') + 1);
    if (bareHostname(host) !== host) {
      staleClaims.push(key);
      deletes.push({ op: 'delete', key });
    }
  }

  // Writes before deletes: a granted bare key exists before its www. key goes.
  return { sites, lists, staleClaims, actions: [...puts, ...deletes], errors };
}

/** Human-readable report of a plan. */
export function formatPlan(plan, { apply, namespace, counts }) {
  const lines = [];
  lines.push(`www. ownership migration: ${apply ? 'APPLY' : 'DRY RUN (nothing is written; re-run with --apply)'}`);
  lines.push(`namespace: ${namespace}`);
  lines.push(`read: ${counts.owners} owner keys, ${counts.lists} org site lists, ${counts.claims} claim keys`);
  lines.push('');
  lines.push('Sites:');
  if (plan.sites.length === 0) lines.push('  (no www. owner keys)');
  for (const s of plan.sites) {
    const www = s.wwwOwners.map((o) => `${o.key}=${o.org}`).join(', ');
    if (s.kind === 'split') lines.push(`  ${s.host}  split: site_owner:${s.host}=${s.bareOwner} keeps the site; removing ${www}`);
    if (s.kind === 'same-org') lines.push(`  ${s.host}  same org ${s.bareOwner} holds both forms; removing ${www}`);
    if (s.kind === 'granted') lines.push(`  ${s.host}  granted by --grant: writing site_owner:${s.host}=${s.grantedTo}; removing ${www}`);
    if (s.kind === 'needs-reverification') lines.push(`  ${s.host}  NEEDS RE-VERIFICATION AT THE APEX: only ${www}; removing it. The org claims ${s.host} again, or re-run with --grant ${s.host}=<org> after checking ownership by hand`);
  }
  lines.push('');
  lines.push('Org site lists:');
  if (plan.lists.length === 0) lines.push('  (no changes)');
  for (const l of plan.lists) lines.push(`  ${l.key}: ${l.changes.join('; ')}`);
  lines.push('');
  lines.push('Stale www. claims:');
  if (plan.staleClaims.length === 0) lines.push('  (none)');
  for (const k of plan.staleClaims) lines.push(`  ${k}`);
  lines.push('');
  lines.push(`Writes (${plan.actions.length}):`);
  if (plan.actions.length === 0) lines.push('  (nothing to do)');
  for (const a of plan.actions) lines.push(a.op === 'put' ? `  put    ${a.key} = ${a.value}` : `  delete ${a.key}`);
  if (plan.errors.length > 0) {
    lines.push('');
    lines.push('Errors (nothing is written while any remain):');
    for (const e of plan.errors) lines.push(`  ${e}`);
  }
  return lines.join('\n');
}
