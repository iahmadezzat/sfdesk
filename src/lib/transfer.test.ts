import { describe, expect, it } from 'vitest';
import { exportable, freeAlias, importRows, passwordProblem, transferName, type ImportItem } from './transfer';
import type { Org } from './types';

function org(username: string, alias: string | null, kind: Org['kind'] = 'prod', status: Org['status'] = 'connected'): Org {
  return {
    username,
    alias,
    name: alias ?? username,
    target: alias ?? username,
    orgId: '00D',
    instanceUrl: 'https://acme.my.salesforce.com',
    instanceHost: 'acme.my.salesforce.com',
    kind,
    detectedKind: kind,
    sub: '',
    status,
    statusLabel: '',
    signedIn: true,
    lastUsedMs: null,
    isDefault: false,
    isDevHubDefault: false,
    isDevHub: false,
    auth: 'web',
    expirationDate: null,
    devHubUsername: null,
    tracksSource: false,
  };
}

const item = (username: string, alias: string | null, hasSignIn = true): ImportItem => ({ username, alias, instanceUrl: 'https://acme.my.salesforce.com', kind: 'prod', hasSignIn });

describe('exportable', () => {
  const orgs = [org('a@x.com', 'a'), org('s@x.com', 's', 'scratch'), org('old@x.com', 'old', 'scratch', 'expired'), org('b@x.com', null, 'sandbox')];

  it('leaves out expired scratch orgs, and all scratch orgs from a plain list', () => {
    expect(exportable(orgs, [], true).map((o) => o.username)).toEqual(['a@x.com', 's@x.com', 'b@x.com']);
    expect(exportable(orgs, [], false).map((o) => o.username)).toEqual(['a@x.com', 'b@x.com']);
  });

  it('keeps to the chosen connections', () => {
    expect(exportable(orgs, ['b@x.com', 'old@x.com'], true).map((o) => o.username)).toEqual(['b@x.com']);
  });
});

describe('importRows', () => {
  it('marks connections already here and finds free names', () => {
    const rows = importRows([item('a@x.com', 'a'), item('new@x.com', 'a'), item('new2@x.com', 'a'), item('jwt@x.com', 'ci', false)], [org('a@x.com', 'a')]);
    expect(rows.map((r) => [r.here, r.saveAs, r.pick])).toEqual([
      [true, null, false],
      [false, 'a-2', true],
      [false, 'a-3', true],
      [false, 'ci', false],
    ]);
  });
});

describe('helpers', () => {
  it('picks the next free alias', () => {
    expect(freeAlias('uat', new Set())).toBe('uat');
    expect(freeAlias('uat', new Set(['uat', 'uat-2']))).toBe('uat-3');
  });

  it('names files by date', () => {
    const at = new Date(2026, 10, 30, 9, 5);
    expect(transferName(false, at)).toBe('sfDesk connections 2026-11-30');
    expect(transferName(true, at)).toBe('sfDesk connections with sign-ins 2026-11-30');
  });

  it('checks passwords', () => {
    expect(passwordProblem('short', 'short')).toMatch(/at least 12/);
    expect(passwordProblem('long enough pass', 'long enough pasS')).toMatch(/match/);
    expect(passwordProblem('long enough pass', 'long enough pass')).toBeNull();
  });
});
