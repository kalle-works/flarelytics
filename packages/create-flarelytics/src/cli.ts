import * as p from '@clack/prompts';
import pc from 'picocolors';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAnalyticsEngineAccess } from './cloudflare.js';
import { REQUIRED_SECRETS, runDeploy, secretsToUpload } from './deploy.js';
import { parseApiToken, parseDatasetName, parseOrigins, parseWorkerName, type Parsed } from './validation.js';
import {
  type BaseConfig,
  type ProjectSettings,
  PRIMARY_DATASET_BINDING,
  kvBindings,
  kvNamespaceTitle,
  parseBaseConfig,
  readProjectSettings,
} from './wrangler-config.js';
import { type Account, type CommandRunner, WranglerError, listSecrets, login, runWrangler, whoami } from './wrangler.js';

const MIN_NODE_MAJOR = 22;

// dist/index.js sits next to dist/worker/ and one level below package.json.
const WORKER_BUNDLE = fileURLToPath(new URL('./worker/index.js', import.meta.url));
const EXAMPLE_TOML = fileURLToPath(new URL('./worker/wrangler.toml.example', import.meta.url));
const PACKAGE_JSON = fileURLToPath(new URL('../package.json', import.meta.url));

export const HELP = `
  ${pc.bold('create-flarelytics')} deploys a self-hosted Flarelytics worker to your Cloudflare account.

  ${pc.dim('Usage:')}
    npm create flarelytics@latest [project-directory]
    npx create-flarelytics [project-directory]

  Run it again in an existing project directory to update the worker to the
  version this CLI ships. Secrets and the API key are kept.

  ${pc.dim('Prerequisites:')}
    Node.js ${MIN_NODE_MAJOR}+, a Cloudflare account, and a Cloudflare API token with
    Account > Account Analytics > Read. Wrangler runs through npx; the CLI
    offers \`wrangler login\` when you are not logged in.

  ${pc.dim('Options:')}
    --help, -h       Show this help message
    --version, -v    Show version
`;

