import pc from 'picocolors';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAnalyticsEngineAccess } from './cloudflare.js';
import {
  PENDING_API_KEY,
  REQUIRED_SECRETS,
  checkApiKey,
  clearPendingApiKey,
  readPendingApiKey,
  runDeploy,
  secretsToUpload,
} from './deploy.js';
import { ExitGuard } from './exit-guard.js';
import { type Question, keyDisplay, planRun, splitDashboardWarning } from './plan.js';
import { deployedWorkerVersion, inspectProjectDir } from './project.js';
import { CANCEL, type Cancel, type Ui, clackUi } from './ui.js';
import { parseApiToken, parseDatasetName, parseOrigins, parseWorkerName, type Parsed } from './validation.js';
import {
  type BaseConfig,
  type ProjectSettings,
  PRIMARY_DATASET_BINDING,
  kvBindings,
  kvNamespaceTitle,
  parseBaseConfig,
} from './wrangler-config.js';
import { type Account, type CommandRunner, UserFacingError, listSecrets, login, runWrangler, whoami } from './wrangler.js';

const MIN_NODE_MAJOR = 22;

export const HELP = `
  ${pc.bold('create-flarelytics')} deploys a self-hosted Flarelytics worker to your Cloudflare account.
  The worker also serves the dashboard, so both live at one URL.

  ${pc.dim('Usage:')}
    npm create flarelytics@latest [project-directory]
    npx create-flarelytics@latest [project-directory]

  Run it again in an existing project directory to update the worker and the
  dashboard to the version this CLI ships. Secrets and the API key are kept.

  ${pc.dim('Prerequisites:')}
    Node.js ${MIN_NODE_MAJOR}+, a Cloudflare account, and a Cloudflare API token with
    Account > Account Analytics > Read. Wrangler runs through npm exec; the CLI
    offers \`wrangler login\` when you are not logged in.

  ${pc.dim('Options:')}
    --help, -h       Show this help message
    --version, -v    Show version
`;

export interface CliFiles {
  workerBundle: string;
  /** The prebuilt same-origin dashboard (dist/dashboard/). */
  dashboardAssets: string;
  exampleToml: string;
  workerMeta: string;
  packageJson: string;
}

export interface CliDeps {
  run: CommandRunner;
  ui: Ui;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  /** Ends the process. Tests make it throw. */
  exit: (code: number) => never;
  /** Created and installed on the process when omitted. */
  guard?: ExitGuard;
  files: CliFiles;
  nodeVersion: string;
  print: (text: string) => void;
}

// dist/index.js sits next to dist/worker/ and dist/dashboard/, one level below package.json.
const defaultFiles = (): CliFiles => ({
  workerBundle: fileURLToPath(new URL('./worker/index.js', import.meta.url)),
  dashboardAssets: fileURLToPath(new URL('./dashboard', import.meta.url)),
  exampleToml: fileURLToPath(new URL('./worker/wrangler.toml.example', import.meta.url)),
  workerMeta: fileURLToPath(new URL('./worker/meta.json', import.meta.url)),
  packageJson: fileURLToPath(new URL('../package.json', import.meta.url)),
});

const defaultDeps = (): CliDeps => ({
  run: runWrangler,
  ui: clackUi,
  fetch: (...args) => fetch(...args),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  exit: (code) => process.exit(code),
  files: defaultFiles(),
  nodeVersion: process.versions.node,
  print: (text) => console.log(text),
});

/** Thrown instead of printing or prompting once a signal is ending the process. */
class ExitInProgress extends Error {}

/**
 * The Ui, silenced once a signal arrived: the guard is stopping wrangler and
 * will exit, so nothing may print a misleading error or ask a question.
 */
function silencedOnExit(ui: Ui, exiting: () => boolean): Ui {
  const wrapped = {} as Record<string, unknown>;
  for (const [name, method] of Object.entries(ui) as Array<[string, (...args: unknown[]) => unknown]>) {
    wrapped[name] = (...args: unknown[]) => {
      if (exiting()) throw new ExitInProgress();
      return method(...args);
    };
  }
  return wrapped as unknown as Ui;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf-8')) as T;
  } catch {
    return null;
  }
}

/** clack's validate callback for one of the Parsed<T> parsers. */
function validator(parse: (v: string) => Parsed<unknown>) {
  return (value: string | undefined) => {
    const result = parse(value ?? '');
    return result.ok ? undefined : result.error;
  };
}

