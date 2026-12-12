/**
 * main() end to end with wrangler, the network, the terminal and the process
 * replaced at their boundaries.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CliDeps, main } from '../src/cli.js';
import { PENDING_API_KEY } from '../src/deploy.js';
import { ExitGuard } from '../src/exit-guard.js';
import type { Ui } from '../src/ui.js';
import { WORKER_URL, type FakeResponses, fakeWrangler } from './fake-wrangler.js';

const EXAMPLE_TOML = fileURLToPath(new URL('../../worker/wrangler.toml.example', import.meta.url));
const ALL_SECRETS = ['QUERY_API_KEY', 'VISITOR_SALT', 'SESSION_SECRET', 'CF_API_TOKEN', 'CF_ACCOUNT_ID'];

class ExitCalled extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

/** A terminal that answers prompts by message and records everything shown. */
function fakeUi(answers: Record<string, string | boolean>) {
  const shown: string[] = [];
  const answer = (message: string) => {
    const key = Object.keys(answers).find((k) => message.includes(k));
    if (key === undefined) throw new Error(`unexpected prompt: ${message}`);
    return answers[key];
  };
  const record = (kind: string) => (text: string) => void shown.push(`${kind}: ${text}`);
  const ui: Ui = {
    intro: record('intro'),
    outro: record('outro'),
    cancel: record('cancel'),
    note: (body, title) => void shown.push(`note ${title}: ${body}`),
    info: record('info'),
    step: record('step'),
    success: record('success'),
    warn: record('warn'),
    error: record('error'),
    text: async ({ message }) => answer(message) as string,
    password: async ({ message }) => answer(message) as string,
    select: async ({ message }) => answer(message) as never,
    confirm: async ({ message }) => answer(message) as boolean,
  };
  return { ui, shown };
}

const NEW_PROJECT_ANSWERS = {
  'Worker name': 'my-analytics',
  'dataset name': 'my_site',
  Origins: 'https://mysite.com',
  'API token': 'tok',
  'Create and deploy?': true,
};

