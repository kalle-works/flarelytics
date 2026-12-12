import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unstable_readConfig } from 'wrangler';
import { REQUIRED_BINDINGS } from '../../worker/src/env';
import {
  type ProjectSettings,
  parseBaseConfig,
  readProjectSettings,
  renderWranglerToml,
} from '../src/wrangler-config.js';

const exampleToml = readFileSync(
  fileURLToPath(new URL('../../worker/wrangler.toml.example', import.meta.url)),
  'utf-8',
);
const base = parseBaseConfig(exampleToml);

const settings: ProjectSettings = {
  workerName: 'my-analytics',
  accountId: 'abcdef0123456789abcdef0123456789',
  datasetName: 'my_site',
  allowedOrigins: ['https://mysite.com', 'https://www.mysite.com'],
  kvNamespaceIds: { SITE_CONFIG: '0123456789abcdef0123456789abcdef' },
};

/** The config wrangler itself reads from the generated file. */
function readWithWrangler(toml: string) {
  const path = join(mkdtempSync(join(tmpdir(), 'cli-toml-')), 'wrangler.toml');
  writeFileSync(path, toml);
  return unstable_readConfig({ config: path });
}

describe('generated wrangler.toml', () => {
  const config = readWithWrangler(renderWranglerToml(base, settings));

  // A binding the worker reads but the generated file lacks only shows up as
  // a runtime crash in the user's account.
  for (const [type, required] of Object.entries(REQUIRED_BINDINGS)) {
    it(`declares exactly the ${type} the worker requires`, () => {
      const declared = (config[type as keyof typeof config] as Array<{ binding: string }>).map((b) => b.binding);
      expect(declared.sort()).toEqual([...required].sort());
    });
  }

  it('deploys the prebuilt worker as-is', () => {
    expect(config.main).toMatch(/[\\/]worker[\\/]index\.js$/);
    expect(config.no_bundle).toBe(true);
  });

  it('writes the user settings where the worker reads them', () => {
    expect(config.name).toBe('my-analytics');
    expect(config.account_id).toBe(settings.accountId);
    expect(config.kv_namespaces).toEqual([{ binding: 'SITE_CONFIG', id: settings.kvNamespaceIds.SITE_CONFIG }]);
    // v0 queries read FROM DATASET_NAME, /track writes through ANALYTICS: they must name the same dataset.
    expect(config.analytics_engine_datasets.find((b) => b.binding === 'ANALYTICS')?.dataset).toBe('my_site');
    expect(config.vars.DATASET_NAME).toBe('my_site');
    expect(config.vars.ALLOWED_ORIGINS).toBe('https://mysite.com,https://www.mysite.com');
  });

  it('keeps the pilot datasets under the names the worker example uses', () => {
    const fromExample = base.analytics_engine_datasets.filter((d) => d.binding !== 'ANALYTICS');
    expect(config.analytics_engine_datasets.filter((d) => d.binding !== 'ANALYTICS')).toEqual(fromExample);
  });

  // The tracker snippet and the health check use the workers.dev URL; once a
  // route exists wrangler would otherwise turn it off.
  it('keeps the workers.dev URL on, also with a custom route', () => {
    const withRoute = readWithWrangler(
      renderWranglerToml(base, { ...settings, routes: [{ pattern: 'stats.mysite.com', custom_domain: true }] }),
    );
    expect(withRoute.workers_dev).toBe(true);
  });

  // One origin for dashboard and API: sign-in works on the workers.dev URL
  // without a custom domain or COOKIE_DOMAIN.
  it('serves the prebuilt dashboard from the worker, which treats its own origin as the dashboard', () => {
    // Relative to wrangler.toml: where runDeploy copies the dashboard.
    expect(config.assets?.directory).toBe('dashboard');
    expect(config.vars.DASHBOARD_ORIGIN_MODE).toBe('same-origin');
  });

  it('leaves SSO unconfigured so the worker runs on the API key', () => {
    expect(Object.keys(config.vars).filter((k) => k.startsWith('OIDC_'))).toEqual([]);
  });

  it('refuses a binding id it was not given instead of writing a placeholder', () => {
    expect(() => renderWranglerToml(base, { ...settings, kvNamespaceIds: {} })).toThrow(/SITE_CONFIG/);
  });
});

describe('parseBaseConfig', () => {
  it('rejects a binding type the CLI cannot provision', () => {
    const withD1 = `${exampleToml}\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "x"\ndatabase_id = "y"\n`;
    expect(() => parseBaseConfig(withD1)).toThrow(/d1_databases/);
  });
});

describe('readProjectSettings', () => {
  it('reads back what a re-run needs to update the same deployment', () => {
    const custom = {
      ...settings,
      extraVars: { PUBLIC_STATS_SITES: 'mysite.com' },
      routes: [{ pattern: 'stats.mysite.com', custom_domain: true }],
      workersDev: false,
      previewUrls: false,
    };
    expect(readProjectSettings(renderWranglerToml(base, custom), base)).toEqual({ ok: true, value: custom });
  });

  // Values read back go into wrangler arguments and the regenerated file just
  // like typed input, so a hand-edited file gets the same checks.
  it.each([
    ['account_id', /^account_id = .*$/m, 'account_id = "not-an-account"'],
    ['ALLOWED_ORIGINS', /^ALLOWED_ORIGINS = .*$/m, 'ALLOWED_ORIGINS = "https://mysite.com/path"'],
    ['kv_namespaces SITE_CONFIG id', /^id = .*$/m, 'id = "x"'],
  ])('rejects an invalid %s in a generated wrangler.toml', (field, line, replacement) => {
    const edited = renderWranglerToml(base, settings).replace(line, replacement);
    const result = readProjectSettings(edited, base);
    expect(result).toMatchObject({ ok: false });
    expect(result && !result.ok && result.error).toContain(field);
  });

  it('does not claim a wrangler.toml the CLI did not write', () => {
    expect(readProjectSettings(exampleToml, base)).toBeNull();
  });
});
