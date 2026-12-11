import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED_SECRETS, runDeploy, secretsToUpload, type DeployInput } from '../src/deploy.js';
import { parseBaseConfig } from '../src/wrangler-config.js';
import type { CommandResult, CommandRunner, RunOptions } from '../src/wrangler.js';

const base = parseBaseConfig(
  readFileSync(fileURLToPath(new URL('../../worker/wrangler.toml.example', import.meta.url)), 'utf-8'),
);
const ACCOUNT = 'abcdef0123456789abcdef0123456789';
const KV_ID = 'fedcba9876543210fedcba9876543210';
const URL_ = 'https://my-analytics.example.workers.dev';

interface Call {
  args: string[];
  options?: RunOptions;
  /** What the project directory and secrets file held when wrangler ran. */
  toml?: string;
  bundle?: string;
  secretsFile?: string;
  secrets?: Record<string, string>;
}

const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });

/** Stands in for `npx wrangler`: records each call plus the files wrangler would see. */
function fakeWrangler(projectDir: string, responses: { kvList?: string; deploy?: CommandResult } = {}) {
  const calls: Call[] = [];
  const run: CommandRunner = async (args, options) => {
    const call: Call = { args, options };
    calls.push(call);
    const key = args.slice(0, 3).join(' ');
    if (key === 'kv namespace list') return ok(responses.kvList ?? '[]');
    if (key === 'kv namespace create') {
      return ok(`Creating namespace with title "${args[3]}"\n[[kv_namespaces]]\nbinding = "x"\nid = "${KV_ID}"\n`);
    }
    if (args[0] === 'deploy') {
      const tomlPath = join(projectDir, 'wrangler.toml');
      call.toml = existsSync(tomlPath) ? readFileSync(tomlPath, 'utf-8') : undefined;
      const bundlePath = join(projectDir, 'worker/index.js');
      call.bundle = existsSync(bundlePath) ? readFileSync(bundlePath, 'utf-8') : undefined;
      const i = args.indexOf('--secrets-file');
      if (i !== -1) {
        call.secretsFile = args[i + 1];
        call.secrets = JSON.parse(readFileSync(args[i + 1], 'utf-8'));
      }
      return responses.deploy ?? ok(`Uploaded my-analytics\nDeployed my-analytics triggers\n  ${URL_}\n`);
    }
    throw new Error(`unexpected wrangler call: ${args.join(' ')}`);
  };
  return { run, calls };
}

describe('runDeploy', () => {
  let dir: string;
  let projectDir: string;
  let workerBundle: string;
  let fetched: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cli-deploy-'));
    projectDir = join(dir, 'project');
    workerBundle = join(dir, 'bundle.js');
    writeFileSync(workerBundle, 'export default { fetch() {} };');
    fetched = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const deps = (run: CommandRunner) => ({
    run,
    fetch: (async (url: string) => {
      fetched.push(url);
      return new Response('{"status":"healthy"}', { status: 200 });
    }) as unknown as typeof fetch,
    sleep: async () => {},
    workerBundle,
  });

  const input = (overrides: Partial<DeployInput> = {}): DeployInput => ({
    projectDir,
    base,
    settings: {
      workerName: 'my-analytics',
      accountId: ACCOUNT,
      datasetName: 'my_site',
      allowedOrigins: ['https://mysite.com'],
      kvNamespaceIds: {},
    },
    secrets: { QUERY_API_KEY: 'k', CF_API_TOKEN: 't' },
    ...overrides,
  });

  it('creates KV, writes the project, then deploys code and secrets together and checks /health', async () => {
    const { run, calls } = fakeWrangler(projectDir);
    const result = await runDeploy(input(), deps(run));

    expect(calls.map((c) => c.args.slice(0, 3).join(' '))).toEqual([
      'kv namespace list',
      'kv namespace create',
      'deploy --secrets-file ' + calls[2].secretsFile,
    ]);
    // Same title setup.sh looks up, so either path can re-run after the other.
    expect(calls[1].args[3]).toBe('my-analytics-SITE_CONFIG');
    for (const call of calls) expect(call.options?.accountId).toBe(ACCOUNT);

    const deployCall = calls[2];
    expect(deployCall.options?.cwd).toBe(projectDir);
    expect(deployCall.toml).toContain(`id = "${KV_ID}"`);
    expect(deployCall.bundle).toBe('export default { fetch() {} };');
    expect(deployCall.secrets).toEqual({ QUERY_API_KEY: 'k', CF_API_TOKEN: 't' });
    // Secrets never stay on disk after the deploy.
    expect(existsSync(deployCall.secretsFile!)).toBe(false);

    expect(fetched).toEqual([`${URL_}/health`]);
    expect(result).toMatchObject({ url: URL_, health: { ok: true }, settings: { kvNamespaceIds: { SITE_CONFIG: KV_ID } } });
  });

  it('reuses a KV namespace with the expected title instead of creating a second one', async () => {
    const { run, calls } = fakeWrangler(projectDir, {
      kvList: JSON.stringify([{ id: '11111111111111111111111111111111', title: 'my-analytics-SITE_CONFIG' }]),
    });
    await runDeploy(input(), deps(run));

    expect(calls.map((c) => c.args[0] + ' ' + c.args[1] + ' ' + c.args[2])).not.toContain('kv namespace create');
    expect(calls.at(-1)!.toml).toContain('id = "11111111111111111111111111111111"');
  });

  it('deletes the secrets file when the deploy fails', async () => {
    const { run, calls } = fakeWrangler(projectDir, { deploy: { code: 1, stdout: '', stderr: 'boom' } });
    await expect(runDeploy(input(), deps(run))).rejects.toThrow(/Deploy failed[\s\S]*boom/);
    expect(existsSync(calls.at(-1)!.secretsFile!)).toBe(false);
    expect(fetched).toEqual([]);
  });

  it('on update, keeps the recorded KV id and deploys without touching secrets', async () => {
    const { run, calls } = fakeWrangler(projectDir);
    await runDeploy(
      input({ secrets: {}, settings: { ...input().settings, kvNamespaceIds: { SITE_CONFIG: KV_ID } } }),
      deps(run),
    );
    expect(calls.map((c) => c.args)).toEqual([['deploy']]);
  });
});

describe('secretsToUpload', () => {
  const generate = () => ({ QUERY_API_KEY: 'new-key', VISITOR_SALT: 'new-salt', SESSION_SECRET: 'new-session' });

  it('sets every secret the worker reads on a new worker', () => {
    const secrets = secretsToUpload([], { accountId: ACCOUNT, apiToken: 'tok' }, generate);
    expect(Object.keys(secrets).sort()).toEqual([...REQUIRED_SECRETS].sort());
    expect(secrets).toMatchObject({ CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: 'tok', QUERY_API_KEY: 'new-key' });
  });

  // Overwriting QUERY_API_KEY would lock the owner out; a new VISITOR_SALT
  // would split today's visitor counts.
  it('never replaces a secret the worker already has', () => {
    expect(
      secretsToUpload(['QUERY_API_KEY', 'VISITOR_SALT', 'CF_API_TOKEN', 'CF_ACCOUNT_ID'], { accountId: ACCOUNT }, generate),
    ).toEqual({ SESSION_SECRET: 'new-session' });
  });

  it('refuses to deploy without CF_API_TOKEN when the worker lacks it', () => {
    expect(() => secretsToUpload([], { accountId: ACCOUNT }, generate)).toThrow(/CF_API_TOKEN/);
  });
});