export async function main(argv: string[], overrides: Partial<CliDeps> = {}): Promise<void> {
  const deps = { ...defaultDeps(), ...overrides };
  const version = (await readJson<{ version?: string }>(deps.files.packageJson))?.version ?? '0.0.0';
  if (argv.includes('--help') || argv.includes('-h')) {
    deps.print(`  create-flarelytics v${version}\n${HELP}`);
    return;
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    deps.print(version);
    return;
  }
  const unknownFlag = argv.find((a) => a.startsWith('-'));
  if (unknownFlag) {
    deps.ui.error(`Unknown option ${unknownFlag}. Run create-flarelytics --help.`);
    deps.exit(1);
  }
  const guard = deps.guard ?? new ExitGuard().install();
  await new Setup(deps, guard, version).run(argv[0]);
}

class Setup {
  private readonly ui: Ui;

  constructor(
    private readonly deps: CliDeps,
    private readonly guard: ExitGuard,
    private readonly version: string,
  ) {
    this.ui = silencedOnExit(deps.ui, () => guard.exiting);
  }

  private fail(message: string): never {
    this.ui.error(message);
    this.ui.outro(pc.red('Setup did not finish.'));
    return this.deps.exit(1);
  }

  private cancelled(): never {
    this.ui.cancel('Setup cancelled.');
    return this.deps.exit(0);
  }

  private answer<T>(value: T | Cancel): T {
    if (value === CANCEL) this.cancelled();
    return value as T;
  }

  private async ask(options: Parameters<Ui['text']>[0]): Promise<string> {
    return this.answer(await this.ui.text(options));
  }

  private async askYesNo(message: string, initialValue: boolean): Promise<boolean> {
    return this.answer(await this.ui.confirm({ message, initialValue }));
  }

  async run(dirArg: string | undefined): Promise<void> {
    try {
      await this.setup(dirArg);
    } catch (err) {
      // A signal is ending the process: wrangler was stopped on purpose, so
      // its failure is not news. The guard exits once wrangler is gone.
      if (err instanceof ExitInProgress || this.guard.exiting) return new Promise<never>(() => {});
      if (err instanceof UserFacingError) this.fail(err.message);
      throw err;
    }
  }

