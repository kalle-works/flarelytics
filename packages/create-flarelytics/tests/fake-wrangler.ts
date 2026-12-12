/** Stands in for `npx wrangler` at the process boundary: records each call plus the files wrangler would see. */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PENDING_API_KEY } from '../src/deploy.js';
import type { CommandResult, CommandRunner, RunOptions } from '../src/wrangler.js';

export const ACCOUNT = 'abcdef0123456789abcdef0123456789';
export const KV_ID = 'fedcba9876543210fedcba9876543210';
export const WORKER_URL = 'https://my-analytics.example.workers.dev';

export interface Call {
  args: string[];
  options?: RunOptions;
  /** What the project directory and secrets file held when wrangler ran. */
  toml?: string;
  bundle?: string;
  /** Files under dashboard/ (relative paths, sorted) and their contents. */
  dashboard?: Record<string, string>;
  secretsFile?: string;
  secretsMode?: number;
  secrets?: Record<string, string>;
  /** The saved API key file as wrangler ran: content and mode, if it existed. */
  pendingKey?: { content: string; mode: number };
}

export const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });

export interface FakeResponses {
  /** Secret names on the worker; null: no such worker. */
  secrets?: string[] | null;
  kvList?: string;
  kvCreate?: CommandResult;
  deploy?: CommandResult;
  /** Runs while the fake deploy is "in progress". */
  duringDeploy?: () => void | Promise<void>;
}

export function fakeWrangler(projectDir: string, responses: FakeResponses = {}, events: string[] = []) {
  const calls: Call[] = [];
  const run: CommandRunner = async (args, options) => {
    const call: Call = { args, options };
    calls.push(call);
    events.push(`wrangler ${args.slice(0, args[0] === 'deploy' || args[0] === 'whoami' ? 1 : 3).join(' ')}`);
    const key = args.slice(0, 3).join(' ');
    if (args[0] === 'whoami') {
      return ok(JSON.stringify({ loggedIn: true, email: 'me@example.com', accounts: [{ id: ACCOUNT, name: 'Mine' }] }));
    }
    if (key.startsWith('secret list')) {
      if (responses.secrets === null || responses.secrets === undefined) {
        return { code: 1, stdout: '', stderr: `X [ERROR] Worker "${args[3]}" not found.` };
      }
      return ok(JSON.stringify(responses.secrets.map((name) => ({ name, type: 'secret_text' }))));
    }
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
      const dashboardPath = join(projectDir, 'dashboard');
      if (existsSync(dashboardPath)) {
        const files = (readdirSync(dashboardPath, { recursive: true, withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map((entry) => relative(dashboardPath, join(entry.parentPath, entry.name)).split(sep).join('/'))
          .sort();
        call.dashboard = Object.fromEntries(files.map((f) => [f, readFileSync(join(dashboardPath, f), 'utf-8')]));
      }
      const i = args.indexOf('--secrets-file');
      if (i !== -1) {
        call.secretsFile = args[i + 1];
        call.secretsMode = statSync(args[i + 1]).mode & 0o777;
        call.secrets = JSON.parse(readFileSync(args[i + 1], 'utf-8'));
      }
      await responses.duringDeploy?.();
      return responses.deploy ?? ok(`Uploaded my-analytics\nDeployed my-analytics triggers\n  ${WORKER_URL}\n`);
    }
    throw new Error(`unexpected wrangler call: ${args.join(' ')}`);
  };
  return { run, calls };
}
