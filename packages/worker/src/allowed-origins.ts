/**
 * The /track CORS allowlist. Single owner of the `allowed_origins` KV key and
 * of the `ALLOWED_ORIGINS` env var: every reader and writer goes through here.
 *
 * Effective allowlist = env `ALLOWED_ORIGINS` ∪ KV `allowed_origins`.
 *  - The env list is deploy-time config. The API never writes or removes it.
 *  - The KV list holds only origins added at runtime: via the legacy
 *    X-API-Key `/admin/sites` endpoint, or by a DNS-verified site claim.
 */
import type { Env } from './env';

export const ALLOWED_ORIGINS_KV_KEY = 'allowed_origins';

/** Origins configured in the `ALLOWED_ORIGINS` env var (comma-separated). */
export function envAllowedOrigins(env: Pick<Env, 'ALLOWED_ORIGINS'>): string[] {
  return env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean) : [];
}

/**
 * Origins stored in KV. A missing, corrupt or non-array value reads as empty,
 * so a bad key degrades to the env list instead of failing every /track.
 */
export async function readKvAllowedOrigins(kv: KVNamespace | undefined): Promise<string[]> {
  if (!kv) return [];
  const raw = await kv.get(ALLOWED_ORIGINS_KV_KEY);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.log(`[allowed-origins] KV key "${ALLOWED_ORIGINS_KV_KEY}" is not valid JSON; ignoring it`);
    return [];
  }
  if (!Array.isArray(parsed)) {
    console.log(`[allowed-origins] KV key "${ALLOWED_ORIGINS_KV_KEY}" is not a JSON array; ignoring it`);
    return [];
  }
  return parsed.filter((o): o is string => typeof o === 'string');
}

/** The effective /track allowlist: env origins plus KV origins, deduplicated. */
export async function fetchAllowedOrigins(env: Pick<Env, 'ALLOWED_ORIGINS' | 'SITE_CONFIG'>): Promise<string[]> {
  const kvOrigins = await readKvAllowedOrigins(env.SITE_CONFIG);
  return [...new Set([...envAllowedOrigins(env), ...kvOrigins])];
}

/** Add origins to the KV list. Writes only when something changed. */
export async function addKvAllowedOrigins(kv: KVNamespace, origins: string[]): Promise<string[]> {
  const current = await readKvAllowedOrigins(kv);
  const missing = origins.filter((o) => !current.includes(o));
  if (missing.length === 0) return current;
  const next = [...current, ...missing];
  await kv.put(ALLOWED_ORIGINS_KV_KEY, JSON.stringify(next));
  return next;
}

/** Remove origins from the KV list. Env origins are untouched. Writes only when something changed. */
export async function removeKvAllowedOrigins(kv: KVNamespace, origins: string[]): Promise<string[]> {
  const current = await readKvAllowedOrigins(kv);
  const next = current.filter((o) => !origins.includes(o));
  if (next.length === current.length) return current;
  await kv.put(ALLOWED_ORIGINS_KV_KEY, JSON.stringify(next));
  return next;
}
