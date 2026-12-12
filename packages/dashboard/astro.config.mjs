import { defineConfig } from 'astro/config';
import { buildTimeWorker } from './src/lib/worker-origin.ts';

/**
 * Resolves the worker the pages talk to from the PUBLIC_API_BASE environment
 * variable and exposes it to them as __FLARELYTICS_WORKER__. `astro build`
 * fails without it, whatever NODE_ENV or --mode say; the dev server and
 * `astro check` default to http://localhost:8787.
 */
function workerApiBase() {
  return {
    name: 'flarelytics:worker-api-base',
    hooks: {
      'astro:config:setup': ({ command, updateConfig }) => {
        const worker = buildTimeWorker(process.env.PUBLIC_API_BASE, command === 'build');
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
