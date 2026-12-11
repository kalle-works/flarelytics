import { main } from './cli.js';

main(process.argv.slice(2)).catch((err) => {
  console.error('Unexpected error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
