/**
 * Every Cloudflare change the CLI makes goes through wrangler. The commands
 * are built here; running them is the injected CommandRunner's job, so tests
 * replace the process boundary only.
 *
 * Wrangler runs as `npm exec --workspaces=false --package=wrangler@<pin>`.
 * `--workspaces=false` keeps npm from switching to an enclosing workspace
 * package's folder (and its .env) and from accepting a hoisted wrangler of
 * another version.
 *
 * Two rules keep wrangler from acting on the wrong project:
 *  - Project commands (deploy) name the generated config with --config, so
 *    wrangler never walks up to a parent directory's wrangler.toml/json/jsonc.
 *  - Account commands (whoami, kv, secret list) run in a private scope
 *    directory under the user's cache folder, never in /tmp where anyone can
 *    plant a package.json, .npmrc or node_modules. It holds an empty
 *    package.json, which stops npm's search for a project root, and an empty
 *    wrangler.toml passed with --config, which stops wrangler's search for a
 *    config. CLOUDFLARE_ACCOUNT_ID picks the account.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { spawnTracked } from './children.js';

/** An error whose message is meant for the user as is. */
export class UserFacingError extends Error {}

/**
 * The exact wrangler the CLI runs. Bump deliberately: the generated config and
 * the flags used here (`whoami --json`, `deploy --secrets-file` from 4.74.0)
 * are tested against this version, which is also this package's devDependency.
 */
export const WRANGLER_VERSION = '4.173.1';

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Project directory. Omit for account commands: they run in the scope directory. */
  cwd?: string;
  /** Account every call acts on (CLOUDFLARE_ACCOUNT_ID). */
  accountId?: string;
  /** Hand the terminal to wrangler (browser login). Output is not captured. */
  interactive?: boolean;
}

/** Runs `wrangler <args>` and resolves with its exit code and output; a non-zero exit does not reject. */
export type CommandRunner = (args: string[], options?: RunOptions) => Promise<CommandResult>;

export interface SpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/**
 * npm's CLI script, run with this Node binary so no shell is involved (a
 * shell would re-split arguments on Windows, where npx is a .cmd shim).
 * Prefers the npm that launched us (`npm create`, `npx`), then the npm
 * installed next to Node. Null when neither is found.
 */
export function findNpmCli(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath): string | null {
  const candidates: string[] = [];
  const launcher = env.npm_execpath;
  if (launcher && /^np[mx]-cli\.js$/.test(basename(launcher))) candidates.push(join(dirname(launcher), 'npm-cli.js'));
  const nodeDir = dirname(execPath);
  candidates.push(join(nodeDir, 'node_modules/npm/bin/npm-cli.js')); // Windows layout
  candidates.push(join(nodeDir, '../lib/node_modules/npm/bin/npm-cli.js')); // Unix layout
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * The user's own cache folder; never a shared, world-writable location. A
 * relative XDG_CACHE_HOME is invalid per the XDG spec and would depend on the
 * working directory, so it is ignored.
 */
export function userCacheRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (platform === 'win32') return env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const xdg = env.XDG_CACHE_HOME;
  return xdg && isAbsolute(xdg) ? xdg : join(home, '.cache');
}

/**
 * Refuses a scope parent directory someone else could write into: it must be
 * a real directory (not a symlink), owned by the current user, and not
 * group- or world-writable. POSIX only; Windows ACLs are not mode bits.
 */
export function checkPrivateDir(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): void {
  if (platform === 'win32') return;
  const stat = lstatSync(dir);
  const problem = !stat.isDirectory()
    ? 'is not a directory (or is a symlink)'
    : uid !== undefined && stat.uid !== uid
      ? 'is owned by another user'
      : (stat.mode & 0o022) !== 0
        ? 'is writable by other users'
        : undefined;
  if (problem) {
    throw new UserFacingError(
      `${dir} ${problem}, so create-flarelytics will not run wrangler from it. Remove it or fix its owner and permissions (chmod 700), then run again.`,
    );
  }
}

