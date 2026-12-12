import { defineConfig } from 'astro/config';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { buildTimeWorker, publicApiBase } from './src/lib/worker-origin.ts';

/**
 * Resolves the worker the pages talk to from PUBLIC_API_BASE (the environment,
 * else the package's .env files) and exposes it to them as
 * __FLARELYTICS_WORKER__. `astro build` fails without it, whatever NODE_ENV or
 * --mode say; the dev server and `astro check` default to http://localhost:8787.
 */
function workerApiBase() {
  return {
    name: 'flarelytics:worker-api-base',
    hooks: {
      'astro:config:setup': ({ command, config, updateConfig }) => {
        const mode = command === 'build' ? 'production' : 'development';
        const fileEnv = loadEnv(mode, fileURLToPath(config.root), 'PUBLIC_');
        const worker = buildTimeWorker(publicApiBase(process.env, fileEnv), command === 'build');
        updateConfig({ vite: { define: { __FLARELYTICS_WORKER__: JSON.stringify(worker) } } });
      },
    },
  };
}

export default defineConfig({
  // Astro 7 defaults to JSX whitespace rules, which drop the spaces between inline elements.
  compressHTML: true,
  output: 'static',
  integrations: [workerApiBase()],
});
