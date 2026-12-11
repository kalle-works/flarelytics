/**
 * The non-interactive half of the CLI: given settings the user confirmed,
 * provision the Cloudflare resources, write the project directory, deploy
 * and verify. Order matters and is tested:
 *
 *   1. KV namespaces exist (reused by title, else created) - their ids go into wrangler.toml
 *   2. worker/index.js and wrangler.toml are written
 *   3. `wrangler deploy --secrets-file` uploads code and missing secrets as one version
 *   4. the secrets file is deleted, whether or not the deploy succeeded
 *   5. deployment.json records the deployed worker version and URL
 *   6. GET /health confirms the worker runs with every binding and secret
 */
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GENERATED_SECRETS, generateSecrets } from './crypto.js';
import {
  type BaseConfig,
  type ProjectSettings,
  WORKER_MAIN,
  kvBindings,
  kvNamespaceTitle,
  renderWranglerToml,
} from './wrangler-config.js';
import { type CommandRunner, createKvNamespace, deploy, findKvNamespace } from './wrangler.js';

/** Written next to wrangler.toml after each deploy; read by the next update. */
export const DEPLOYMENT_RECORD = 'deployment.json';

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
  /** Deletes the secrets file even if the process is killed mid-deploy. */
  guard?: { trackSecretsDir(dir: string): void; releaseSecretsDir(dir: string): void };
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
  await writeFile(join(projectDir, 'wrangler.toml'), renderWranglerToml(base, settings), 'utf-8');
  step(`Wrote ${join(projectDir, 'wrangler.toml')} and ${mainPath}`);

  // 3-4. Deploy with secrets, then remove the secrets file. It lives in a
  // private temp directory (0700, file 0600), never in the project directory.
  const configPath = join(projectDir, 'wrangler.toml');
  let url: string | undefined;
  if (Object.keys(input.secrets).length > 0) {
    const secretsDir = await mkdtemp(join(tmpdir(), 'flarelytics-secrets-'));
    deps.guard?.trackSecretsDir(secretsDir);
    const secretsFile = join(secretsDir, 'secrets.json');
    try {
      await writeFile(secretsFile, JSON.stringify(input.secrets), { encoding: 'utf-8', mode: 0o600 });
      ({ url } = await deploy(deps.run, configPath, accountId, secretsFile));
    } finally {
      if (deps.guard) deps.guard.releaseSecretsDir(secretsDir);
      else rmSync(secretsDir, { recursive: true, force: true });
    }
  } else {
    ({ url } = await deploy(deps.run, configPath, accountId));
  }
  step(`Deployed ${workerName}${url ? ` to ${url}` : ''}`);

  // 5. Deployment record
  const record: DeploymentRecord = { workerVersion: deps.workerVersion, ...(url ? { url } : {}) };
  await writeFile(join(projectDir, DEPLOYMENT_RECORD), `${JSON.stringify(record, null, 2)}\n`, 'utf-8');

  // 6. Health
  const health = url ? await checkHealth(url, deps.fetch, deps.sleep) : undefined;
  return { settings, url, health };
}