  private async setup(dirArg: string | undefined): Promise<void> {
    const { ui, deps, guard } = this;
    ui.intro(`${pc.bold('create-flarelytics')} ${pc.dim(`v${this.version}`)}`);

    const nodeMajor = Number(deps.nodeVersion.split('.')[0]);
    if (nodeMajor < MIN_NODE_MAJOR) {
      this.fail(`Node.js ${deps.nodeVersion} found; Flarelytics needs Node.js ${MIN_NODE_MAJOR} or newer.`);
    }
    const meta = await readJson<{ workerVersion?: string }>(deps.files.workerMeta);
    if (!existsSync(deps.files.workerBundle) || !existsSync(deps.files.exampleToml) || !meta?.workerVersion) {
      this.fail('The prebuilt worker is missing from this package (dist/worker/). Reinstall create-flarelytics, or run `npm run build` in a checkout.');
    }
    if (!existsSync(join(deps.files.dashboardAssets, 'index.html'))) {
      this.fail('The prebuilt dashboard is missing from this package (dist/dashboard/). Reinstall create-flarelytics, or run `npm run build` in a checkout.');
    }
    const bundledVersion = meta.workerVersion;
    const base = parseBaseConfig(await readFile(deps.files.exampleToml, 'utf-8'));

    const user = await this.ensureLoggedIn();

    const projectDir = resolve(
      dirArg ?? (await this.ask({ message: 'Project directory', placeholder: './flarelytics', defaultValue: './flarelytics' })),
    );
    const state = await inspectProjectDir(projectDir, base);
    if (state.kind === 'refused') this.fail(state.reason);

    let settings: ProjectSettings;
    if (state.kind === 'update') {
      settings = state.settings;
      if (!user.accounts.some((a) => a.id === settings.accountId)) {
        this.fail(`This project deploys to account ${settings.accountId}, which your Cloudflare login cannot access.`);
      }
      ui.info(
        `Updating ${pc.bold(settings.workerName)} in ${projectDir} to worker ${bundledVersion}\n` +
          `Origins: ${settings.allowedOrigins.join(', ')} ${pc.dim('(edit ALLOWED_ORIGINS in wrangler.toml to change)')}`,
      );
    } else {
      settings = await this.askNewProjectSettings(await this.chooseAccount(user.accounts), base);
    }

    ui.step(`Looking for an existing worker named ${settings.workerName}`);
    const existingSecrets = await listSecrets(deps.run, settings.accountId, settings.workerName);
    ui.info(existingSecrets ? `Worker ${settings.workerName} exists` : `No worker named ${settings.workerName} yet`);

    const savedKey = await readPendingApiKey(projectDir);
    const plan = planRun({
      project: state.kind,
      deployedBefore: state.kind === 'update' && state.record !== null,
      existingSecrets,
      bundledVersion,
      deployedVersion: state.kind === 'update' ? await deployedWorkerVersion(state.record, deps.fetch) : undefined,
      existingVars: Object.keys(settings.extraVars ?? {}),
    });
    if (plan.ignoredSplitDashboardVars.length > 0) ui.warn(splitDashboardWarning(plan.ignoredSplitDashboardVars));

    const skip: string[] = [];
    for (const question of plan.questions) {
      if (question.kind === 'add-visitor-salt') {
        const addSalt = await this.askYesNo(
          'This worker has no VISITOR_SALT and hashes visitors with its API key. Add a dedicated salt? ' +
            "Unique-visitor counts restart from now (today's are split).",
          false,
        );
        if (!addSalt) skip.push('VISITOR_SALT');
        continue;
      }
      if (!(await this.askYesNo(questionText(question, settings), false))) this.cancelled();
    }

    const missing = REQUIRED_SECRETS.filter((name) => !(existingSecrets ?? []).includes(name) && !skip.includes(name));
    const apiToken = missing.includes('CF_API_TOKEN') ? await this.askApiToken(settings.accountId) : undefined;
    const secrets = secretsToUpload(existingSecrets ?? [], { accountId: settings.accountId, apiToken, skip });
    // Origins are normalized by parseOrigins, so this cannot throw after the deploy.
    const site = new URL(settings.allowedOrigins[0]).hostname;

    if (plan.confirmCreate) {
      const kvTitles = kvBindings(base).map((b) => kvNamespaceTitle(settings.workerName, b));
      ui.note(
        [
          `Worker            ${settings.workerName} (worker ${bundledVersion}, serves the dashboard)`,
          `KV namespaces     ${kvTitles.join(', ')} (created unless they exist)`,
          `Analytics Engine  ${settings.datasetName} + ${base.analytics_engine_datasets.length - 1} pilot datasets (created on first write)`,
          `Secrets           ${Object.keys(secrets).join(', ') || 'none'}`,
          `Project files     ${projectDir}`,
        ].join('\n'),
        'This creates in your Cloudflare account',
      );
      if (!(await this.askYesNo('Create and deploy?', true))) this.cancelled();
    }

    // runDeploy hands a new key to the guard just before uploading it, so it
    // is shown however the process ends from then on.
    ui.step(`Deploying ${settings.workerName}`);
    const result = await runDeploy(
      { projectDir, base, settings, secrets },
      {
        run: deps.run,
        fetch: deps.fetch,
        sleep: deps.sleep,
        workerBundle: deps.files.workerBundle,
        workerVersion: bundledVersion,
        dashboardAssets: deps.files.dashboardAssets,
        guard,
        onStep: (message) => ui.step(message),
      },
    );

    const url = result.url;
    if (!url) {
      ui.warn(
        'Wrangler did not print a workers.dev URL, so /health was not checked. Register a workers.dev subdomain ' +
          'in the Cloudflare dashboard (Workers & Pages), or add a custom domain under [[routes]] in wrangler.toml, then run create-flarelytics again.',
      );
    } else if (result.health?.ok) {
      ui.success(`Health check passed: ${url}/health`);
    } else {
      ui.warn(
        `Health check did not pass (HTTP ${result.health?.status ?? 0}). ${result.health?.body ?? ''}\n` +
          `Check again in a minute: curl ${url}/health`,
      );
    }

    const generatedKey = secrets.QUERY_API_KEY;
    const savedKeyStatus =
      !generatedKey && savedKey ? (url ? await checkApiKey(url, savedKey, deps.fetch) : 'unknown') : undefined;
    const display = keyDisplay(generatedKey, savedKey, savedKeyStatus);
    const savedKeyFile = join(projectDir, PENDING_API_KEY);
    if (display.notice === 'saved-key-rejected') {
      ui.warn(`The API key saved in ${savedKeyFile} by an earlier run is no longer valid on the worker, so it was deleted.`);
    } else if (display.notice === 'saved-key-unverified') {
      ui.warn(
        `An earlier run saved an API key in ${savedKeyFile}, but the worker could not be asked whether it is still valid. ` +
          'The file is kept; run create-flarelytics again once the worker is reachable.',
      );
    }

    const workerUrl = url ?? 'https://<your-worker-url>';
    const apiKey = display.show?.key;
    const keyNote =
      display.show?.source === 'earlier-run'
        ? 'Set by an earlier run that stopped before showing it. Save it now: it is not shown again.'
        : 'Save it now: it is not stored anywhere and is not shown again.';
    const lines = [
      `${pc.bold('Dashboard')}   ${workerUrl}/  ${pc.dim('(sign in with the API key)')}`,
      `${pc.bold('Worker URL')}  ${workerUrl}`,
      apiKey
        ? `${pc.bold('API key')}     ${apiKey}\n            ${pc.yellow(keyNote)}`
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
    ui.note(lines.join('\n'), 'Flarelytics is live');
    guard.apiKeyShown();
    if (display.clearSavedKey) await clearPendingApiKey(projectDir);
    ui.outro(`Project: ${projectDir}. Run create-flarelytics there again to update.`);
  }

  private async ensureLoggedIn() {
    const { ui, deps } = this;
    ui.step('Checking Cloudflare login (wrangler whoami)');
    let user = await whoami(deps.run);
    if (user) {
      ui.info(`Logged in to Cloudflare${user.email ? ` as ${user.email}` : ''}`);
      return user;
    }
    ui.warn('Wrangler is not logged in to Cloudflare');
    if (!(await this.askYesNo('Log in now? This opens a browser window (wrangler login).', true))) {
      this.fail('Log in with `npx wrangler login`, then run create-flarelytics again.');
    }
    if (!(await login(deps.run))) this.fail('wrangler login failed.');
    user = await whoami(deps.run);
    if (!user) this.fail('Still not logged in after wrangler login.');
    return user;
  }

  private async chooseAccount(accounts: Account[]): Promise<Account> {
    if (accounts.length === 0) this.fail('Your Cloudflare login has no accounts.');
    if (accounts.length === 1) {
      this.ui.info(`Account: ${accounts[0].name} ${pc.dim(accounts[0].id)}`);
      return accounts[0];
    }
    const id = this.answer(
      await this.ui.select({
        message: 'Cloudflare account to deploy to',
        options: accounts.map((a) => ({ value: a.id, label: a.name, hint: a.id })),
      }),
    );
    return accounts.find((a) => a.id === id)!;
  }

  private async askNewProjectSettings(account: Account, base: BaseConfig): Promise<ProjectSettings> {
    const workerName = await this.ask({
      message: 'Worker name',
      placeholder: base.name,
      defaultValue: base.name,
      validate: (v) => (v ? validator(parseWorkerName)(v) : undefined),
    });
    const primary = base.analytics_engine_datasets.find((d) => d.binding === PRIMARY_DATASET_BINDING)!;
    const datasetName = await this.ask({
      message: 'Analytics Engine dataset name',
      placeholder: primary.dataset,
      defaultValue: primary.dataset,
      validate: (v) => (v ? validator(parseDatasetName)(v) : undefined),
    });
    const origins = await this.ask({
      message: 'Origins of the sites that send events (comma-separated)',
      placeholder: 'https://mysite.com,https://www.mysite.com',
      validate: validator(parseOrigins),
    });
    const parsedOrigins = parseOrigins(origins);
    if (!parsedOrigins.ok) this.fail(parsedOrigins.error);
    return {
      workerName: workerName.trim(),
      accountId: account.id,
      datasetName: datasetName.trim(),
      allowedOrigins: parsedOrigins.value,
      kvNamespaceIds: {},
    };
  }

  private async askApiToken(accountId: string): Promise<string> {
    this.ui.info(
      'The worker reads your analytics through the Analytics Engine SQL API.\n' +
        'Create an API token with Account > Account Analytics > Read at\n' +
        'https://dash.cloudflare.com/profile/api-tokens',
    );
    for (;;) {
      const token = this.answer(
        await this.ui.password({ message: 'Cloudflare API token (CF_API_TOKEN)', validate: validator(parseApiToken) }),
      ).trim();
      const access = await checkAnalyticsEngineAccess(token, accountId, this.deps.fetch);
      if (access.ok) return token;
      this.ui.error(`That token cannot query Analytics Engine in this account (${access.error}). Try another one.`);
    }
  }
}

function questionText(question: Exclude<Question, { kind: 'add-visitor-salt' }>, settings: ProjectSettings): string {
  switch (question.kind) {
    case 'replace-existing-worker':
      return `A worker named ${settings.workerName} already exists in this account. Replace its code with Flarelytics? Its secrets are kept.`;
    case 'recreate-missing-worker':
      return (
        `This project's worker ${settings.workerName} was not found in account ${settings.accountId}. ` +
        'Create it again with a new API key? The old key will not work.'
      );
    case 'downgrade':
      return `The deployed worker is ${question.deployed}, newer than the ${question.bundled} this CLI ships. Downgrade it?`;
  }
}
