#!/usr/bin/env node
// Bundles the real worker (packages/worker/src/index.ts) into one ES module at
// dist/worker/index.js and ships wrangler.toml.example next to it. The CLI
// deploys exactly this bundle (no_bundle = true), so a published
// create-flarelytics carries the worker version it was built from.
//
// The worker embeds the tracker through packages/tracker/dist/tracker-script.mjs.
// Turbo builds @flarelytics/tracker first (it is a workspace devDependency, so
// `^build` covers it); a missing artifact fails here instead of producing a
// worker that cannot serve /tracker.js.
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, '..');
const workerDir = resolve(packageDir, '../worker');
const trackerArtifact = resolve(packageDir, '../tracker/dist/tracker-script.mjs');
const outDir = resolve(packageDir, 'dist/worker');

if (!existsSync(trackerArtifact)) {
  console.error(
    '[build-worker] packages/tracker/dist/tracker-script.mjs is missing. Build through turbo ' +
      '(`npx turbo run build --filter=create-flarelytics`) or run `npm run build -w @flarelytics/tracker` first.',
  );
  process.exit(1);
}

const readVersion = (dir) => JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf-8')).version;
const workerVersion = readVersion(workerDir);
const cliVersion = readVersion(packageDir);

mkdirSync(outDir, { recursive: true });

// The options wrangler's own bundler uses for a module worker, so the
// prebuilt file behaves like `wrangler deploy` run from packages/worker.
await build({
  entryPoints: [resolve(workerDir, 'src/index.ts')],
  outfile: resolve(outDir, 'index.js'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  conditions: ['workerd', 'worker', 'browser'],
  mainFields: ['browser', 'module', 'main'],
  // Provided by the runtime. The worker imports none of these today; keeping
  // them external means a future import resolves at runtime, not at bundle time.
  external: ['node:*', 'cloudflare:*'],
  logLevel: 'warning',
  banner: {
    js: `// Flarelytics worker ${workerVersion}, prebuilt by create-flarelytics ${cliVersion}. Do not edit: re-run create-flarelytics to update.`,
  },
});

copyFileSync(resolve(workerDir, 'wrangler.toml.example'), resolve(outDir, 'wrangler.toml.example'));

console.log(`[build-worker] wrote dist/worker/index.js (worker ${workerVersion}) and dist/worker/wrangler.toml.example`);
