import { describe, expect, it } from 'vitest';
import { normalizeOrgs } from './orgs';
import { daysLeft, definitionSummary, expiresText, fillCheck, nextAliases, pickToTake, poolProblem, poolsToForget, poolState, suggestPrefix, validPrefix, type Pool, type PoolInput } from './pools';
import { dayKey, dismissAll, expiryReminders, monthDay, reminderText } from './reminders';
import { toggledFeatures } from './scratch';

const NOW = new Date(2026, 11, 1, 9, 30, 0).getTime(); // Dec 1, 2026, local time
const settings = { categories: {}, lastUsed: {} };

const scratch = (alias: string, username: string, expirationDate: string, status = 'Active') => ({ username, alias, status, expirationDate, isScratch: true, devHubUsername: 'hub@acme.example' });
const orgs = normalizeOrgs(
  {
    nonScratchOrgs: [{ username: 'hub@acme.example', alias: 'devhub', instanceUrl: 'https://acme-hub.my.salesforce.com', isDevHub: true }],
    scratchOrgs: [
      scratch('pool-qa-1', 'test-q1@example.com', '2026-12-07'),
      scratch('pool-qa-2', 'test-q2@example.com', '2026-12-02'),
      scratch('pool-qa-4', 'test-q4@example.com', '2026-11-20'),
      scratch('feature-cart', 'test-cart@example.com', '2026-12-03'),
      scratch('bugfix', 'test-bug@example.com', '2026-12-02'),
      scratch('later', 'test-later@example.com', '2026-12-20'),
      scratch('today', 'test-today@example.com', '2026-12-01'),
    ],
  },
  settings,
  NOW,
);

const pool: Pool = {
  id: 'p1',
  name: 'QA',
  hub: 'hub@acme.example',
  definition: { edition: 'Developer', features: ['API', 'AuthorApex'] },
  fileName: null,
  days: 7,
  size: 3,
  prefix: 'pool-qa',
  members: ['test-q1@example.com', 'test-q2@example.com', 'test-q4@example.com', 'test-gone@example.com'],
};

describe('pools', () => {
  it('counts calendar days left', () => {
    expect(daysLeft('2026-12-01', NOW)).toBe(0);
    expect(daysLeft('2026-12-02', NOW)).toBe(1);
    expect(daysLeft('2026-11-30', NOW)).toBe(-1);
    expect(daysLeft(null, NOW)).toBeNull();
    expect(expiresText(0)).toBe('Expires today');
    expect(expiresText(1)).toBe('Expires tomorrow');
    expect(expiresText(6)).toBe('Expires in 6 days');
    expect(expiresText(-2)).toBe('Expired');
  });

  it('lists ready orgs, latest to expire first, and what is missing', () => {
    const st = poolState(pool, orgs, NOW);
    // The expired org doesn't count; the one the list doesn't have yet does.
    expect(st.ready.map((r) => r.name)).toEqual(['pool-qa-1', 'pool-qa-2', 'test-gone@example.com']);
    expect(st.short).toBe(0);
    expect(poolState({ ...pool, members: ['test-q2@example.com'] }, orgs, NOW).short).toBe(2);
    expect(poolState({ ...pool, size: 1 }, orgs, NOW).short).toBe(0);
  });

  it('hands out the org that expires last', () => {
    expect(pickToTake(poolState(pool, orgs, NOW).ready)?.name).toBe('pool-qa-1');
    expect(pickToTake([])).toBeNull();
  });

  it('forgets orgs that expired or are gone', () => {
    expect(poolsToForget([pool], orgs)).toEqual(['test-q4@example.com', 'test-gone@example.com']);
    expect(poolsToForget([{ ...pool, members: ['test-q1@example.com'] }], orgs)).toEqual([]);
  });

  it('names new orgs, skipping names in use', () => {
    expect(nextAliases('pool-qa', ['pool-qa-1', 'POOL-QA-2', null, 'pool-qa-4'], 3)).toEqual(['pool-qa-3', 'pool-qa-5', 'pool-qa-6']);
    expect(nextAliases('x', [], 0)).toEqual([]);
  });

  it('checks the Dev Hub limits before filling', () => {
    const rows = [
      { name: 'DailyScratchOrgs', max: 200, remaining: 3 },
      { name: 'ActiveScratchOrgs', max: 100, remaining: 1 },
      { name: 'DataStorageMB', max: 1024, remaining: 800 },
    ];
    expect(fillCheck(rows, 1, 'devhub')).toEqual({ daily: { max: 200, remaining: 3 }, active: { max: 100, remaining: 1 }, problem: null });
    expect(fillCheck(rows, 2, 'devhub').problem).toBe('devhub can have only 1 more active scratch org, and this needs 2.');
    expect(fillCheck(rows, 4, 'devhub').problem).toBe('devhub can create only 3 more scratch orgs today, and this needs 4.');
    expect(fillCheck([{ name: 'DailyScratchOrgs', max: 6, remaining: 0 }, { name: 'ActiveScratchOrgs', max: 3, remaining: 3 }], 1, 'devhub').problem).toBe('devhub can’t create more scratch orgs today.');
    expect(fillCheck([{ name: 'DataStorageMB', max: 5, remaining: 5 }], 1, 'acme-prod').problem).toMatch(/didn’t report its scratch org limits/);
    expect(fillCheck(null, 1, 'x').problem).not.toBeNull();
  });

  it('describes a definition', () => {
    expect(definitionSummary(pool)).toBe('Developer · 2 features');
    expect(definitionSummary({ definition: { edition: 'partner enterprise' }, fileName: 'project-scratch-def.json' })).toBe('Partner Enterprise · project-scratch-def.json');
    expect(definitionSummary({ definition: {}, fileName: null })).toBe('Developer');
  });

  it('suggests and checks alias prefixes', () => {
    expect(suggestPrefix('QA')).toBe('pool-qa');
    expect(suggestPrefix('Checkout team!')).toBe('pool-checkout-team');
    expect(suggestPrefix('')).toBe('');
    expect(validPrefix('pool-qa')).toBe(true);
    expect(validPrefix('pool_qa.2')).toBe(true);
    for (const bad of ['', '-x', 'pool-', 'pool.', 'has space', 'ü', 'p'.repeat(41)]) expect(validPrefix(bad)).toBe(false);
  });

  it('explains a pool that cannot be saved', () => {
    const input: PoolInput = { id: null, name: 'Checkout', hub: 'hub@acme.example', definition: {}, fileName: null, days: 7, size: 2, prefix: 'pool-checkout' };
    expect(poolProblem(input, [pool])).toBeNull();
    expect(poolProblem({ ...input, name: ' ' }, [pool])).toBe('Give the pool a name.');
    expect(poolProblem({ ...input, name: 'qa' }, [pool])).toBe('There is already a pool called qa.');
    expect(poolProblem({ ...input, prefix: 'POOL-QA' }, [pool])).toMatch(/already names its orgs pool-qa-1/);
    expect(poolProblem({ ...input, size: 11 }, [pool])).toMatch(/1 to 10/);
    expect(poolProblem({ ...input, days: 0 }, [pool])).toMatch(/1 to 30 days/);
    expect(poolProblem({ ...input, hub: '' }, [pool])).toMatch(/Dev Hub/);
    // Saving a pool again doesn't clash with itself.
    expect(poolProblem({ ...input, id: 'p1', name: 'QA', prefix: 'pool-qa' }, [pool])).toBeNull();
  });
});

