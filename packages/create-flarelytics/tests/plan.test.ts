import { describe, it, expect } from 'vitest';
import { type RunFacts, keyDisplay, planRun } from '../src/plan.js';

const ALL_SECRETS = ['QUERY_API_KEY', 'VISITOR_SALT', 'SESSION_SECRET', 'CF_API_TOKEN', 'CF_ACCOUNT_ID'];
const facts = (overrides: Partial<RunFacts>): RunFacts => ({
  project: 'update',
  deployedBefore: true,
  existingSecrets: ALL_SECRETS,
  bundledVersion: '1.0.0',
  ...overrides,
});
const kinds = (f: RunFacts) => planRun(f).questions.map((q) => q.kind);

describe('planRun', () => {
  it.each([
    // A new project must not silently take over someone's worker.
    ['new project, name free', { project: 'new', deployedBefore: false, existingSecrets: null }, []],
    ['new project, name taken', { project: 'new', deployedBefore: false }, ['replace-existing-worker']],
    // Recreating means a new key, so a project that deployed before asks first.
    ['update, worker deleted since the last deploy', { existingSecrets: null }, ['recreate-missing-worker']],
    // The first deploy failed before the worker existed: just carry on.
    ['update, first deploy never finished', { deployedBefore: false, existingSecrets: null }, []],
    ['update, same version', { deployedVersion: '1.0.0' }, []],
    ['update, older version deployed', { deployedVersion: '0.9.0' }, []],
    ['update, newer version deployed', { deployedVersion: '1.1.0' }, ['downgrade']],
    // Adding a salt changes every visitor hash from now on.
    ['worker without VISITOR_SALT', { existingSecrets: ['QUERY_API_KEY', 'CF_API_TOKEN', 'CF_ACCOUNT_ID'] }, ['add-visitor-salt']],
    ['new worker gets a salt without asking', { project: 'new', deployedBefore: false, existingSecrets: null }, []],
  ] as Array<[string, Partial<RunFacts>, string[]]>)('%s', (_name, overrides, expected) => {
    expect(kinds(facts(overrides))).toEqual(expected);
  });

  // The user sees what lands in their account before anything is created.
  it.each([
    ['new project', { project: 'new', deployedBefore: false, existingSecrets: null }, true],
    ['first deploy never finished', { deployedBefore: false, existingSecrets: null }, true],
    ['update of a running worker', {}, false],
    ['worker deleted since the last deploy (asked to recreate instead)', { existingSecrets: null }, false],
  ] as Array<[string, Partial<RunFacts>, boolean]>)('confirms creation for %s: %s', (_name, overrides, confirm) => {
    expect(planRun(facts(overrides)).confirmCreate).toBe(confirm);
  });

  // The old split setup keeps its vars; same-origin mode ignores them.
  it.each([
    ['update with the old split-dashboard vars', { existingVars: ['DASHBOARD_URL', 'COOKIE_DOMAIN', 'ALLOWED_ORIGINS'] }, ['DASHBOARD_URL', 'COOKIE_DOMAIN']],
    ['update with only DASHBOARD_URL', { existingVars: ['DASHBOARD_URL'] }, ['DASHBOARD_URL']],
    ['update without them', { existingVars: ['ALLOWED_ORIGINS'] }, []],
  ] as Array<[string, Partial<RunFacts>, string[]]>)('flags ignored vars for %s', (_name, overrides, expected) => {
    expect(planRun(facts(overrides)).ignoredSplitDashboardVars).toEqual(expected);
  });

  it('names both versions in the downgrade question', () => {
    expect(planRun(facts({ deployedVersion: '1.1.0' })).questions).toEqual([
      { kind: 'downgrade', deployed: '1.1.0', bundled: '1.0.0' },
    ]);
  });
});

describe('keyDisplay', () => {
  it.each([
    ['a new key is shown and the saved file goes', ['new', 'saved', undefined], { show: { key: 'new', source: 'new' }, clearSavedKey: true }],
    ['a saved key the worker accepts is shown again', [undefined, 'saved', 'accepted'], { show: { key: 'saved', source: 'earlier-run' }, clearSavedKey: true }],
    // A stale key must not be presented as working.
    ['a saved key the worker rejects is dropped', [undefined, 'saved', 'rejected'], { clearSavedKey: true, notice: 'saved-key-rejected' }],
    ['a saved key that could not be checked is kept', [undefined, 'saved', 'unknown'], { clearSavedKey: false, notice: 'saved-key-unverified' }],
    ['nothing to show', [undefined, undefined, undefined], { clearSavedKey: false }],
  ] as Array<[string, Parameters<typeof keyDisplay>, ReturnType<typeof keyDisplay>]>)('%s', (_name, args, expected) => {
    expect(keyDisplay(...args)).toEqual(expected);
  });
});
