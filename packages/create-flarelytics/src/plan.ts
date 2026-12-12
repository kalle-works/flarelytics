/**
 * The decisions a run makes before it deploys, as a pure function of what it
 * found. cli.ts asks the questions and acts on the answers.
 */
import { compareVersions } from './project.js';

export interface RunFacts {
  project: 'new' | 'update';
  /** deployment.json exists: a deploy of this project succeeded before. */
  deployedBefore: boolean;
  /** Secret names on the worker; null when no worker of that name exists. */
  existingSecrets: readonly string[] | null;
  bundledVersion: string;
  /** What the running worker reports, if known. */
  deployedVersion?: string;
  /** Names of the vars in the project's existing wrangler.toml (empty for a new project). */
  existingVars?: readonly string[];
}

/**
 * Vars of the old split setup (dashboard on its own origin). The CLI now
 * deploys the dashboard with the worker in same-origin mode, where the worker
 * ignores both.
 */
export const SPLIT_DASHBOARD_VARS = ['DASHBOARD_URL', 'COOKIE_DOMAIN'] as const;

/** Every question defaults to No. No to `add-visitor-salt` skips the salt; No to the others cancels. */
export type Question =
  | { kind: 'replace-existing-worker' }
  | { kind: 'recreate-missing-worker' }
  | { kind: 'downgrade'; deployed: string; bundled: string }
  | { kind: 'add-visitor-salt' };

export interface RunPlan {
  questions: Question[];
  /**
   * Show what will be created in the account and ask to go ahead: for a new
   * project, and for one whose first deploy never finished.
   */
  confirmCreate: boolean;
  /**
   * Split-dashboard vars an existing project still sets. They no longer have
   * any effect; see splitDashboardWarning for what to tell the user.
   */
  ignoredSplitDashboardVars: string[];
}

/** The update warning for a project that still carries split-dashboard vars. */
export function splitDashboardWarning(vars: readonly string[]): string {
  return (
    `This project's wrangler.toml sets ${vars.join(' and ')}. The dashboard now ships with the worker and is served at ` +
    'the worker URL, so these settings are ignored. A separately hosted dashboard (Cloudflare Pages, for example) ' +
    'can no longer sign in to this worker. Everyone must sign in again at the worker URL, because the session ' +
    'cookie is now host-only. The vars are kept in wrangler.toml; remove them to stop this warning.'
  );
}

export function planRun(facts: RunFacts): RunPlan {
  const questions: Question[] = [];
  const workerExists = facts.existingSecrets !== null;

  // A new project must not silently take over a worker someone already runs.
  if (facts.project === 'new' && workerExists) questions.push({ kind: 'replace-existing-worker' });

  // A project that deployed before lost its worker: recreating it means a
  // new API key. If it never deployed (the first deploy failed before the
  // worker existed), carry on as a new project without asking.
  if (facts.project === 'update' && !workerExists && facts.deployedBefore) {
    questions.push({ kind: 'recreate-missing-worker' });
  }

  if (
    facts.project === 'update' &&
    facts.deployedVersion &&
    compareVersions(facts.bundledVersion, facts.deployedVersion) < 0
  ) {
    questions.push({ kind: 'downgrade', deployed: facts.deployedVersion, bundled: facts.bundledVersion });
  }

  // Without VISITOR_SALT the worker hashes visitors with QUERY_API_KEY;
  // adding a salt changes every visitor hash from now on.
  const secrets = facts.existingSecrets ?? [];
  if (secrets.includes('QUERY_API_KEY') && !secrets.includes('VISITOR_SALT')) {
    questions.push({ kind: 'add-visitor-salt' });
  }

  return {
    questions,
    confirmCreate: facts.project === 'new' || (!workerExists && !facts.deployedBefore),
    ignoredSplitDashboardVars:
      facts.project === 'update' ? SPLIT_DASHBOARD_VARS.filter((name) => facts.existingVars?.includes(name)) : [],
  };
}

export interface KeyDisplay {
  show?: { key: string; source: 'new' | 'earlier-run' };
  /** Delete pending-api-key once the run has finished. */
  clearSavedKey: boolean;
  notice?: 'saved-key-rejected' | 'saved-key-unverified';
}

/**
 * What to do with the API key at the end of a deploy. A newly generated key
 * is shown. Otherwise a key an interrupted run saved is shown only if the
 * worker accepts it; a rejected one is stale and dropped; one that could not
 * be checked is kept for the next run.
 */
export function keyDisplay(
  generatedKey: string | undefined,
  savedKey: string | undefined,
  savedKeyStatus: 'accepted' | 'rejected' | 'unknown' | undefined,
): KeyDisplay {
  if (generatedKey) return { show: { key: generatedKey, source: 'new' }, clearSavedKey: true };
  if (!savedKey) return { clearSavedKey: false };
  if (savedKeyStatus === 'accepted') return { show: { key: savedKey, source: 'earlier-run' }, clearSavedKey: true };
  if (savedKeyStatus === 'rejected') return { clearSavedKey: true, notice: 'saved-key-rejected' };
  return { clearSavedKey: false, notice: 'saved-key-unverified' };
}
