/**
 * Every Cloudflare change the CLI makes goes through wrangler, run as
 * `npx wrangler@4 ...`. The commands are built here; running them is the
 * injected CommandRunner's job, so tests replace the process boundary only.
 */
import { spawn } from 'node:child_process';

/** The wrangler major the generated wrangler.toml is written for. */
export const WRANGLER_SPEC = 'wrangler@4';

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  /** Account every call acts on (CLOUDFLARE_ACCOUNT_ID). */
  accountId?: string;
  /** Hand the terminal to wrangler (browser login). Output is not captured. */
  interactive?: boolean;
}

/** Runs `wrangler <args>` and resolves with its exit code and output; never rejects on a non-zero exit. */
export type CommandRunner = (args: string[], options?: RunOptions) => Promise<CommandResult>;

export const runWrangler: CommandRunner = (args, options = {}) =>
  new Promise((resolve) => {
    const env = { ...process.env };
    if (options.accountId) env.CLOUDFLARE_ACCOUNT_ID = options.accountId;
    const child = spawn('npx', ['--yes', WRANGLER_SPEC, ...args], {
      cwd: options.cwd,
      env,
      stdio: options.interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      // npx is a .cmd shim on Windows, which spawn only runs through a shell.
      shell: process.platform === 'win32',
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => (stdout += d));
    child.stderr?.on('data', (d) => (stderr += d));
    child.on('error', (err) => resolve({ code: -1, stdout, stderr: err.message }));
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });

export class WranglerError extends Error {
  constructor(step: string, result: CommandResult) {
    const detail = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-15).join('\n');
    super(`${step} failed (wrangler exit code ${result.code})${detail ? `:\n${detail}` : ''}`);
  }
}

/**
 * The JSON document in a command's stdout. npm or wrangler may print notices
 * around it, so parse from the first opening bracket to the matching last one.
 */
function parseJsonOutput<T>(stdout: string, open: '[' | '{'): T {
  const close = open === '[' ? ']' : '}';
  const start = stdout.indexOf(open);
  const end = stdout.lastIndexOf(close);
  if (start === -1 || end < start) throw new SyntaxError('no JSON in wrangler output');
  return JSON.parse(stdout.slice(start, end + 1)) as T;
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

/** Secret names set on the worker, or null when no worker of that name exists yet. */
export async function listSecrets(run: CommandRunner, accountId: string, workerName: string): Promise<string[] | null> {
  const result = await run(['secret', 'list', '--name', workerName, '--format', 'json'], { accountId });
  if (result.code !== 0) {
    if (/not found|10007/i.test(result.stderr + result.stdout)) return null;
    throw new WranglerError(`Listing secrets of ${workerName}`, result);
  }
  return parseJsonOutput<Array<{ name: string }>>(result.stdout, '[').map((s) => s.name);
}

/**
 * Deploys the project in `cwd`. Secrets in `secretsFile` upload with the same
 * version, so the worker never serves traffic without them. Secrets already
 * on the worker are kept either way.
 */
export async function deploy(
  run: CommandRunner,
  cwd: string,
  accountId: string,
  secretsFile?: string,
): Promise<{ url?: string }> {
  const args = ['deploy'];
  if (secretsFile) args.push('--secrets-file', secretsFile);
  const result = await run(args, { cwd, accountId });
  if (result.code !== 0) throw new WranglerError('Deploy', result);
  const url = (result.stdout + result.stderr).match(/https:\/\/[A-Za-z0-9.-]+\.workers\.dev/)?.[0];
  return { url };
}
