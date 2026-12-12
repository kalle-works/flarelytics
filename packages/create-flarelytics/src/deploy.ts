/**
 * The non-interactive half of the CLI: given settings the user confirmed,
 * provision the Cloudflare resources, write the project directory, deploy
 * and verify. Order matters and is tested:
 *
 *   1. KV namespaces exist (reused by title, else created) - their ids go into wrangler.toml
 *   2. worker/index.js, dashboard/ and wrangler.toml are written, plus a
 *      package.json and a .gitignore entry for pending-api-key unless they
 *      already exist
 *   3. a new QUERY_API_KEY is saved to pending-api-key (0600 on POSIX) and
 *      held by the exit guard, only now that the upload is about to start
 *   4. `wrangler deploy --secrets-file` uploads code and missing secrets as one version
 *   5. the secrets file is deleted, whether or not the deploy succeeded
 *   6. deployment.json records the deployed worker version and URL
 *   7. GET /health confirms the worker runs with every binding and secret
 *
 * pending-api-key is deleted by the CLI only after the key has been shown.
 */
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GENERATED_SECRETS, generateSecrets } from './crypto.js';
import {
  type BaseConfig,
  type ProjectSettings,
  DASHBOARD_ASSETS_DIR,
  WORKER_MAIN,
  kvBindings,
  kvNamespaceTitle,
  renderWranglerToml,
} from './wrangler-config.js';
import { type CommandRunner, createKvNamespace, deploy, findKvNamespace } from './wrangler.js';

/** Written next to wrangler.toml after each deploy; read by the next update. */
export const DEPLOYMENT_RECORD = 'deployment.json';
/** A generated QUERY_API_KEY that was sent to Cloudflare but not yet shown to the user. */
export const PENDING_API_KEY = 'pending-api-key';

