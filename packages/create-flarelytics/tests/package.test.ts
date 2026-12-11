// Checks the built package (dist/) the way users get it. Turbo runs `build`
// before `test` for this package; run `npm run build` first when invoking
// vitest directly.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unstable_startWorker } from 'wrangler';
import { secretsToUpload } from '../src/deploy.js';
import { parseBaseConfig, renderWranglerToml } from '../src/wrangler-config.js';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const dist = join(packageDir, 'dist');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const ACCOUNT = 'abcdef0123456789abcdef0123456789';

/** The workspace's wrangler: hoisted to the repo root, or local to this package. */
function wranglerBin(): string {
  const local = join(packageDir, 'node_modules/.bin/wrangler');
  return existsSync(local) ? local : join(packageDir, '../../node_modules/.bin/wrangler');
}

let work: string;
beforeAll(() => {
  if (!existsSync(join(dist, 'index.js')) || !existsSync(join(dist, 'worker/index.js'))) {
    throw new Error('dist/ is missing: run `npm run build` in packages/create-flarelytics first');
  }
  work = mkdtempSync(join(tmpdir(), 'cli-package-'));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('published package', () => {
  it('contains the CLI, the prebuilt worker and its config template, and nothing else', () => {
    const [report] = JSON.parse(
      execFileSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: packageDir, encoding: 'utf-8' }),
    ) as Array<{ files: Array<{ path: string }> }>;
    expect(report.files.map((f) => f.path).sort()).toEqual([
      'LICENSE',
      'README.md',
      'dist/index.js',
      'dist/worker/index.js',
      'dist/worker/wrangler.toml.example',
      'package.json',
    ]);
  });

  it('runs --help from the packed tarball through its bin, as `npm create flarelytics` does', () => {
    const [{ filename }] = JSON.parse(
      execFileSync(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', work], {
        cwd: packageDir,
        encoding: 'utf-8',
      }),
    ) as Array<{ filename: string }>;
    const runDir = join(work, 'run');
    mkdirSync(runDir);
    const output = execFileSync(
      npm,
      ['exec', '--yes', '--offline', `--package=${join(work, filename)}`, '--', 'create-flarelytics', '--help'],
      { cwd: runDir, encoding: 'utf-8' },
    );
    expect(output).toContain('deploys a self-hosted Flarelytics worker');
  });
});

describe('generated project', () => {
  let projectDir: string;
  beforeAll(() => {
    projectDir = join(work, 'project');
    mkdirSync(join(projectDir, 'worker'), { recursive: true });
    copyFileSync(join(dist, 'worker/index.js'), join(projectDir, 'worker/index.js'));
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

  it('uploads the prebuilt worker byte for byte on `wrangler deploy`', () => {
    const outDir = join(work, 'out');
    execFileSync(wranglerBin(), ['deploy', '--dry-run', '--outdir', outDir], {
      cwd: projectDir,
      encoding: 'utf-8',
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
    });
    expect(readFileSync(join(outDir, 'index.js'), 'utf-8')).toBe(readFileSync(join(dist, 'worker/index.js'), 'utf-8'));
  });

  // Runs the bundle in workerd with the generated config and the secrets the
  // CLI uploads to a new worker: the same state /health is checked in after a
  // real deploy.
  it('runs healthy with the secrets the CLI sets, and serves the tracker for its own origin', async () => {
    const secrets = secretsToUpload([], { accountId: ACCOUNT, apiToken: 'token' });
    writeFileSync(
      join(projectDir, '.dev.vars'),
      Object.entries(secrets).map(([k, v]) => `${k}=${v}`).join('\n'),
    );
    const worker = await unstable_startWorker({
      config: join(projectDir, 'wrangler.toml'),
      dev: { remote: false, server: { port: 0 }, inspector: false, logLevel: 'none' },
    });
    try {
      const health = await worker.fetch('http://analytics.test/health');
      expect(health.status, await health.clone().text()).toBe(200);

      const tracker = await worker.fetch('http://analytics.test/tracker.js');
      expect(tracker.status).toBe(200);
      expect(await tracker.text()).toContain('"http://analytics.test"');
    } finally {
      await worker.dispose();
    }
  }, 60_000);
});
