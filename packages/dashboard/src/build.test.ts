// @vitest-environment node
// Runs a real `astro build` of this dashboard: the PUBLIC_API_BASE guard only
// protects anyone if the pages actually fail the build, not just a helper.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dashboardDir = fileURLToPath(new URL('..', import.meta.url));
const astroBin = join(dirname(createRequire(join(dashboardDir, 'package.json')).resolve('astro/package.json')), 'bin/astro.mjs');
// Inside the package (under the gitignored .astro/): Astro's prerender chunks
// import packages, which only resolve from within the workspace.
mkdirSync(join(dashboardDir, '.astro'), { recursive: true });
const work = realpathSync(mkdtempSync(join(dashboardDir, '.astro', 'build-test-')));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('production build', () => {
  it('fails without PUBLIC_API_BASE instead of defaulting to the hosted worker', () => {
    const env = { ...process.env };
    delete env.PUBLIC_API_BASE;
    // cwd is the temp dir so the output, and the prerender scratch directory
    // Astro keeps next to it, stay out of the package (and out of the way of
    // a parallel build).
    const result = spawnSync(process.execPath, [astroBin, 'build', '--root', dashboardDir, '--outDir', join(work, 'out')], {
      cwd: work,
      env,
      encoding: 'utf-8',
    });
    expect(result.status, result.stdout + result.stderr).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('PUBLIC_API_BASE is not set');
  }, 120_000);
});