/** Undefined only when there is no saved key; any other read error is thrown (and the file kept). */
export async function readPendingApiKey(projectDir: string): Promise<string | undefined> {
  try {
    return (await readFile(join(projectDir, PENDING_API_KEY), 'utf-8')).trim() || undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/**
 * Asks the worker whether it accepts `key`: GET /admin/sites with X-API-Key
 * answers 200 for the worker's QUERY_API_KEY and 401 for anything else,
 * without touching Analytics Engine.
 */
export async function checkApiKey(
  url: string,
  key: string,
  fetchImpl: typeof fetch,
): Promise<'accepted' | 'rejected' | 'unknown'> {
  try {
    const response = await fetchImpl(`${url}/admin/sites`, {
      headers: { 'X-API-Key': key },
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (response.ok) return 'accepted';
    if (response.status === 401 || response.status === 403) return 'rejected';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Adds `entry` to the project's .gitignore unless it is already listed. */
async function ensureGitignored(projectDir: string, entry: string): Promise<void> {
  const path = join(projectDir, '.gitignore');
  let existing = '';
  try {
    existing = await readFile(path, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (existing.split(/\r?\n/).some((line) => line.trim() === entry)) return;
  const separator = existing === '' || existing.endsWith('\n') ? '' : '\n';
  await writeFile(path, `${existing}${separator}${entry}\n`, 'utf-8');
}

/** Writes `content` unless the file exists: never overwrites the user's own file. */
async function writeIfMissing(path: string, content: string): Promise<void> {
  try {
    await writeFile(path, content, { encoding: 'utf-8', flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}

export async function clearPendingApiKey(projectDir: string): Promise<void> {
  await rm(join(projectDir, PENDING_API_KEY), { force: true });
}

export interface DeploymentRecord {
  workerVersion: string;
  url?: string;
}

/** Every secret the worker reads. OIDC_CLIENT_SECRET is left out: self-hosted installs use the API key. */
export const REQUIRED_SECRETS = [...GENERATED_SECRETS, 'CF_API_TOKEN', 'CF_ACCOUNT_ID'] as const;

/**
 * The secrets to upload: the required ones the worker does not have yet.
 * Existing secrets are never replaced, so re-running keeps the user's API key.
 */
export function secretsToUpload(
  existing: readonly string[],
  input: { accountId: string; apiToken?: string; skip?: readonly string[] },
  generate: typeof generateSecrets = generateSecrets,
): Record<string, string> {
  const missing = REQUIRED_SECRETS.filter((name) => !existing.includes(name) && !input.skip?.includes(name));
  if (missing.length === 0) return {};
  const generated = generate();
  const secrets: Record<string, string> = {};
  for (const name of missing) {
    if (name === 'CF_ACCOUNT_ID') secrets[name] = input.accountId;
    else if (name === 'CF_API_TOKEN') {
      if (!input.apiToken) throw new Error('CF_API_TOKEN is not set on the worker and no token was given');
      secrets[name] = input.apiToken;
    } else secrets[name] = generated[name];
  }
  return secrets;
}

export interface HealthResult {
  ok: boolean;
  status: number;
  body: string;
  /** The worker version /health reports, when the body has one. */
  version?: string;
}

function healthVersion(body: string): string | undefined {
  try {
    const version = (JSON.parse(body) as { version?: unknown }).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

export async function checkHealth(
  url: string,
  fetchImpl: typeof fetch,
  sleep: (ms: number) => Promise<void>,
  attempts = 6,
): Promise<HealthResult> {
  let last: HealthResult = { ok: false, status: 0, body: '' };
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(Math.min(2_000 * i, 8_000));
    try {
      const response = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(10_000) });
      const body = await response.text();
      last = { ok: response.status === 200, status: response.status, body, version: healthVersion(body) };
      // 503 means the worker runs but reports a missing binding or secret: retrying will not fix it.
      if (last.ok || response.status === 503) return last;
    } catch (err) {
      last = { ok: false, status: 0, body: (err as Error).message };
    }
  }
  return last;
}

export interface DeployDeps {
  run: CommandRunner;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  /** Path of the prebuilt worker bundle (dist/worker/index.js). */
  workerBundle: string;
  /** Version of that bundle, recorded in deployment.json. */
  workerVersion: string;
  /** Directory of the prebuilt same-origin dashboard (dist/dashboard/). */
  dashboardAssets: string;
  /** Deletes the secrets file and shows a held API key however the process ends. */
  guard: {
    trackSecretsDir(dir: string): void;
    releaseSecretsDir(dir: string): void;
    holdApiKey(key: string, file: string): void;
    keyDeployed(): void;
  };
  onStep?: (message: string) => void;
}

export interface DeployInput {
  projectDir: string;
  base: BaseConfig;
  /** kvNamespaceIds may be partial: missing bindings are looked up or created. */
  settings: ProjectSettings;
  secrets: Record<string, string>;
}

export interface DeployResult {
  settings: ProjectSettings;
  url?: string;
  health?: HealthResult;
}

export async function runDeploy(input: DeployInput, deps: DeployDeps): Promise<DeployResult> {
  const { projectDir, base } = input;
  const { accountId, workerName } = input.settings;
  const step = deps.onStep ?? (() => {});

  // 1. KV namespaces
  const kvNamespaceIds = { ...input.settings.kvNamespaceIds };
  for (const binding of kvBindings(base)) {
    if (kvNamespaceIds[binding]) continue;
    const title = kvNamespaceTitle(workerName, binding);
    const existing = await findKvNamespace(deps.run, accountId, title);
    if (existing) {
      step(`Reusing KV namespace ${title}`);
      kvNamespaceIds[binding] = existing;
    } else {
      kvNamespaceIds[binding] = await createKvNamespace(deps.run, accountId, title);
      step(`Created KV namespace ${title}`);
    }
  }
  const settings = { ...input.settings, kvNamespaceIds };

  // 2. Project files
  const mainPath = join(projectDir, WORKER_MAIN);
  await mkdir(dirname(mainPath), { recursive: true });
  await copyFile(deps.workerBundle, mainPath);
  // Replaced, not merged: asset file names carry content hashes, so files
  // of an older dashboard would otherwise pile up and be uploaded forever.
  const dashboardPath = join(projectDir, DASHBOARD_ASSETS_DIR);
  await rm(dashboardPath, { recursive: true, force: true });
  await cp(deps.dashboardAssets, dashboardPath, { recursive: true });
  await writeFile(join(projectDir, 'wrangler.toml'), renderWranglerToml(base, settings), 'utf-8');
  // Marks the project root for npm, so `npm exec` here never resolves
  // against a package.json or node_modules in a parent directory.
  await writeIfMissing(
    join(projectDir, 'package.json'),
    `${JSON.stringify({ name: workerName, private: true, description: 'Flarelytics deployment generated by create-flarelytics' }, null, 2)}\n`,
  );
  await ensureGitignored(projectDir, PENDING_API_KEY);
  step(`Wrote ${join(projectDir, 'wrangler.toml')}, ${mainPath} and ${dashboardPath}`);

  // 3-5. Deploy with secrets, then remove the secrets file. It lives in a
  // private temp directory (0700, file 0600), never in the project directory.
  const configPath = join(projectDir, 'wrangler.toml');
  let url: string | undefined;
  if (Object.keys(input.secrets).length > 0) {
    const secretsDir = await mkdtemp(join(tmpdir(), 'flarelytics-secrets-'));
    deps.guard.trackSecretsDir(secretsDir);
    const secretsFile = join(secretsDir, 'secrets.json');
    try {
      await writeFile(secretsFile, JSON.stringify(input.secrets), { encoding: 'utf-8', mode: 0o600 });
      const apiKey = input.secrets.QUERY_API_KEY;
      if (apiKey) {
        const pendingFile = join(projectDir, PENDING_API_KEY);
        await writeFile(pendingFile, `${apiKey}\n`, { encoding: 'utf-8', mode: 0o600 });
        deps.guard.holdApiKey(apiKey, pendingFile);
      }
      ({ url } = await deploy(deps.run, configPath, accountId, secretsFile));
      deps.guard.keyDeployed();
    } finally {
      deps.guard.releaseSecretsDir(secretsDir);
    }
  } else {
    ({ url } = await deploy(deps.run, configPath, accountId));
  }
  step(`Deployed ${workerName}${url ? ` to ${url}` : ''}`);

  // 6. Deployment record
  const record: DeploymentRecord = { workerVersion: deps.workerVersion, ...(url ? { url } : {}) };
  await writeFile(join(projectDir, DEPLOYMENT_RECORD), `${JSON.stringify(record, null, 2)}\n`, 'utf-8');

  // 7. Health
  const health = url ? await checkHealth(url, deps.fetch, deps.sleep) : undefined;
  return { settings, url, health };
}
