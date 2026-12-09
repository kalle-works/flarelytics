#!/usr/bin/env node
/**
 * One-time SITE_CONFIG KV migration: resolve site ownership that older
 * releases stored under the `www.` form. Since the bare-host ownership change
 * the worker reads only `site_owner:<bare host>` and bare entries in
 * `org:<id>:sites`; `www.` keys grant nothing. This script removes them so
 * the data matches, and reports every site whose holder never proved the apex.
 *
 * Run at rollout, before or right after deploying the bare-host ownership
 * change. From packages/worker:
 *
 *   # 1. Read-only dry run (the default): lists the keys and prints the plan.
 *   node scripts/migrate-www-ownership.mjs
 *
 *   # 2. Optional: keep a www.-only site with its org after confirming by hand
 *   #    that the org controls the apex (repeatable).
 *   node scripts/migrate-www-ownership.mjs --grant example.com=<orgId>
 *
 *   # 3. Perform the plan printed by the same arguments.
 *   node scripts/migrate-www-ownership.mjs [--grant ...] --apply
 *
 * Options:
 *   --binding <name>        KV binding in wrangler.toml (default SITE_CONFIG)
 *   --namespace-id <id>     KV namespace id instead of a binding
 *   --config <path>         wrangler config file (default: wrangler.toml here)
 *   --env <name>            wrangler environment
 *   --local                 use local dev storage instead of the remote namespace
 *   --grant <host>=<orgId>  see above; host must be a www.-only owner of that org
 *   --apply                 write the plan; without it nothing is written
 *
 * What it does per site (see scripts/www-ownership-plan.mjs):
 *   www.-only owner     needs re-verification at the apex: the www. owner key
 *                       and list entry are deleted. Never renamed to the bare
 *                       key, which would grant the apex without proof.
 *   split (bare + www.  the www. key and list entry are deleted; the bare owner
 *   by different orgs)  keeps the site.
 *   same org holds both the www. key is deleted and the list deduped to bare.
 *   site_claim:*:www.*  deleted (such a claim can no longer be verified).
 *
 * It calls `npx wrangler kv key ...`, so wrangler must be logged in to the
 * account that owns the namespace. Any error stops it before the first write.
 */

import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planWwwOwnershipMigration, formatPlan, bareHostname } from './www-ownership-plan.mjs';

const WORKER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const opts = { binding: 'SITE_CONFIG', namespaceId: null, config: null, env: null, local: false, apply: false, grants: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${arg} needs a value`);
      return v;
    };
    if (arg === '--binding') opts.binding = value();
    else if (arg === '--namespace-id') opts.namespaceId = value();
    else if (arg === '--config') opts.config = value();
    else if (arg === '--env') opts.env = value();
    else if (arg === '--local') opts.local = true;
    else if (arg === '--apply') opts.apply = true;
    else if (arg === '--grant') {
      const [host, orgId] = value().split('=');
      if (!host || !orgId) throw new Error('--grant takes <host>=<orgId>');
      opts.grants[bareHostname(host)] = orgId;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return opts;
}

function wranglerArgs(opts) {
  const args = opts.namespaceId ? ['--namespace-id', opts.namespaceId] : ['--binding', opts.binding];
  if (opts.config) args.push('--config', opts.config);
  if (opts.env) args.push('--env', opts.env);
  args.push(opts.local ? '--local' : '--remote');
  return args;
}

function wrangler(opts, args) {
  const res = spawnSync('npx', ['wrangler', 'kv', 'key', ...args, ...wranglerArgs(opts)], {
    cwd: WORKER_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`wrangler kv key ${args[0]} ${args[1] ?? ''} failed (exit ${res.status}):\n${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function listKeys(opts, prefix) {
  const out = wrangler(opts, ['list', '--prefix', prefix]);
  const start = out.indexOf('[');
  if (start < 0) throw new Error(`unexpected wrangler kv key list output:\n${out}`);
  return JSON.parse(out.slice(start)).map((k) => k.name);
}

function getValue(opts, key) {
  // wrangler prints the value followed by a newline.
  return wrangler(opts, ['get', key, '--text']).replace(/\n$/, '');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/migrate-www-ownership.mjs [--binding SITE_CONFIG | --namespace-id <id>] [--config <path>] [--env <name>] [--local] [--grant <host>=<orgId>]... [--apply]');
    return 0;
  }
  const namespace = `${opts.namespaceId ? `id ${opts.namespaceId}` : `binding ${opts.binding}`}${opts.env ? ` (env ${opts.env})` : ''}, ${opts.local ? 'local' : 'remote'}`;

  const ownerKeys = listKeys(opts, 'site_owner:');
  const listKeysFound = listKeys(opts, 'org:').filter((k) => /^org:.+:sites$/.test(k));
  const claimKeys = listKeys(opts, 'site_claim:');
  const hasOrigins = listKeys(opts, 'allowed_origins').includes('allowed_origins');

  // Claim keys are judged by name alone; everything else needs its value.
  const entries = {};
  for (const key of ownerKeys) entries[key] = getValue(opts, key);
  for (const key of listKeysFound) entries[key] = getValue(opts, key);
  for (const key of claimKeys) entries[key] = '';
  if (hasOrigins && Object.keys(opts.grants).length > 0) entries.allowed_origins = getValue(opts, 'allowed_origins');

  const plan = planWwwOwnershipMigration(entries, opts.grants);
  console.log(formatPlan(plan, {
    apply: opts.apply, namespace,
    counts: { owners: ownerKeys.length, lists: listKeysFound.length, claims: claimKeys.length },
  }));
  if (plan.errors.length > 0) return 1;
  if (!opts.apply || plan.actions.length === 0) return 0;

  for (const action of plan.actions) {
    if (action.op === 'put') wrangler(opts, ['put', action.key, action.value]);
    else wrangler(opts, ['delete', action.key]);
    console.log(`done: ${action.op} ${action.key}`);
  }
  console.log(`\nApplied ${plan.actions.length} writes.`);
  return 0;
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`migrate-www-ownership: ${err.message}`);
  process.exitCode = 1;
}