async function readVersion(): Promise<string> {
  try {
    return (JSON.parse(await readFile(PACKAGE_JSON, 'utf-8')) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function exitCancelled(): never {
  p.cancel('Setup cancelled.');
  process.exit(0);
}

function fail(message: string): never {
  p.log.error(message);
  p.outro(pc.red('Setup did not finish.'));
  process.exit(1);
}

/** clack's validate callback for one of the Parsed<T> parsers. */
function validator(parse: (v: string) => Parsed<unknown>) {
  return (value: string | undefined) => {
    const result = parse(value ?? '');
    return result.ok ? undefined : result.error;
  };
}

async function ask(options: Parameters<typeof p.text>[0]): Promise<string> {
  const value = await p.text(options);
  if (p.isCancel(value)) exitCancelled();
  return value;
}

async function ensureLoggedIn(run: CommandRunner, s: ReturnType<typeof p.spinner>) {
  s.start('Checking Cloudflare login (wrangler whoami)');
  let user = await whoami(run);
  if (user) {
    s.stop(`Logged in to Cloudflare${user.email ? ` as ${user.email}` : ''}`);
    return user;
  }
  s.stop('Wrangler is not logged in to Cloudflare');
  const doLogin = await p.confirm({ message: 'Log in now? This opens a browser window (wrangler login).' });
  if (p.isCancel(doLogin) || !doLogin) fail('Log in with `npx wrangler login`, then run create-flarelytics again.');
  if (!(await login(run))) fail('wrangler login failed.');
  user = await whoami(run);
  if (!user) fail('Still not logged in after wrangler login.');
  return user;
}

async function chooseAccount(accounts: Account[]): Promise<Account> {
  if (accounts.length === 0) fail('Your Cloudflare login has no accounts.');
  if (accounts.length === 1) {
    p.log.info(`Account: ${accounts[0].name} ${pc.dim(accounts[0].id)}`);
    return accounts[0];
  }
  const id = await p.select({
    message: 'Cloudflare account to deploy to',
    options: accounts.map((a) => ({ value: a.id, label: a.name, hint: a.id })),
  });
  if (p.isCancel(id)) exitCancelled();
  return accounts.find((a) => a.id === id)!;
}

type ProjectState = { kind: 'new' } | { kind: 'update'; settings: ProjectSettings };

async function inspectProjectDir(dir: string, base: BaseConfig): Promise<ProjectState> {
  if (!existsSync(dir)) return { kind: 'new' };
  const entries = await readdir(dir);
  if (entries.length === 0) return { kind: 'new' };
  const tomlPath = join(dir, 'wrangler.toml');
  if (entries.includes('wrangler.toml')) {
    const settings = readProjectSettings(await readFile(tomlPath, 'utf-8'), base);
    if (settings) return { kind: 'update', settings };
  }
  fail(`${dir} is not empty and is not a create-flarelytics project. Pick a new directory.`);
}

async function askNewProjectSettings(account: Account, base: BaseConfig): Promise<Omit<ProjectSettings, 'kvNamespaceIds'>> {
  const workerName = await ask({
    message: 'Worker name',
    placeholder: base.name,
    defaultValue: base.name,
    validate: (v) => (v ? validator(parseWorkerName)(v) : undefined),
  });
  const primary = base.analytics_engine_datasets.find((d) => d.binding === PRIMARY_DATASET_BINDING)!;
  const datasetName = await ask({
    message: 'Analytics Engine dataset name',
    placeholder: primary.dataset,
    defaultValue: primary.dataset,
    validate: (v) => (v ? validator(parseDatasetName)(v) : undefined),
  });
  const origins = await ask({
    message: 'Origins of the sites that send events (comma-separated)',
    placeholder: 'https://mysite.com,https://www.mysite.com',
    validate: validator(parseOrigins),
  });
  const parsedOrigins = parseOrigins(origins);
  if (!parsedOrigins.ok) fail(parsedOrigins.error);
  return {
    workerName: workerName.trim(),
    accountId: account.id,
    datasetName: datasetName.trim(),
    allowedOrigins: parsedOrigins.value,
  };
}

async function askApiToken(accountId: string): Promise<string> {
  p.log.info(
    'The worker reads your analytics through the Analytics Engine SQL API.\n' +
      'Create an API token with Account > Account Analytics > Read at\n' +
      'https://dash.cloudflare.com/profile/api-tokens',
  );
  for (;;) {
    const token = await p.password({ message: 'Cloudflare API token (CF_API_TOKEN)', validate: validator(parseApiToken) });
    if (p.isCancel(token)) exitCancelled();
    const access = await checkAnalyticsEngineAccess(token.trim(), accountId);
    if (access.ok) return token.trim();
    p.log.error(`That token cannot query Analytics Engine in this account (${access.error}). Try another one.`);
  }
}

export async function main(argv: string[], run: CommandRunner = runWrangler): Promise<void> {
  const version = await readVersion();
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`  create-flarelytics v${version}\n${HELP}`);
    return;
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    console.log(version);
    return;
  }
  const unknownFlag = argv.find((a) => a.startsWith('-'));
  if (unknownFlag) {
    console.error(`Unknown option ${unknownFlag}. Run create-flarelytics --help.`);
    process.exit(1);
  }

  p.intro(`${pc.bold('create-flarelytics')} ${pc.dim(`v${version}`)}`);

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (nodeMajor < MIN_NODE_MAJOR) fail(`Node.js ${process.version} found; Flarelytics needs Node.js ${MIN_NODE_MAJOR} or newer.`);
  if (!existsSync(WORKER_BUNDLE) || !existsSync(EXAMPLE_TOML)) {
    fail('The prebuilt worker is missing from this package (dist/worker/). Reinstall create-flarelytics, or run `npm run build` in a checkout.');
  }
  const base = parseBaseConfig(await readFile(EXAMPLE_TOML, 'utf-8'));

  const s = p.spinner();
  try {
    const user = await ensureLoggedIn(run, s);

    const dirArg = argv[0];
    const projectDir = resolve(
      dirArg ?? (await ask({ message: 'Project directory', placeholder: './flarelytics', defaultValue: './flarelytics' })),
    );
    const state = await inspectProjectDir(projectDir, base);

    let settings: ProjectSettings;
    if (state.kind === 'update') {
      settings = state.settings;
      if (!user.accounts.some((a) => a.id === settings.accountId)) {
        fail(`This project deploys to account ${settings.accountId}, which your Cloudflare login cannot access.`);
      }
      p.log.info(
        `Updating ${pc.bold(settings.workerName)} in ${projectDir}\n` +
          `Origins: ${settings.allowedOrigins.join(', ')} ${pc.dim('(edit ALLOWED_ORIGINS in wrangler.toml to change)')}`,
      );
    } else {
      const account = await chooseAccount(user.accounts);
      settings = { ...(await askNewProjectSettings(account, base)), kvNamespaceIds: {} };
    }

    s.start(`Looking for an existing worker named ${settings.workerName}`);
    const existingSecrets = await listSecrets(run, settings.accountId, settings.workerName);
    s.stop(existingSecrets ? `Worker ${settings.workerName} exists` : `No worker named ${settings.workerName} yet`);
    if (state.kind === 'new' && existingSecrets) {
      const overwrite = await p.confirm({
        message: `A worker named ${settings.workerName} already exists in this account. Replace its code with Flarelytics? Its secrets are kept.`,
        initialValue: false,
      });
      if (p.isCancel(overwrite) || !overwrite) exitCancelled();
    }

    const missing = REQUIRED_SECRETS.filter((name) => !(existingSecrets ?? []).includes(name));
    const apiToken = missing.includes('CF_API_TOKEN') ? await askApiToken(settings.accountId) : undefined;
    const secrets = secretsToUpload(existingSecrets ?? [], { accountId: settings.accountId, apiToken });

    if (state.kind === 'new') {
      const kvTitles = kvBindings(base).map((b) => kvNamespaceTitle(settings.workerName, b));
      p.note(
        [
          `Worker            ${settings.workerName}`,
          `KV namespaces     ${kvTitles.join(', ')} (created unless they exist)`,
          `Analytics Engine  ${settings.datasetName} + ${base.analytics_engine_datasets.length - 1} pilot datasets (created on first write)`,
          `Secrets           ${Object.keys(secrets).join(', ')}`,
          `Project files     ${projectDir}`,
        ].join('\n'),
        'This creates in your Cloudflare account',
      );
      const go = await p.confirm({ message: 'Create and deploy?' });
      if (p.isCancel(go) || !go) exitCancelled();
    }

    s.start('Deploying');
    const result = await runDeploy(
      { projectDir, base, settings, secrets },
      {
        run,
        fetch,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        workerBundle: WORKER_BUNDLE,
        onStep: (message) => s.message(message),
      },
    );
    s.stop(`Deployed ${settings.workerName}`);

    const url = result.url;
    if (!url) {
      p.log.warn(
        'Wrangler did not print a workers.dev URL, so /health was not checked. Enable the workers.dev route ' +
          'or add a custom domain under [[routes]] in wrangler.toml and run create-flarelytics again.',
      );
    } else if (result.health?.ok) {
      p.log.success(`Health check passed: ${url}/health`);
    } else {
      p.log.warn(
        `Health check did not pass (HTTP ${result.health?.status ?? 0}). ${result.health?.body ?? ''}\n` +
          `Check again in a minute: curl ${url}/health`,
      );
    }

    const workerUrl = url ?? 'https://<your-worker-url>';
    const site = new URL(settings.allowedOrigins[0]).hostname;
    const apiKey = secrets.QUERY_API_KEY;
    const lines = [
      `${pc.bold('Worker URL')}  ${workerUrl}`,
      apiKey
        ? `${pc.bold('API key')}     ${apiKey}\n            ${pc.yellow('Save it now: it is not stored anywhere and is not shown again.')}`
        : `${pc.bold('API key')}     unchanged (QUERY_API_KEY was already set)`,
      '',
      'Add the tracker to every page of your site:',
      '',
      `  ${pc.cyan(`<script defer src="${workerUrl}/tracker.js"></script>`)}`,
      '',
      'Query your data:',
      '',
      `  curl -H "X-API-Key: ${apiKey ?? '<your API key>'}" \\`,
      `    "${workerUrl}/query?q=top-pages&period=7d&site=${site}"`,
      '',
      `Or try queries in the browser: ${pc.cyan('https://flarelytics.dev/docs/playground')}`,
    ];
    p.note(lines.join('\n'), 'Flarelytics is live');
    p.outro(`Project: ${projectDir}. Run create-flarelytics there again to update.`);
  } catch (err) {
    s.stop('Stopped');
    if (err instanceof WranglerError) fail(err.message);
    throw err;
  }
}
