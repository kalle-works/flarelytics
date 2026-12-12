// Runs turbo with PUBLIC_API_BASE defaulting to "same-origin" (the dashboard the
// worker serves itself), so `npm run build` and `npm run check` work without
// the variable on every platform. An explicit PUBLIC_API_BASE is left alone.
// Usage: node scripts/with-default-api-base.mjs <turbo args...>
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const turboBin = join(dirname(createRequire(import.meta.url).resolve('turbo/package.json')), 'bin', 'turbo');
const env = { ...process.env };
if (!env.PUBLIC_API_BASE?.trim()) env.PUBLIC_API_BASE = 'same-origin';

const result = spawnSync(process.execPath, [turboBin, ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
  shell: false,
});
if (result.error) {
  console.error(`Could not run turbo: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
