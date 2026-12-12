#!/usr/bin/env node
// Builds the dashboard the CLI deploys into dist/dashboard/, in same-origin
// mode (PUBLIC_API_BASE=same-origin): the worker serves these files as its
// static assets, and the pages talk to whatever origin they are loaded from,
// so one prebuilt dashboard works on any workers.dev URL or custom domain.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dashboardDir = resolve(packageDir, '../dashboard');
const outDir = resolve(packageDir, 'dist/dashboard');
const astroBin = resolve(
  dirname(createRequire(resolve(dashboardDir, 'package.json')).resolve('astro/package.json')),
  'bin/astro.mjs',
);

// cwd is this package so the output directory is inside it: Astro then keeps
// its prerender scratch files under dist/dashboard/ (and removes them) instead
// of in the dashboard package, where a parallel dashboard build uses them.
const result = spawnSync(process.execPath, [astroBin, 'build', '--root', dashboardDir, '--outDir', outDir, '--silent'], {
  cwd: packageDir,
  env: { ...process.env, PUBLIC_API_BASE: 'same-origin' },
  stdio: 'inherit',
});
if (result.status !== 0) {
  console.error(`[build-dashboard] astro build failed (exit ${result.status ?? result.signal})`);
  process.exit(1);
}
console.log('[build-dashboard] wrote dist/dashboard/ (same-origin build)');
