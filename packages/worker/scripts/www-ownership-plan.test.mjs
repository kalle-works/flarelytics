import { describe, it, expect } from 'vitest';
import { planWwwOwnershipMigration } from './www-ownership-plan.mjs';

const list = (...hosts) => JSON.stringify(hosts.map(([hostname, label]) => ({ hostname, label })));

// One namespace with every case the migration has to handle.
const entries = {
  // split: org-a proved the apex, org-b holds only a legacy www. key
  'site_owner:split.com': 'org-a',
  'site_owner:www.split.com': 'org-b',
  'org:org-a:sites': list(['split.com', 'Split']),
  'org:org-b:sites': list(['www.split.com', 'Split'], ['other.com', 'Other']),
  // same org holds both forms
  'site_owner:same.com': 'org-c',
  'site_owner:www.same.com': 'org-c',
  'org:org-c:sites': list(['www.same.com', 'Same'], ['same.com', 'Same']),
  // www.-only owner, never proved the apex
  'site_owner:www.only.com': 'org-d',
  'org:org-d:sites': list(['www.only.com', 'Only']),
  // pending claims
  'site_claim:org-e:www.pending.com': '',
  'site_claim:org-e:pending.com': '',
  'allowed_origins': JSON.stringify(['https://split.com']),
};

const puts = (plan) => Object.fromEntries(plan.actions.filter((a) => a.op === 'put').map((a) => [a.key, a.value]));
const deletes = (plan) => plan.actions.filter((a) => a.op === 'delete').map((a) => a.key);

describe('planWwwOwnershipMigration', () => {
  it('never turns a www.-only owner into the bare owner: deletes its key and list entry and reports it for re-verification', () => {
    const plan = planWwwOwnershipMigration(entries);
    expect(deletes(plan)).toContain('site_owner:www.only.com');
    expect(puts(plan)).not.toHaveProperty('site_owner:only.com');
    expect(JSON.parse(puts(plan)['org:org-d:sites'])).toEqual([]);
    expect(plan.sites.find((s) => s.host === 'only.com')?.kind).toBe('needs-reverification');
  });

  it('on a split keeps the bare owner untouched and removes the www. holder', () => {
    const plan = planWwwOwnershipMigration(entries);
    expect(deletes(plan)).toContain('site_owner:www.split.com');
    expect(plan.actions.some((a) => a.key === 'site_owner:split.com' || a.key === 'org:org-a:sites')).toBe(false);
    expect(JSON.parse(puts(plan)['org:org-b:sites'])).toEqual([{ hostname: 'other.com', label: 'Other' }]);
  });

  it('when one org holds both forms, deletes the www. key and dedupes its list to the bare host', () => {
    const plan = planWwwOwnershipMigration(entries);
    expect(deletes(plan)).toContain('site_owner:www.same.com');
    expect(plan.actions.some((a) => a.key === 'site_owner:same.com')).toBe(false);
    expect(JSON.parse(puts(plan)['org:org-c:sites'])).toEqual([{ hostname: 'same.com', label: 'Same' }]);
  });

  it('deletes pending claims under a www. host and keeps bare ones', () => {
    const plan = planWwwOwnershipMigration(entries);
    expect(deletes(plan)).toContain('site_claim:org-e:www.pending.com');
    expect(deletes(plan)).not.toContain('site_claim:org-e:pending.com');
  });

  it('with --grant for the www. holder, writes the bare key, list entry and both origins before deleting the www. key', () => {
    const plan = planWwwOwnershipMigration(entries, { 'only.com': 'org-d' });
    expect(plan.errors).toEqual([]);
    expect(puts(plan)['site_owner:only.com']).toBe('org-d');
    expect(JSON.parse(puts(plan)['org:org-d:sites'])).toEqual([{ hostname: 'only.com', label: 'Only' }]);
    expect(JSON.parse(puts(plan).allowed_origins)).toEqual(['https://split.com', 'https://only.com', 'https://www.only.com']);
    const keys = plan.actions.map((a) => a.key);
    expect(keys.indexOf('site_owner:only.com')).toBeLessThan(keys.indexOf('site_owner:www.only.com'));
  });

  it('refuses a --grant that names another org or a host that is not www.-only', () => {
    expect(planWwwOwnershipMigration(entries, { 'only.com': 'org-x' }).errors).toHaveLength(1);
    expect(planWwwOwnershipMigration(entries, { 'split.com': 'org-b' }).errors).toHaveLength(1);
  });

  it('reports a corrupt org site list instead of overwriting it', () => {
    const plan = planWwwOwnershipMigration({ ...entries, 'org:org-d:sites': '[{"hostname":' });
    expect(plan.errors).toHaveLength(1);
    expect(puts(plan)).not.toHaveProperty('org:org-d:sites');
  });
});
