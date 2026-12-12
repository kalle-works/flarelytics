import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PENDING_API_KEY,
  REQUIRED_SECRETS,
  checkApiKey,
  checkHealth,
  readPendingApiKey,
  runDeploy,
  secretsToUpload,
  type DeployInput,
} from '../src/deploy.js';
import { ExitGuard } from '../src/exit-guard.js';
import { parseBaseConfig } from '../src/wrangler-config.js';
import type { CommandRunner } from '../src/wrangler.js';
import { ACCOUNT, KV_ID, WORKER_URL, fakeWrangler } from './fake-wrangler.js';

const base = parseBaseConfig(
  readFileSync(fileURLToPath(new URL('../../worker/wrangler.toml.example', import.meta.url)), 'utf-8'),
);
const URL_ = WORKER_URL;

describe('runDeploy', () => {
  let dir: string;
  let projectDir: string;
  let workerBundle: string;
  let dashboardAssets: string;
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
    dashboardAssets = join(dir, 'dashboard');
    writeDashboard({ 'index.html': 'dashboard', '_astro/app.1111.js': 'app' });
    fetched = [];
    events = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Replaces the "prebuilt" dashboard the CLI ships with these files. */
  function writeDashboard(files: Record<string, string>) {
    rmSync(dashboardAssets, { recursive: true, force: true });
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dashboardAssets, path)), { recursive: true });
      writeFileSync(join(dashboardAssets, path), content);
    }
  }

  const deps = (run: CommandRunner) => ({
    run,
    fetch: (async (url: string) => {
      fetched.push(url);
      return new Response('{"status":"healthy"}', { status: 200 });
    }) as unknown as typeof fetch,
    sleep: async () => {},
    workerBundle,
    workerVersion: '9.8.7',
    dashboardAssets,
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
    expect(deployCall.dashboard).toEqual({ '_astro/app.1111.js': 'app', 'index.html': 'dashboard' });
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

  // Asset names carry content hashes: merging builds would keep uploading
  // every dashboard ever shipped.
  it('replaces the dashboard on a re-run, so wrangler uploads exactly the build this CLI ships', async () => {
    const first = fakeWrangler(projectDir);
    const { settings } = await runDeploy(input(), deps(first.run));
    writeDashboard({ 'index.html': 'dashboard v2', '_astro/app.2222.js': 'app v2' });
    const second = fakeWrangler(projectDir);
    await runDeploy(input({ settings, secrets: {} }), deps(second.run));
    expect(second.calls.at(-1)!.dashboard).toEqual({ '_astro/app.2222.js': 'app v2', 'index.html': 'dashboard v2' });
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

  // pending-api-key must never be committed; the user's own entries and
  // package.json stay as they are.
  it('lists pending-api-key in .gitignore once and leaves the user\'s files alone', async () => {
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(join(projectDir, '.gitignore'), 'node_modules');
    writeFileSync(join(projectDir, 'package.json'), '{"name":"mine"}');
    const { run } = fakeWrangler(projectDir);
    await runDeploy(input(), deps(run));
    await runDeploy(input(), deps(run));
    expect(readFileSync(join(projectDir, '.gitignore'), 'utf-8')).toBe('node_modules\npending-api-key\n');
    expect(readFileSync(join(projectDir, 'package.json'), 'utf-8')).toBe('{"name":"mine"}');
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

describe('saved API key', () => {
  // Only "no file" means no saved key; a file that cannot be read must not
  // be mistaken for one and later deleted.
  it('treats only a missing file as no saved key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pending-'));
    try {
      expect(await readPendingApiKey(dir)).toBeUndefined();
      mkdirSync(join(dir, PENDING_API_KEY));
      await expect(readPendingApiKey(dir)).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('asks the worker whether it accepts the key', async () => {
    const requests: Array<{ url: string; key: string | null }> = [];
    const answer = (status: number | Error) =>
      (async (url: string, init?: RequestInit) => {
        requests.push({ url, key: new Headers(init?.headers).get('X-API-Key') });
        if (status instanceof Error) throw status;
        return new Response('{}', { status });
      }) as unknown as typeof fetch;
    expect(await checkApiKey(URL_, 'k', answer(200))).toBe('accepted');
    expect(await checkApiKey(URL_, 'k', answer(401))).toBe('rejected');
    expect(await checkApiKey(URL_, 'k', answer(503))).toBe('unknown');
    expect(await checkApiKey(URL_, 'k', answer(new Error('ENOTFOUND')))).toBe('unknown');
    expect(requests[0]).toEqual({ url: `${URL_}/admin/sites`, key: 'k' });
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