/** Creates a fresh scope directory for account commands under `root`. */
export function createScopeDir(
  root: string,
  check: (dir: string) => void = (dir) => checkPrivateDir(dir),
): string {
  const parent = join(root, 'create-flarelytics');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  check(parent);
  const dir = mkdtempSync(join(parent, 'wrangler-'));
  writeFileSync(join(dir, 'package.json'), '{ "private": true }\n');
  writeFileSync(join(dir, 'wrangler.toml'), '# Intentionally empty: stops wrangler searching parent directories.\n');
  return dir;
}

let scopeDir: string | undefined;

/** This run's scope directory, removed when the process exits. */
function accountScopeDir(): string {
  if (!scopeDir) {
    const dir = createScopeDir(userCacheRoot());
    scopeDir = dir;
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  }
  return scopeDir;
}

export function wranglerSpawnSpec(
  args: string[],
  options: RunOptions,
  context: { npmCli: string | null; scopeDir: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; execPath: string },
): SpawnSpec {
  const wranglerArgs = options.cwd ? args : [...args, '--config', join(context.scopeDir, 'wrangler.toml')];
  const npmArgs = [
    'exec',
    '--yes',
    '--workspaces=false',
    `--package=wrangler@${WRANGLER_VERSION}`,
    '--',
    'wrangler',
    ...wranglerArgs,
  ];
  const env = { ...context.env };
  if (options.accountId) env.CLOUDFLARE_ACCOUNT_ID = options.accountId;
  // The CLI parses captured output; wrangler's banner and tips are noise there.
  if (!options.interactive) env.WRANGLER_HIDE_BANNER = 'true';
  const cwd = options.cwd ?? context.scopeDir;
  if (context.npmCli) return { command: context.execPath, args: [context.npmCli, ...npmArgs], cwd, env };
  // Without npm's script, only a platform that runs `npm` without a shell will do.
  if (context.platform === 'win32') {
    throw new UserFacingError('Could not find npm next to Node.js. Run create-flarelytics through `npm create flarelytics` or `npx`.');
  }
  return { command: 'npm', args: npmArgs, cwd, env };
}

/** Runs a spawn spec as a tracked child (see children.ts) and collects its output. */
export function runSpec(spec: SpawnSpec, interactive = false): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawnTracked(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      interactive,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => (stdout += d));
    child.stderr?.on('data', (d) => (stderr += d));
    child.on('error', (err) => resolve({ code: -1, stdout, stderr: err.message }));
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/**
 * Rejects (with a UserFacingError) only when wrangler cannot be started at
 * all: no npm, or an unsafe scope directory. A non-zero exit resolves.
 */
export const runWrangler: CommandRunner = async (args, options = {}) => {
  const spec = wranglerSpawnSpec(args, options, {
    npmCli: findNpmCli(),
    scopeDir: options.cwd ? '' : accountScopeDir(),
    env: process.env,
    platform: process.platform,
    execPath: process.execPath,
  });
  return runSpec(spec, options.interactive);
};

export class WranglerError extends UserFacingError {
  constructor(step: string, result: CommandResult) {
    const detail = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-15).join('\n');
    super(`${step} failed (wrangler exit code ${result.code})${detail ? `:\n${detail}` : ''}`);
  }
}

/**
 * The JSON document in a command's stdout. npm or wrangler may print notices
 * around it (some with brackets, like "[WARNING]"), so try each opening
 * bracket up to the last closing one until a slice parses.
 */
function parseJsonOutput<T>(stdout: string, open: '[' | '{'): T {
  const end = stdout.lastIndexOf(open === '[' ? ']' : '}');
  for (let start = stdout.indexOf(open); start !== -1 && start < end; start = stdout.indexOf(open, start + 1)) {
    try {
      return JSON.parse(stdout.slice(start, end + 1)) as T;
    } catch {
      // Not the document yet: try the next bracket.
    }
  }
  throw new SyntaxError('no JSON in wrangler output');
}

