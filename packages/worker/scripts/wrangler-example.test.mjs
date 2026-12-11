import { describe, it, expect } from 'vitest';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unstable_readConfig } from 'wrangler';
import { REQUIRED_BINDINGS } from '../src/env';

// A first-time self-hoster copies wrangler.toml.example and deploys it. A
// binding the code needs but the example lacks only fails at runtime
// ("Cannot read properties of undefined"), so compare both directions.
const examplePath = fileURLToPath(new URL('../wrangler.toml.example', import.meta.url));
// wrangler picks the parser from the file extension, so read a .toml copy.
const copyPath = join(mkdtempSync(join(tmpdir(), 'wrangler-example-')), 'wrangler.toml');
copyFileSync(examplePath, copyPath);
const config = unstable_readConfig({ config: copyPath });

const declared = {
  analytics_engine_datasets: config.analytics_engine_datasets.map((b) => b.binding),
  kv_namespaces: config.kv_namespaces.map((b) => b.binding),
};

describe('wrangler.toml.example', () => {
  for (const [type, required] of Object.entries(REQUIRED_BINDINGS)) {
    it(`declares exactly the ${type} the worker requires`, () => {
      expect([...declared[type]].sort()).toEqual([...required].sort());
    });
  }

  it('declares no binding type the worker does not use', () => {
    expect(config.d1_databases).toEqual([]);
    expect(config.queues.producers ?? []).toEqual([]);
    expect(config.r2_buckets).toEqual([]);
  });
});
