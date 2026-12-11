import { describe, it, expect } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import {
  WRANGLER_VERSION,
  createKvNamespace,
  checkPrivateDir,
  createScopeDir,
  userCacheRoot,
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
    scopeDir: '/home/u/.cache/create-flarelytics/wrangler-x',
    env: { PATH: '/bin' },
    platform: 'win32' as NodeJS.Platform,
    execPath: '/node/bin/node',
  };

  // No shell: on Windows a shell would re-split arguments; Node runs npm directly.
  // --workspaces=false: inside an npm workspace, npm exec would otherwise run in
  // the workspace package's folder (loading its .env) and could accept a hoisted
  // wrangler of another version.
  it('runs the pinned wrangler through npm with Node itself, outside any workspace', () => {
    const spec = wranglerSpawnSpec(['deploy', '--config', '/proj/wrangler.toml'], { cwd: '/proj' }, context);
    expect(spec.command).toBe('/node/bin/node');
    expect(spec.cwd).toBe('/proj');
    expect(spec.args).toEqual([
      context.npmCli,
      'exec',
      '--yes',
      '--workspaces=false',
      `--package=wrangler@${WRANGLER_VERSION}`,
      '--',
      'wrangler',
      'deploy',
      '--config',
      '/proj/wrangler.toml',
    ]);
  });

  // An account command run from inside some other wrangler project would
  // pick up that project's config and account_id.
  it('runs account commands in the scope directory with its own empty config and the chosen account', () => {
    const spec = wranglerSpawnSpec(['kv', 'namespace', 'create', 'a b'], { accountId: ACCOUNT }, context);
    expect(spec.cwd).toBe(context.scopeDir);
    expect(spec.args.slice(spec.args.indexOf('--') + 1)).toEqual([
      'wrangler',
      'kv',
      'namespace',
      'create',
      'a b',
      '--config',
      join(context.scopeDir, 'wrangler.toml'),
    ]);
    expect(spec.env.CLOUDFLARE_ACCOUNT_ID).toBe(ACCOUNT);
  });

  it('refuses to fall back to a shell-only npm on Windows', () => {
    expect(() => wranglerSpawnSpec(['whoami'], {}, { ...context, npmCli: null })).toThrow(/npm/);
  });
});

describe('account command scope directory', () => {
  // /tmp is shared: anyone can plant a package.json, .npmrc or node_modules
  // there that npm would pick up when walking up from a directory below it.
  it('lives in the user cache folder, never the shared temp directory', () => {
    expect(userCacheRoot({}, 'linux', '/home/u')).toBe('/home/u/.cache');
    expect(userCacheRoot({ XDG_CACHE_HOME: '/xdg' }, 'linux', '/home/u')).toBe('/xdg');
    expect(userCacheRoot({ LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\U')).toBe('C:\\L');
    expect(userCacheRoot({ TMPDIR: '/tmp' }, 'darwin', '/Users/u')).toBe('/Users/u/.cache');
    // Relative: would depend on the working directory.
    expect(userCacheRoot({ XDG_CACHE_HOME: 'cache' }, 'linux', '/home/u')).toBe('/home/u/.cache');
  });

  // Another user, or anyone on a shared machine, must not be able to plant
  // files where npm and wrangler run.
  it.runIf(process.platform !== 'win32')('refuses a parent folder others can write to or do not own', () => {
    const root = mkdtempSync(join(tmpdir(), 'scope-check-'));
    const parent = join(root, 'create-flarelytics');
    mkdirSync(parent, { mode: 0o700 });
    expect(() => checkPrivateDir(parent)).not.toThrow();

    chmodSync(parent, 0o777);
    expect(() => checkPrivateDir(parent)).toThrow(/writable by other users/);
    chmodSync(parent, 0o700);

    expect(() => checkPrivateDir(parent, 'linux', (process.getuid?.() ?? 0) + 1)).toThrow(/owned by another user/);

    const link = join(root, 'link');
    symlinkSync(parent, link);
    expect(() => checkPrivateDir(link)).toThrow(/symlink/);

    // createScopeDir runs the check on the folder it creates scope dirs in.
    chmodSync(parent, 0o777);
    expect(() => createScopeDir(root)).toThrow(/writable by other users/);
  });

  // npm stops looking for a project root at the first package.json; wrangler
  // reads the --config file the spec passes instead of searching parents.
  it('stops npm and wrangler from reading anything above it', () => {
    const root = mkdtempSync(join(tmpdir(), 'scope-root-'));
    writeFileSync(join(root, 'wrangler.toml'), 'account_id = "planted"\n');
    const dir = createScopeDir(root);
    expect(dir.startsWith(join(root, 'create-flarelytics'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8'))).toEqual({ private: true });
    expect(existsSync(join(dir, 'wrangler.toml'))).toBe(true);
    expect(parseToml(readFileSync(join(dir, 'wrangler.toml'), 'utf-8'))).toEqual({});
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
