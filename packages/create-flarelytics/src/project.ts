/** The project directory: what is in it, and what it says about the last deploy. */
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DEPLOYMENT_RECORD, type DeploymentRecord } from './deploy.js';
import { type BaseConfig, type ProjectSettings, readProjectSettings } from './wrangler-config.js';

export type ProjectState =
  | { kind: 'new' }
  | { kind: 'update'; settings: ProjectSettings; record: DeploymentRecord | null }
  | { kind: 'refused'; reason: string };

/**
 * New when the directory is missing or empty; update when it holds a
 * wrangler.toml this CLI generated. Anything else is refused, so the CLI
 * never overwrites a user's own wrangler project.
 */
export async function inspectProjectDir(dir: string, base: BaseConfig): Promise<ProjectState> {
  if (!existsSync(dir)) return { kind: 'new' };
  const entries = await readdir(dir);
  if (entries.length === 0) return { kind: 'new' };

  const refused = {
    kind: 'refused' as const,
    reason: `${dir} is not empty and was not created by create-flarelytics. Pick a new or empty directory.`,
  };
  if (!entries.includes('wrangler.toml')) return refused;
  const settings = readProjectSettings(await readFile(join(dir, 'wrangler.toml'), 'utf-8'), base);
  if (!settings) return refused;
  if (!settings.ok) return { kind: 'refused', reason: `${join(dir, 'wrangler.toml')}: ${settings.error}` };
  return { kind: 'update', settings: settings.value, record: await readDeploymentRecord(dir) };
}

async function readDeploymentRecord(dir: string): Promise<DeploymentRecord | null> {
  try {
    const raw = JSON.parse(await readFile(join(dir, DEPLOYMENT_RECORD), 'utf-8')) as Partial<DeploymentRecord>;
    if (typeof raw.workerVersion !== 'string') return null;
    return { workerVersion: raw.workerVersion, ...(typeof raw.url === 'string' ? { url: raw.url } : {}) };
  } catch {
    return null;
  }
}

/**
 * The worker version running now: what its /health reports at the recorded
 * URL, else what the last deploy recorded. Undefined when neither is known.
 */
export async function deployedWorkerVersion(
  record: DeploymentRecord | null,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  if (!record) return undefined;
  if (record.url) {
    try {
      const response = await fetchImpl(`${record.url}/health`, { signal: AbortSignal.timeout(5_000) });
      const version = ((await response.json()) as { version?: unknown }).version;
      if (typeof version === 'string') return version;
    } catch {
      // Unreachable or not JSON: fall back to the record.
    }
  }
  return record.workerVersion;
}

/**
 * Compares x.y.z versions numerically; a pre-release suffix is ignored.
 * Negative when a < b, 0 when equal, positive when a > b.
 */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
