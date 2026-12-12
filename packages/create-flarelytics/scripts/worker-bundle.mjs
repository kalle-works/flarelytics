// Bundles the real worker (packages/worker/src/index.ts) into one ES module.
// Used by build-worker.mjs for dist/ and by the tests, which compare dist/
// against a fresh bundle so a stale build cannot pass.
import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const workerDir = resolve(packageDir, '../worker');
const trackerArtifact = resolve(packageDir, '../tracker/dist/tracker-script.mjs');

const readVersion = (dir) => JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf-8')).version;

export function workerVersion() {
  return readVersion(workerDir);
}

/** Writes the bundle to `outfile`. Throws when the tracker artifact it embeds is missing. */
export async function bundleWorker(outfile) {
  if (!existsSync(trackerArtifact)) {
    throw new Error(
      'packages/tracker/dist/tracker-script.mjs is missing. Build through turbo ' +
        '(`npx turbo run build --filter=create-flarelytics`) or run `npm run build -w @flarelytics/tracker` first.',
    );
  }
  // The options wrangler's own bundler uses for a module worker, so the
  // prebuilt file behaves like `wrangler deploy` run from packages/worker.
  await build({
    entryPoints: [resolve(workerDir, 'src/index.ts')],
    outfile,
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
      js: `// Flarelytics worker ${workerVersion()}, prebuilt by create-flarelytics. Do not edit: re-run create-flarelytics to update.`,
    },
  });
}
