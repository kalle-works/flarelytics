import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, deployedWorkerVersion, inspectProjectDir } from '../src/project.js';
import { parseBaseConfig, renderWranglerToml, type ProjectSettings } from '../src/wrangler-config.js';

const exampleToml = readFileSync(
  fileURLToPath(new URL('../../worker/wrangler.toml.example', import.meta.url)),
  'utf-8',
);
const base = parseBaseConfig(exampleToml);
const settings: ProjectSettings = {
  workerName: 'my-analytics',
  accountId: 'abcdef0123456789abcdef0123456789',
  datasetName: 'my_site',
  allowedOrigins: ['https://mysite.com'],
  kvNamespaceIds: { SITE_CONFIG: '0123456789abcdef0123456789abcdef' },
  workersDev: true,
  extraVars: {},
};

describe('inspectProjectDir', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cli-project-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('starts a new project in a missing or empty directory', async () => {
    expect(await inspectProjectDir(join(dir, 'missing'), base)).toEqual({ kind: 'new' });
    expect(await inspectProjectDir(dir, base)).toEqual({ kind: 'new' });
  });

  // Never overwrite a wrangler project the user made themselves.
  it('refuses a directory with a wrangler.toml the CLI did not write', async () => {
    writeFileSync(join(dir, 'wrangler.toml'), exampleToml);
    expect(await inspectProjectDir(dir, base)).toMatchObject({ kind: 'refused' });
  });

  it('refuses a non-empty directory without a wrangler.toml', async () => {
    mkdirSync(join(dir, 'src'));
    expect(await inspectProjectDir(dir, base)).toMatchObject({ kind: 'refused' });
  });

  it('updates a generated project, with the last deployment record', async () => {
    writeFileSync(join(dir, 'wrangler.toml'), renderWranglerToml(base, settings));
    writeFileSync(join(dir, 'deployment.json'), '{"workerVersion":"0.2.0","url":"https://x.workers.dev"}');
    expect(await inspectProjectDir(dir, base)).toEqual({
      kind: 'update',
      settings,
      record: { workerVersion: '0.2.0', url: 'https://x.workers.dev' },
    });
  });
});

describe('compareVersions', () => {
  it('compares numerically, not as strings', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0);
    expect(compareVersions('0.2.0', '0.2.1')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });
});

describe('deployedWorkerVersion', () => {
  const record = { workerVersion: '0.2.0', url: 'https://x.workers.dev' };

  it('prefers what the live worker reports over the record', async () => {
    const fetchImpl = (async () => Response.json({ version: '0.3.0' })) as unknown as typeof fetch;
    expect(await deployedWorkerVersion(record, fetchImpl)).toBe('0.3.0');
  });

  it('falls back to the record when the worker is unreachable', async () => {
    const fetchImpl = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await deployedWorkerVersion(record, fetchImpl)).toBe('0.2.0');
  });
});