describe('main', () => {
  let dir: string;
  let projectDir: string;
  let files: CliDeps['files'];
  let exitLog: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cli-main-'));
    projectDir = join(dir, 'project');
    files = {
      workerBundle: join(dir, 'bundle.js'),
      dashboardAssets: join(dir, 'dashboard'),
      workerMeta: join(dir, 'meta.json'),
      exampleToml: EXAMPLE_TOML,
      packageJson: join(dir, 'package.json'),
    };
    writeFileSync(files.workerBundle, 'export default { fetch() {} };');
    mkdirSync(files.dashboardAssets);
    writeFileSync(join(files.dashboardAssets, 'index.html'), '<!doctype html>');
    writeFileSync(files.workerMeta, '{"workerVersion":"1.0.0"}');
    writeFileSync(files.packageJson, '{"version":"0.1.0"}');
    exitLog = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** The real guard on a stand-in process; its exits are recorded, not performed. */
  const makeGuard = () =>
    new ExitGuard({
      proc: { on: () => undefined, exit: (code) => void exitLog.push(`guard exit ${code}`) },
      write: () => {},
      children: { count: () => 0, kill: () => {}, terminate: async () => {} },
    });

  function setup(
    answers: Record<string, string | boolean>,
    wrangler: FakeResponses,
    adminSites: number | Error = 200,
    guard = makeGuard(),
  ) {
    const { ui, shown } = fakeUi(answers);
    const { run, calls } = fakeWrangler(projectDir, wrangler);
    const fetchImpl = (async (url: string) => {
      if (url.includes('api.cloudflare.com')) return new Response('{"success":true}', { status: 200 });
      if (url === `${WORKER_URL}/health`) return new Response('{"status":"healthy","version":"1.0.0"}', { status: 200 });
      if (url === `${WORKER_URL}/admin/sites`) {
        if (adminSites instanceof Error) throw adminSites;
        return new Response('{}', { status: adminSites });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
    const deps: Partial<CliDeps> = {
      run,
      ui,
      fetch: fetchImpl,
      sleep: async () => {},
      exit: (code) => {
        throw new ExitCalled(code);
      },
      guard,
      files,
      nodeVersion: '22.0.0',
      print: () => {},
    };
    return { deps, shown, calls, guard };
  }

  const finalNote = (shown: string[]) => shown.find((line) => line.startsWith('note Flarelytics is live'))!;

  async function deployNewProject() {
    const run = setup(NEW_PROJECT_ANSWERS, { secrets: null });
    await main([projectDir], run.deps);
    return run;
  }

  it('deploys a new project, shows the dashboard URL and the new API key once and keeps no copy of it', async () => {
    const { shown, calls } = await deployNewProject();
    const key = calls.find((c) => c.args[0] === 'deploy')!.secrets!.QUERY_API_KEY;

    expect(finalNote(shown)).toContain(key);
    // The worker serves the dashboard at its root.
    expect(finalNote(shown)).toMatch(new RegExp(`Dashboard\\S*\\s+${WORKER_URL.replace(/\./g, '\\.')}/\\s`));
    expect(existsSync(join(projectDir, PENDING_API_KEY))).toBe(false);
    expect(exitLog).toEqual([]);
  });

  it('warns when an updated project still sets the old split-dashboard vars', async () => {
    await deployNewProject();
    const tomlPath = join(projectDir, 'wrangler.toml');
    writeFileSync(tomlPath, readFileSync(tomlPath, 'utf-8').replace('[vars]\n', '[vars]\nDASHBOARD_URL = "https://app.example.com"\n'));
    const { deps, shown } = setup({}, { secrets: ALL_SECRETS }, 200);
    await main([projectDir], deps);
    const warning = shown.find((line) => line.startsWith('warn:') && line.includes('DASHBOARD_URL'));
    expect(warning).toContain('ignored');
    expect(warning).toContain('sign in again');

    // The vars are kept, so the warning repeats until the user removes them; then it stops.
    writeFileSync(tomlPath, readFileSync(tomlPath, 'utf-8').replace('DASHBOARD_URL = "https://app.example.com"\n', ''));
    const clean = setup({}, { secrets: ALL_SECRETS }, 200);
    await main([projectDir], clean.deps);
    expect(clean.shown.some((line) => line.includes('DASHBOARD_URL'))).toBe(false);
  });

  describe('with a key saved by an interrupted run', () => {
    beforeEach(async () => {
      await deployNewProject();
      writeFileSync(join(projectDir, PENDING_API_KEY), 'saved-key\n', { mode: 0o600 });
    });

    it('shows it again once the worker accepts it, then deletes the file', async () => {
      const { deps, shown } = setup({}, { secrets: ALL_SECRETS }, 200);
      await main([projectDir], deps);
      expect(finalNote(shown)).toContain('saved-key');
      expect(existsSync(join(projectDir, PENDING_API_KEY))).toBe(false);
    });

    it('drops it with a warning when the worker rejects it', async () => {
      const { deps, shown } = setup({}, { secrets: ALL_SECRETS }, 401);
      await main([projectDir], deps);
      expect(finalNote(shown)).not.toContain('saved-key');
      expect(shown.some((line) => line.startsWith('warn:') && line.includes('no longer valid'))).toBe(true);
      expect(existsSync(join(projectDir, PENDING_API_KEY))).toBe(false);
    });

    it('keeps it when the worker cannot be asked', async () => {
      const { deps, shown } = setup({}, { secrets: ALL_SECRETS }, new Error('ENOTFOUND'));
      await main([projectDir], deps);
      expect(finalNote(shown)).not.toContain('saved-key');
      expect(readFileSync(join(projectDir, PENDING_API_KEY), 'utf-8')).toBe('saved-key\n');
    });
  });

  // Ctrl-C mid-deploy: wrangler is stopped on purpose and fails; that must not
  // print "Deploy failed" or exit 1 ahead of the guard's own signal exit.
  it('leaves the exit to the guard when a signal arrives during the deploy', async () => {
    const guard = makeGuard();
    const { deps, shown } = setup(
      NEW_PROJECT_ANSWERS,
      {
        secrets: null,
        duringDeploy: () => void guard.onSignal('SIGINT'),
        deploy: { code: 1, stdout: '', stderr: 'terminated' },
      },
      200,
      guard,
    );
    const outcome = await Promise.race([
      main([projectDir], deps).then(
        () => 'returned',
        (err) => `threw ${err}`,
      ),
      new Promise((r) => setTimeout(() => r('still waiting for the guard'), 100)),
    ]);

    expect(outcome).toBe('still waiting for the guard');
    expect(exitLog).toEqual(['guard exit 130']);
    expect(shown.filter((line) => line.startsWith('error:'))).toEqual([]);
  });

  // A signal during `wrangler whoami` makes it fail like a logged-out
  // wrangler; the CLI must not go on to offer a login.
  it('asks nothing once a signal arrived', async () => {
    const guard = makeGuard();
    const { deps, shown } = setup({}, { secrets: null }, 200, guard);
    const inner = deps.run!;
    deps.run = async (args, options) => {
      if (args[0] !== 'whoami') return inner(args, options);
      void guard.onSignal('SIGTERM');
      return { code: 1, stdout: '', stderr: 'terminated' };
    };
    const outcome = await Promise.race([
      main([projectDir], deps).then(
        () => 'returned',
        (err) => `threw ${err}`,
      ),
      new Promise((r) => setTimeout(() => r('still waiting for the guard'), 100)),
    ]);

    expect(outcome).toBe('still waiting for the guard');
    expect(exitLog).toEqual(['guard exit 143']);
    expect(shown.filter((line) => !line.startsWith('intro') && !line.startsWith('step'))).toEqual([]);
  });
});

// While wrangler runs, nothing may hold stdin in raw mode: clack would turn
// Ctrl-C into process.exit(0) and the guard would never stop wrangler.
describe('terminal use', () => {
  it('goes through ui.ts only, which offers no spinner', () => {
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const importers = readdirSync(src).filter((file) => readFileSync(join(src, file), 'utf-8').includes('@clack/'));
    expect(importers).toEqual(['ui.ts']);
    expect(readFileSync(join(src, 'ui.ts'), 'utf-8')).not.toMatch(/\bspinner\s*\(|\.spinner\b|taskLog|progress\(/);
  });
});
