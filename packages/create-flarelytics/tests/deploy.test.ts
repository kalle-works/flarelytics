import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PENDING_API_KEY,
  REQUIRED_SECRETS,
  checkHealth,
  runDeploy,
  secretsToUpload,
  type DeployInput,
} from '../src/deploy.js';
import { ExitGuard } from '../src/exit-guard.js';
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
  secretsMode?: number;
  secrets?: Record<string, string>;
  /** The saved API key file as wrangler ran: content and mode, if it existed. */
  pendingKey?: { content: string; mode: number };
}

const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });

/** Stands in for `npx wrangler`: records each call plus the files wrangler would see. */
function fakeWrangler(
  projectDir: string,
  responses: { kvList?: string; kvCreate?: CommandResult; deploy?: CommandResult } = {},
  events: string[] = [],
) {
  const calls: Call[] = [];
  const run: CommandRunner = async (args, options) => {
    const call: Call = { args, options };
    calls.push(call);
    events.push(`wrangler ${args.slice(0, args[0] === 'deploy' ? 1 : 3).join(' ')}`);
    const key = args.slice(0, 3).join(' ');
    if (key === 'kv namespace list') return ok(responses.kvList ?? '[]');
    if (key === 'kv namespace create') {
      return (
        responses.kvCreate ??
        ok(`Creating namespace with title "${args[3]}"\n[[kv_namespaces]]\nbinding = "x"\nid = "${KV_ID}"\n`)
      );
    }
    if (args[0] === 'deploy') {
      const pendingPath = join(projectDir, PENDING_API_KEY);
      if (existsSync(pendingPath)) {
        call.pendingKey = { content: readFileSync(pendingPath, 'utf-8'), mode: statSync(pendingPath).mode & 0o777 };
      }
      const tomlPath = join(projectDir, 'wrangler.toml');
      call.toml = existsSync(tomlPath) ? readFileSync(tomlPath, 'utf-8') : undefined;
      const bundlePath = join(projectDir, 'worker/index.js');
      call.bundle = existsSync(bundlePath) ? readFileSync(bundlePath, 'utf-8') : undefined;
      const i = args.indexOf('--secrets-file');
      if (i !== -1) {
        call.secretsFile = args[i + 1];
        call.secretsMode = statSync(args[i + 1]).mode & 0o777;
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
  let events: string[];

  /** The real guard (not installed on the process), with its calls logged into `events`. */
  function loggingGuard() {
    const guard = new ExitGuard({ write: () => {} });
    for (const method of ['trackSecretsDir', 'releaseSecretsDir', 'holdApiKey', 'keyDeployed'] as const) {
      const original = guard[method].bind(guard) as (...args: unknown[]) => void;
      (guard as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
        events.push(method === 'holdApiKey' ? `holdApiKey ${args[0]}` : method);
        original(...args);
      };
    }
    return guard;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cli-deploy-'));
    projectDir = join(dir, 'project');
    workerBundle = join(dir, 'bundle.js');
    writeFileSync(workerBundle, 'export default { fetch() {} };');
    fetched = [];
    events = [];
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
    workerVersion: '9.8.7',
    guard: loggingGuard(),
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
    const { run, calls } = fakeWrangler(projectDir, {}, events);
    const result = await runDeploy(input(), deps(run));

    // The key is held (shown on any exit) only once its upload starts, never
    // while an earlier step can still fail without it reaching Cloudflare.
    // The secrets directory is removed after wrangler finishes.
    expect(events).toEqual([
      'wrangler kv namespace list',
      'wrangler kv namespace create',
      'trackSecretsDir',
      'holdApiKey k',
      'wrangler deploy',
      'keyDeployed',
      'releaseSecretsDir',
    ]);

    expect(calls.map((c) => c.args[0] + ' ' + c.args[1] + ' ' + c.args[2])).toEqual([
      'kv namespace list',
      'kv namespace create',
      `deploy --config ${join(projectDir, 'wrangler.toml')}`,
    ]);
    // `<worker>-SITE_CONFIG` is the title a re-run looks up.
    expect(calls[1].args[3]).toBe('my-analytics-SITE_CONFIG');
    for (const call of calls) expect(call.options?.accountId).toBe(ACCOUNT);
    // Account commands must not run inside a directory with someone else's wrangler config.
    expect(calls[0].options?.cwd).toBeUndefined();
    expect(calls[1].options?.cwd).toBeUndefined();

    const deployCall = calls[2];
    expect(deployCall.toml).toContain(`id = "${KV_ID}"`);
    expect(deployCall.bundle).toBe('export default { fetch() {} };');
    expect(deployCall.secrets).toEqual({ QUERY_API_KEY: 'k', CF_API_TOKEN: 't' });
    // Readable only by the user, outside the project directory, and gone after the deploy.
    expect(deployCall.secretsMode).toBe(0o600);
    expect(deployCall.secretsFile!.startsWith(projectDir)).toBe(false);
    expect(existsSync(deployCall.secretsFile!)).toBe(false);
    // The key is on disk for a re-run before it can reach the worker, and
    // stays until the CLI has shown it.
    expect(deployCall.pendingKey).toEqual({ content: 'k\n', mode: 0o600 });
    expect(existsSync(join(projectDir, PENDING_API_KEY))).toBe(true);
    // The project directory is its own npm root, so npm exec there never
    // resolves against a parent directory's package.json or node_modules.
    expect(JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf-8'))).toMatchObject({ private: true });

    // The next update compares this version with the one it ships.
    expect(JSON.parse(readFileSync(join(projectDir, 'deployment.json'), 'utf-8'))).toEqual({
      workerVersion: '9.8.7',
      url: URL_,
    });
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

  it('deletes the secrets file but keeps the saved key when the deploy fails', async () => {
    const { run, calls } = fakeWrangler(projectDir, { deploy: { code: 1, stdout: '', stderr: 'boom' } }, events);
    await expect(runDeploy(input(), deps(run))).rejects.toThrow(/Deploy failed[\s\S]*boom/);
    expect(existsSync(calls.at(-1)!.secretsFile!)).toBe(false);
    // Wrangler may have stored the secrets before failing: the key stays
    // held (not marked deployed) and saved for the re-run.
    expect(events).not.toContain('keyDeployed');
    expect(existsSync(join(projectDir, PENDING_API_KEY))).toBe(true);
    expect(fetched).toEqual([]);
  });

  it('does not hold or save the key when setup fails before the upload', async () => {
    const { run } = fakeWrangler(projectDir, { kvCreate: { code: 1, stdout: '', stderr: 'quota' } }, events);
    await expect(runDeploy(input(), deps(run))).rejects.toThrow(/quota/);
    expect(events.some((e) => e.startsWith('holdApiKey'))).toBe(false);
    expect(existsSync(join(projectDir, PENDING_API_KEY))).toBe(false);
  });

  it('on update, keeps the recorded KV id and deploys without touching secrets', async () => {
    const { run, calls } = fakeWrangler(projectDir);
    await runDeploy(
      input({ secrets: {}, settings: { ...input().settings, kvNamespaceIds: { SITE_CONFIG: KV_ID } } }),
      deps(run),
    );
    expect(calls.map((c) => c.args)).toEqual([['deploy', '--config', join(projectDir, 'wrangler.toml')]]);
    expect(events.some((e) => e.startsWith('holdApiKey'))).toBe(false);
  });
});

describe('checkHealth', () => {
  const respond = (...responses: Array<Response | Error>) => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      const next = responses.shift()!;
      if (next instanceof Error) throw next;
      return next;
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };

  // A fresh workers.dev URL can take a few seconds to resolve.
  it('retries while the worker is unreachable, then reports its version', async () => {
    const { calls, fetchImpl } = respond(
      new Error('ENOTFOUND'),
      new Response('', { status: 404 }),
      new Response('{"status":"healthy","version":"1.2.3"}', { status: 200 }),
    );
    expect(await checkHealth(URL_, fetchImpl, async () => {})).toMatchObject({ ok: true, version: '1.2.3' });
    expect(calls).toHaveLength(3);
  });

  // 503 is the worker itself reporting a missing binding or secret; waiting will not fix it.
  it('stops at a 503', async () => {
    const { calls, fetchImpl } = respond(new Response('{"status":"degraded"}', { status: 503 }));
    expect(await checkHealth(URL_, fetchImpl, async () => {})).toMatchObject({ ok: false, status: 503 });
    expect(calls).toHaveLength(1);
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

  it('leaves out a secret the user chose to skip', () => {
    expect(
      secretsToUpload(['QUERY_API_KEY', 'CF_API_TOKEN', 'CF_ACCOUNT_ID', 'SESSION_SECRET'], { accountId: ACCOUNT, skip: ['VISITOR_SALT'] }, generate),
    ).toEqual({});
  });

  it('refuses to deploy without CF_API_TOKEN when the worker lacks it', () => {
    expect(() => secretsToUpload([], { accountId: ACCOUNT }, generate)).toThrow(/CF_API_TOKEN/);
  });
});