export interface Account {
  id: string;
  name: string;
}

export interface WhoAmI {
  email?: string;
  accounts: Account[];
}

/** The logged-in user and their accounts, or null when wrangler is not logged in. */
export async function whoami(run: CommandRunner): Promise<WhoAmI | null> {
  const result = await run(['whoami', '--json']);
  if (result.code !== 0) return null;
  try {
    const data = parseJsonOutput<{ loggedIn?: boolean; email?: string; accounts?: Account[] }>(result.stdout, '{');
    if (!data.loggedIn) return null;
    return {
      email: data.email,
      accounts: (data.accounts ?? []).map(({ id, name }) => ({ id, name })),
    };
  } catch {
    return null;
  }
}

export async function login(run: CommandRunner): Promise<boolean> {
  const result = await run(['login'], { interactive: true });
  return result.code === 0;
}

export async function findKvNamespace(run: CommandRunner, accountId: string, title: string): Promise<string | null> {
  const result = await run(['kv', 'namespace', 'list'], { accountId });
  if (result.code !== 0) throw new WranglerError('Listing KV namespaces', result);
  const namespaces = parseJsonOutput<Array<{ id: string; title: string }>>(result.stdout, '[');
  return namespaces.find((ns) => ns.title === title)?.id ?? null;
}

/** Creates a KV namespace with exactly this title and returns its id. */
export async function createKvNamespace(run: CommandRunner, accountId: string, title: string): Promise<string> {
  const result = await run(['kv', 'namespace', 'create', title], { accountId });
  if (result.code !== 0) throw new WranglerError(`Creating KV namespace ${title}`, result);
  // Wrangler prints a binding snippet with `id = "<32 hex>"` (TOML) or
  // `"id": "<32 hex>"` (JSON). Match the id field so an account id elsewhere
  // in the output cannot be picked up.
  const match = result.stdout.match(/"?id"?\s*[=:]\s*"([0-9a-f]{32})"/);
  if (!match) throw new WranglerError(`Reading the id of KV namespace ${title}`, result);
  return match[1];
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Wrangler's own "no such worker" answer: its `Worker "<name>" not found.`
 * message or Cloudflare API codes 10007/10090. Anything else (an npm 404 for
 * the wrangler package, a network error, auth) is a failure, not a missing worker.
 */
export function isWorkerNotFound(result: CommandResult, workerName: string): boolean {
  const output = result.stderr + result.stdout;
  return (
    new RegExp(`Worker "${escapeRegExp(workerName)}"[^\\n]* not found\\.`).test(output) ||
    /\[code: 100(07|90)\]/.test(output)
  );
}

/** Secret names set on the worker, or null when no worker of that name exists yet. */
export async function listSecrets(run: CommandRunner, accountId: string, workerName: string): Promise<string[] | null> {
  const result = await run(['secret', 'list', '--name', workerName, '--format', 'json'], { accountId });
  if (result.code !== 0) {
    if (isWorkerNotFound(result, workerName)) return null;
    throw new WranglerError(`Listing secrets of ${workerName}`, result);
  }
  return parseJsonOutput<Array<{ name: string }>>(result.stdout, '[').map((s) => s.name);
}

/**
 * Deploys the project whose config is `configPath`. Secrets in `secretsFile`
 * upload with the same version, so the worker never serves traffic without
 * them. Secrets already on the worker are kept either way.
 */
export async function deploy(
  run: CommandRunner,
  configPath: string,
  accountId: string,
  secretsFile?: string,
): Promise<{ url?: string }> {
  const args = ['deploy', '--config', configPath];
  if (secretsFile) args.push('--secrets-file', secretsFile);
  const result = await run(args, { cwd: dirname(configPath), accountId });
  if (result.code !== 0) throw new WranglerError('Deploy', result);
  const url = (result.stdout + result.stderr).match(/https:\/\/[A-Za-z0-9.-]+\.workers\.dev/)?.[0];
  return { url };
}
