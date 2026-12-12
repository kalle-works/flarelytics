// Checks the built package (dist/) the way users get it. Turbo runs `build`
// before `test` for this package; run `npm run build` first when invoking
// vitest directly.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unstable_startWorker } from 'wrangler';
import { bundleWorker, workerVersion } from '../scripts/worker-bundle.mjs';
import { secretsToUpload } from '../src/deploy.js';
import { WRANGLER_VERSION } from '../src/wrangler.js';
import { parseBaseConfig, renderWranglerToml } from '../src/wrangler-config.js';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const dist = join(packageDir, 'dist');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const ACCOUNT = 'abcdef0123456789abcdef0123456789';
// npm pack and npm exec start npm processes; give them room on a busy runner.
const NPM_TIMEOUT = 120_000;

/** The wrangler this package's tests run: hoisted to the repo root, or local to this package. */
function wranglerBin(): string {
  const local = join(packageDir, 'node_modules/.bin/wrangler');
  return existsSync(local) ? local : join(packageDir, '../../node_modules/.bin/wrangler');
}

let work: string;
let freshBundle: string;
beforeAll(async () => {
  if (!existsSync(join(dist, 'index.js')) || !existsSync(join(dist, 'worker/index.js')) || !existsSync(join(dist, 'dashboard/index.html'))) {
    throw new Error('dist/ is missing: run `npm run build` in packages/create-flarelytics first');
  }
  work = mkdtempSync(join(tmpdir(), 'cli-package-'));
  freshBundle = join(work, 'fresh-worker.js');
  await bundleWorker(freshBundle);
}, 60_000);
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Every file under `dir`, as sorted paths relative to it with `/` separators. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

describe('published package', () => {
  it(
    'contains the CLI, the prebuilt worker and its config template, the prebuilt dashboard, and nothing else',
    () => {
      const [report] = JSON.parse(
        execFileSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: packageDir, encoding: 'utf-8' }),
      ) as Array<{ files: Array<{ path: string }>; size: number }>;
      const dashboard = filesUnder(join(dist, 'dashboard'));
      expect(dashboard).toEqual(expect.arrayContaining(['index.html', 'loop/index.html', 'public/index.html']));
      expect(report.files.map((f) => f.path).sort()).toEqual(
        [
          'LICENSE',
          'README.md',
          'dist/index.js',
          'dist/worker/index.js',
          'dist/worker/meta.json',
          'dist/worker/wrangler.toml.example',
          'package.json',
          ...dashboard.map((f) => `dist/dashboard/${f}`),
        ].sort(),
      );
      // `npm create flarelytics` downloads this on every run.
      expect(report.size).toBeLessThan(400_000);
    },
    NPM_TIMEOUT,
  );

  // A dashboard built for a named worker would send every self-hoster's
  // sign-in and queries to that worker instead of their own.
  it('ships a dashboard built to talk to the origin it is served from', () => {
    for (const page of ['index.html', 'loop/index.html', 'public/index.html']) {
      const html = readFileSync(join(dist, 'dashboard', page), 'utf-8');
      expect(html, page).toContain('"same-origin"');
      expect(html, page).not.toContain('api.flarelytics.dev');
      expect(html, page).not.toContain('localhost:8787');
    }
  });

  it(
    'runs --help from the packed tarball through its bin, as `npm create flarelytics` does',
    () => {
      const [{ filename }] = JSON.parse(
        execFileSync(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', work], {
          cwd: packageDir,
          encoding: 'utf-8',
        }),
      ) as Array<{ filename: string }>;
      const runDir = join(work, 'run');
      mkdirSync(runDir);
      // Under `npm test` PATH holds the workspace's node_modules/.bin, which
      // links create-flarelytics to this checkout; drop it so only the
      // tarball's bin can answer.
      const PATH = (process.env.PATH ?? '')
        .split(delimiter)
        .filter((entry) => !entry.includes(`node_modules${sep}.bin`))
        .join(delimiter);
      const output = execFileSync(
        npm,
        ['exec', '--yes', '--offline', `--package=${join(work, filename)}`, '--', 'create-flarelytics', '--help'],
        { cwd: runDir, encoding: 'utf-8', env: { ...process.env, PATH } },
      );
      expect(output).toContain('deploys a self-hosted Flarelytics worker');
    },
    NPM_TIMEOUT,
  );

  // A stale dist/ would publish an older worker than the source it claims.
  it('ships the worker as it is in packages/worker now, with its version', () => {
    expect(readFileSync(join(dist, 'worker/index.js'), 'utf-8')).toBe(readFileSync(freshBundle, 'utf-8'));
    expect(JSON.parse(readFileSync(join(dist, 'worker/meta.json'), 'utf-8'))).toEqual({ workerVersion: workerVersion() });
  });

  // The flags the CLI passes are tested here against the installed wrangler,
  // so it must be the version the CLI runs for users.
  it('tests against the wrangler version the CLI runs', () => {
    const require = createRequire(join(packageDir, 'package.json'));
    expect(require('wrangler/package.json').version).toBe(WRANGLER_VERSION);
  });
});

