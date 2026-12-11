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
  /** A key saved by an earlier run that stopped before showing it. */
  pendingApiKey?: string;
}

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
   * The pending key is on the worker (it has a QUERY_API_KEY), so the run
   * shows it. Otherwise the earlier upload never landed and the file is stale.
   */
  pendingKeyValid: boolean;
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
    pendingKeyValid: Boolean(facts.pendingApiKey) && secrets.includes('QUERY_API_KEY'),
  };
}

/**
 * The API key to show at the end: a newly generated one, else the key an
 * interrupted run saved (still valid), else none (the existing key is unchanged).
 */
export function keyToShow(
  generatedKey: string | undefined,
  pendingApiKey: string | undefined,
  pendingKeyValid: boolean,
): { key: string; source: 'new' | 'earlier-run' } | undefined {
  if (generatedKey) return { key: generatedKey, source: 'new' };
  if (pendingApiKey && pendingKeyValid) return { key: pendingApiKey, source: 'earlier-run' };
  return undefined;
}
