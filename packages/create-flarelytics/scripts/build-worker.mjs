#!/usr/bin/env node
// Writes the worker the CLI deploys into dist/worker/:
//   index.js                the real worker, bundled (deployed with no_bundle = true)
//   wrangler.toml.example   the worker's config template, the source of every binding
//   meta.json               the bundled worker's version, compared with /health on update
// A published create-flarelytics therefore carries the worker version it was built from.
//
// The worker embeds the tracker through packages/tracker/dist/tracker-script.mjs;
// this package's turbo.json builds @flarelytics/tracker first.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleWorker, workerDir, workerVersion } from './worker-bundle.mjs';

const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '../dist/worker');
mkdirSync(outDir, { recursive: true });

try {
  await bundleWorker(resolve(outDir, 'index.js'));
} catch (err) {
  console.error(`[build-worker] ${err.message}`);
  process.exit(1);
}
copyFileSync(resolve(workerDir, 'wrangler.toml.example'), resolve(outDir, 'wrangler.toml.example'));
writeFileSync(resolve(outDir, 'meta.json'), `${JSON.stringify({ workerVersion: workerVersion() })}\n`);

console.log(`[build-worker] wrote dist/worker/ (worker ${workerVersion()})`);