describe('generated project', () => {
  let projectDir: string;
  beforeAll(() => {
    projectDir = join(work, 'project');
    mkdirSync(join(projectDir, 'worker'), { recursive: true });
    copyFileSync(freshBundle, join(projectDir, 'worker/index.js'));
    cpSync(join(dist, 'dashboard'), join(projectDir, 'dashboard'), { recursive: true });
    const base = parseBaseConfig(readFileSync(join(dist, 'worker/wrangler.toml.example'), 'utf-8'));
    writeFileSync(
      join(projectDir, 'wrangler.toml'),
      renderWranglerToml(base, {
        workerName: 'flarelytics',
        accountId: ACCOUNT,
        datasetName: 'flarelytics',
        allowedOrigins: ['https://mysite.com'],
        kvNamespaceIds: { SITE_CONFIG: '0123456789abcdef0123456789abcdef' },
      }),
    );
  });

  it(
    'uploads the prebuilt worker byte for byte on `wrangler deploy`',
    () => {
      const outDir = join(work, 'out');
      execFileSync(wranglerBin(), ['deploy', '--dry-run', '--outdir', outDir, '--config', join(projectDir, 'wrangler.toml')], {
        cwd: projectDir,
        encoding: 'utf-8',
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
      });
      expect(readFileSync(join(outDir, 'index.js'), 'utf-8')).toBe(readFileSync(freshBundle, 'utf-8'));
    },
    NPM_TIMEOUT,
  );

  // Runs the bundle and the dashboard in workerd with the generated config
  // and the secrets the CLI uploads to a new worker: the same state /health
  // is checked in after a real deploy.
  describe('running in workerd', () => {
    // Loopback: same-origin mode trusts a plain-http origin only on a loopback host.
    const ORIGIN = 'http://localhost';
    let worker: Awaited<ReturnType<typeof unstable_startWorker>>;
    let secrets: Record<string, string>;
    beforeAll(async () => {
      secrets = secretsToUpload([], { accountId: ACCOUNT, apiToken: 'token' });
      writeFileSync(
        join(projectDir, '.dev.vars'),
        Object.entries(secrets).map(([k, v]) => `${k}=${v}`).join('\n'),
      );
      worker = await unstable_startWorker({
        config: join(projectDir, 'wrangler.toml'),
        dev: { remote: false, server: { port: 0 }, inspector: false, logLevel: 'none' },
      });
    }, 60_000);
    afterAll(() => worker?.dispose());

    it('runs healthy with the secrets the CLI sets, and serves the tracker for its own origin', async () => {
      const health = await worker.fetch(`${ORIGIN}/health`);
      expect(health.status, await health.clone().text()).toBe(200);

      const tracker = await worker.fetch(`${ORIGIN}/tracker.js`);
      expect(tracker.status).toBe(200);
      expect(await tracker.text()).toContain(`"${ORIGIN}"`);
    });

    it('serves the dashboard pages at the worker URL', async () => {
      for (const path of ['/', '/loop/', '/public/']) {
        const page = await worker.fetch(`${ORIGIN}${path}`, { headers: { 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' } });
        expect(page.status, path).toBe(200);
        expect(page.headers.get('Content-Type'), path).toContain('text/html');
        expect(await page.text(), path).toContain('"same-origin"');
      }
    });

    // Assets are served before the worker runs: a dashboard file at a worker
    // path, or SPA fallback for navigations, would silently take the route over.
    it('still reaches the worker on every worker route', async () => {
      const navigate = { 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' };
      const routes: Array<[string, RequestInit, number]> = [
        ['/config', {}, 200],
        ['/api/auth/methods', {}, 200],
        // Top-level navigations: SSO sign-in and sign-out links.
        ['/api/auth/login', { headers: navigate }, 503],
        ['/api/auth/me', {}, 401],
        ['/query?q=top-pages&site=mysite.com', {}, 401],
        ['/public-stats?site=mysite.com', {}, 403],
        ['/admin/sites', {}, 401],
        ['/admin/sites/verify', { method: 'POST' }, 401],
        ['/track', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' }, 403],
        ['/no-such-path', { headers: navigate }, 404],
      ];
      for (const [path, init, status] of routes) {
        const res = await worker.fetch(`${ORIGIN}${path}`, init);
        expect(res.status, path).toBe(status);
        expect(res.headers.get('Content-Type'), path).toContain('application/json');
      }
      const logout = await worker.fetch(`${ORIGIN}/api/auth/logout`, { headers: navigate, redirect: 'manual' });
      expect(logout.status).toBe(302);
      expect(logout.headers.get('Location')).toBe(`${ORIGIN}/`);
    });

    it('signs the dashboard in with the API key on its own origin, without DASHBOARD_URL or COOKIE_DOMAIN', async () => {
      const login = await worker.fetch(`${ORIGIN}/api/auth/key-login`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: secrets.QUERY_API_KEY }),
      });
      expect(login.status, await login.clone().text()).toBe(200);
      const cookie = /__Secure-fl_session=[^;]+/.exec(login.headers.get('Set-Cookie') ?? '')![0];
      const me = await worker.fetch(`${ORIGIN}/api/auth/me`, { headers: { Cookie: cookie } });
      expect(me.status).toBe(200);
      expect(((await me.json()) as { kind: string }).kind).toBe('api_key');
    });
  });
});
