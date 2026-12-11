import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WRANGLER_VERSION,
  createKvNamespace,
  findKvNamespace,
  findNpmCli,
  listSecrets,
  whoami,
  wranglerSpawnSpec,
  type CommandRunner,
} from '../src/wrangler.js';

const reply = (code: number, stdout: string, stderr = ''): CommandRunner => async () => ({ code, stdout, stderr });
const ACCOUNT = 'abcdef0123456789abcdef0123456789';

describe('wrangler output parsing', () => {
  it('takes the KV namespace id from the binding snippet, not the account id printed before it', async () => {
    const out = `Resource location: remote\nAccount ${ACCOUNT}\n[[kv_namespaces]]\nbinding = "x"\nid = "0123456789abcdef0123456789abcdef"\n`;
    expect(await createKvNamespace(reply(0, out), ACCOUNT, 'x')).toBe('0123456789abcdef0123456789abcdef');
  });

  it('reads accounts from whoami --json despite npm notices around it', async () => {
    const out = `npm warn exec something\n{"loggedIn":true,"email":"a@b.c","accounts":[{"id":"${ACCOUNT}","name":"Mine","type":"standard"}]}\n`;
    expect(await whoami(reply(0, out))).toEqual({ email: 'a@b.c', accounts: [{ id: ACCOUNT, name: 'Mine' }] });
  });

  it('finds a KV namespace in a list preceded by a bracketed warning', async () => {
    const out = `▲ [WARNING] Update available\n[\n  { "id": "0123456789abcdef0123456789abcdef", "title": "w-SITE_CONFIG" }\n]\n`;
    expect(await findKvNamespace(reply(0, out), ACCOUNT, 'w-SITE_CONFIG')).toBe('0123456789abcdef0123456789abcdef');
  });

  it('treats a failed whoami as logged out', async () => {
    expect(await whoami(reply(1, '', 'Not logged in'))).toBeNull();
  });

  it('lists the secret names of an existing worker', async () => {
    const out = '[\n  { "name": "QUERY_API_KEY", "type": "secret_text" },\n  { "name": "CF_API_TOKEN", "type": "secret_text" }\n]\n';
    expect(await listSecrets(reply(0, out), ACCOUNT, 'x')).toEqual(['QUERY_API_KEY', 'CF_API_TOKEN']);
  });

  // A missing worker leads to generating fresh secrets, so only wrangler's
  // own answer may count as one.
  it('reports a missing worker only on wrangler’s not-found answer', async () => {
    const notFound = 'X [ERROR] Worker "x" not found.\n\nIf this is a new Worker, run `wrangler deploy` first to create it.';
    expect(await listSecrets(reply(1, '', notFound), ACCOUNT, 'x')).toBeNull();
    expect(await listSecrets(reply(1, '', 'A request failed [code: 10007]'), ACCOUNT, 'x')).toBeNull();

    const npm404 = 'npm error 404 Not Found - GET https://registry.npmjs.org/wrangler - Not found';
    await expect(listSecrets(reply(1, '', npm404), ACCOUNT, 'x')).rejects.toThrow(/Listing secrets/);
    await expect(listSecrets(reply(1, '', 'Worker "other" not found.'), ACCOUNT, 'x')).rejects.toThrow();
  });
});

describe('wranglerSpawnSpec', () => {
  const context = {
    npmCli: '/node/lib/node_modules/npm/bin/npm-cli.js',
    emptyDir: '/tmp/empty',
    env: { PATH: '/bin' },
    platform: 'win32' as NodeJS.Platform,
    execPath: '/node/bin/node',
  };

  // No shell: on Windows a shell would re-split arguments; Node runs npm directly.
  it('runs the pinned wrangler through npm with Node itself, arguments as an array', () => {
    const spec = wranglerSpawnSpec(['kv', 'namespace', 'create', 'a b'], {}, context);
    expect(spec.command).toBe('/node/bin/node');
    expect(spec.args).toEqual([
      context.npmCli,
      'exec',
      '--yes',
      `--package=wrangler@${WRANGLER_VERSION}`,
      '--',
      'wrangler',
      'kv',
      'namespace',
      'create',
      'a b',
    ]);
  });

  // An account command run from inside some other wrangler project would
  // pick up that project's config and account_id.
  it('runs account commands in the empty directory with the chosen account', () => {
    const spec = wranglerSpawnSpec(['kv', 'namespace', 'list'], { accountId: ACCOUNT }, context);
    expect(spec.cwd).toBe('/tmp/empty');
    expect(spec.env.CLOUDFLARE_ACCOUNT_ID).toBe(ACCOUNT);
  });

  it('refuses to fall back to a shell-only npm on Windows', () => {
    expect(() => wranglerSpawnSpec(['whoami'], {}, { ...context, npmCli: null })).toThrow(/npm/);
  });
});

describe('findNpmCli', () => {
  it('prefers the npm that launched the CLI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'npm-cli-'));
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin/npm-cli.js'), '');
    writeFileSync(join(dir, 'bin/npx-cli.js'), '');
    expect(findNpmCli({ npm_execpath: join(dir, 'bin/npx-cli.js') }, '/nonexistent/node')).toBe(join(dir, 'bin/npm-cli.js'));
  });

  it('finds npm installed next to Node', () => {
    const dir = mkdtempSync(join(tmpdir(), 'node-prefix-'));
    mkdirSync(join(dir, 'lib/node_modules/npm/bin'), { recursive: true });
    writeFileSync(join(dir, 'lib/node_modules/npm/bin/npm-cli.js'), '');
    expect(findNpmCli({}, join(dir, 'bin/node'))).toBe(join(dir, 'bin/../lib/node_modules/npm/bin/npm-cli.js'));
  });
});