describe('expiry reminders', () => {
  const skip = new Set(pool.members);

  it('names scratch orgs that expire within the window, soonest first', () => {
    const list = expiryReminders(orgs, skip, 3, {}, NOW);
    // Pool orgs nobody took are left out; so is the expired one and the one with weeks left.
    expect(list.map((r) => [r.name, r.daysLeft, r.stage])).toEqual([
      ['today', 0, 'last'],
      ['bugfix', 1, 'last'],
      ['feature-cart', 2, 'soon'],
    ]);
    expect(expiryReminders(orgs, skip, 1, {}, NOW).map((r) => r.name)).toEqual(['today', 'bugfix']);
    expect(expiryReminders(orgs, skip, 0, {}, NOW)).toEqual([]);
    expect(expiryReminders(orgs, new Set(), 7, {}, NOW).map((r) => r.name)).toContain('pool-qa-1');
  });

  it('stays quiet once dismissed, and comes back on the last day', () => {
    const first = expiryReminders(orgs, skip, 3, {}, NOW);
    const dismissed = dismissAll({ 'gone@example.com': '2026-11-01/soon' }, first, orgs);
    expect(dismissed).toEqual({ 'test-today@example.com': '2026-12-01/last', 'test-bug@example.com': '2026-12-02/last', 'test-cart@example.com': '2026-12-03/soon' });
    expect(expiryReminders(orgs, skip, 3, dismissed, NOW)).toEqual([]);
    // The next day feature-cart is on its last day, so it reminds once more.
    const tomorrow = NOW + 24 * 3600 * 1000;
    expect(expiryReminders(orgs, skip, 3, dismissed, tomorrow).map((r) => r.name)).toEqual(['feature-cart']);
  });

  it('writes the reminder', () => {
    const list = expiryReminders(orgs, skip, 3, {}, NOW);
    expect(reminderText(list.slice(2))).toBe('Scratch org feature-cart expires in 2 days (Dec 3).');
    expect(reminderText(list)).toBe('3 scratch orgs expire soon: today today (Dec 1), bugfix tomorrow (Dec 2) and feature-cart in 2 days (Dec 3).');
    expect(reminderText([])).toBe('');
    expect(monthDay('2026-12-03')).toBe('Dec 3');
    expect(dayKey(NOW)).toBe('2026-12-01');
  });
});

describe('toggledFeatures', () => {
  it('turns features on and off', () => {
    expect(toggledFeatures([], 'API')).toEqual(['API']);
    expect(toggledFeatures(['API'], 'API')).toEqual([]);
    expect(toggledFeatures([], 'MaxCustomLabels')).toEqual(['MaxCustomLabels:1']);
    expect(toggledFeatures(['MaxCustomLabels:5'], 'MaxCustomLabels')).toEqual([]);
  });
});
