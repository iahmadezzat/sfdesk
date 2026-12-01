import { describe, expect, it } from 'vitest';
import { normalizeLicenses, normalizeOverview, toLimit, type InstalledPackage } from './orginfo';
import { compareCoverage, compareLicenses, compareLimits, comparePackages, compareVersions, deltaText, differences, overviewRows, pairUp, ratioText } from './orgcompare';
import { normalizeCoverage } from './tests';

describe('pairing', () => {
  it('keeps the first org’s order, then what only the second has, ignoring case', () => {
    const p = pairUp(['B', 'a', 'b'], ['A', 'c'], (x) => x);
    expect(p.map((x) => [x.a, x.b])).toEqual([
      ['B', null],
      ['a', 'A'],
      [null, 'c'],
    ]);
  });
});

describe('overview', () => {
  const prod = normalizeOverview({ org: { id: '00D1', name: 'Acme', edition: 'Enterprise Edition', instance: 'NA224', sandbox: false, language: 'en_US', currency: 'USD', fiscalYearStart: 2 }, release: { version: '66.0' } });
  const uat = normalizeOverview({ org: { id: '00D2', name: 'Acme', edition: 'Enterprise Edition', instance: 'CS171', sandbox: true, language: 'en_US', currency: 'USD', fiscalYearStart: 2 }, release: { version: '67.0' } });

  it('lines up facts and marks the ones that differ', () => {
    const rows = overviewRows(prod, uat);
    const by = Object.fromEntries(rows.map((r) => [r.label, r]));
    expect(by.Edition).toMatchObject({ a: 'Enterprise', b: 'Enterprise', same: true });
    expect(by.Type).toMatchObject({ a: 'Production', b: 'Sandbox', same: false });
    expect(by.Release).toMatchObject({ a: "Spring '26 · API 66.0", b: "Summer '26 · API 67.0", same: false });
    expect(by.Instance.same).toBe(false);
    expect(by.Namespace).toBeUndefined();
  });

  it('waits for both orgs, so nothing looks different while one loads', () => {
    expect(overviewRows(prod, null)).toEqual([]);
  });
});

describe('limits', () => {
  const a = [toLimit('DailyApiRequests', 15_000, 14_000), toLimit('DataStorageMB', 5_120, 1_000), toLimit('HourlyODataCallout', 0, 0), toLimit('SingleEmail', 5_000, 4_000)];
  const b = [toLimit('DailyApiRequests', 5_000_000, 4_000_000), toLimit('SingleEmail', 5_000, 10), toLimit('ActiveScratchOrgs', 100, 90)];

  it('matches limits by name and counts only different maximums', () => {
    const rows = compareLimits(a, b);
    const by = Object.fromEntries(rows.map((r) => [r.a?.name ?? r.b?.name, r.state]));
    expect(by).toEqual({ DailyApiRequests: 'differs', DataStorageMB: 'onlyA', SingleEmail: 'same', ActiveScratchOrgs: 'onlyB' });
    expect(differences(rows)).toBe(3);
  });

  it('says how much more or less the second org has', () => {
    expect(ratioText(15_000, 5_000_000)).toBe('333× more');
    expect(ratioText(100, 250)).toBe('2.5× more');
    expect(ratioText(100, 120)).toBe('20% more');
    expect(ratioText(5_120, 1_024)).toBe('5× less');
    expect(ratioText(100, 100)).toBe('');
    expect(ratioText(0, 10)).toBe('');
  });
});

describe('licenses', () => {
  it('matches user licenses by name and permission set licenses by API name, in use in either org', () => {
    const a = normalizeLicenses({
      user: [
        { name: 'Salesforce', total: 150, used: 142 },
        { name: 'Identity', total: 0, used: 0 },
        { name: 'Partner Community', total: 100, used: 12 },
      ],
      permissionSet: [{ name: 'CRM User', apiName: 'CRMUserPsl', total: 200, used: 10 }],
    });
    const b = normalizeLicenses({
      user: [
        { name: 'salesforce', total: 150, used: 20 },
        { name: 'Identity', total: 0, used: 0 },
      ],
      permissionSet: [{ name: 'CRM User (renamed)', apiName: 'CRMUserPsl', total: 50, used: 10 }],
    });
    const rows = compareLicenses(a, b)!;
    expect(rows.map((r) => [r.kind, r.name, r.state])).toEqual([
      ['user', 'Partner Community', 'onlyA'],
      ['user', 'Salesforce', 'same'],
      ['permissionSet', 'CRM User', 'differs'],
    ]);
  });

  it('compares only the kinds both orgs’ lists could be read for', () => {
    const userOnly = normalizeLicenses({ user: [{ name: 'Salesforce', total: 10, used: 1 }] });
    const both = normalizeLicenses({ user: [{ name: 'Salesforce', total: 10, used: 2 }], permissionSet: [{ name: 'CRM User', apiName: 'CRMUserPsl', total: 5, used: 1 }] });
    expect(compareLicenses(userOnly, both)!.map((r) => [r.kind, r.state])).toEqual([['user', 'same']]);
    expect(compareLicenses(null, both)).toBeNull();
    expect(compareLicenses(normalizeLicenses({}), both)).toBeNull();
  });
});

describe('coverage', () => {
  const a = normalizeCoverage({
    orgWide: 81,
    items: [
      { id: '01p1', name: 'AccountService', covered: 90, uncovered: 10 },
      { id: '01p2', name: 'BillingCallout', covered: 60, uncovered: 40 },
      { id: '01p3', name: 'LegacyJob', covered: 0, uncovered: 30 },
      { id: '01q1', name: 'AccountTrigger', trigger: true, covered: 5, uncovered: 0 },
    ],
  });
  const b = normalizeCoverage({
    orgWide: 74,
    items: [
      { id: '01p9', name: 'AccountService', covered: 90, uncovered: 10 },
      { id: '01p8', name: 'BillingCallout', covered: 40, uncovered: 60 },
      { id: '01p7', name: 'NewFeature', covered: 20, uncovered: 30 },
      { id: '01q2', name: 'AccountTrigger', trigger: true, covered: 4, uncovered: 2 },
    ],
  });

  it('puts the biggest change first, then one-org classes, then the same', () => {
    const c = compareCoverage(a, b)!;
    expect(c.orgWide).toEqual({ a: 81, b: 74 });
    expect(c.rows.map((r) => [r.name, r.state, r.delta])).toEqual([
      ['AccountTrigger', 'differs', -34],
      ['BillingCallout', 'differs', -20],
      ['LegacyJob', 'onlyA', null],
      ['NewFeature', 'onlyB', null],
      ['AccountService', 'same', 0],
    ]);
    expect(c.rows[0].codeDiffers).toBe(true);
    expect(c.rows[1].codeDiffers).toBe(false);
  });

  it('waits for both orgs', () => {
    expect(compareCoverage(a, null)).toBeNull();
    expect(comparePackages([], null)).toBeNull();
  });

  it('writes the change in points', () => {
    expect(deltaText(12)).toBe('+12 pts');
    expect(deltaText(-8)).toBe('−8 pts');
    expect(deltaText(0)).toBe('Same');
  });
});

describe('packages', () => {
  const pkg = (packageId: string, name: string, version: string): InstalledPackage => ({ id: '0A3', packageId, name, namespace: null, versionId: '04t', versionName: '', version });

  it('compares versions number by number', () => {
    expect(compareVersions('1.12.0.1', '1.9.3')).toBe(1);
    expect(compareVersions('252.2.0', '254.0.0')).toBe(-1);
    expect(compareVersions('1.0', '1.0.0.0')).toBe(0);
  });

  it('matches packages by package ID and says which org is newer', () => {
    const rows = comparePackages([pkg('033A', 'CPQ', '252.2.0'), pkg('033B', 'DocuSign', '7.12.0.4'), pkg('033C', 'Conga', '8.2')], [pkg('033A', 'CPQ', '254.0.0'), pkg('033B', 'DocuSign', '7.12.0.4'), pkg('033D', 'Beta Tools', '0.3')])!;
    expect(rows.map((r) => [r.name, r.state])).toEqual([
      ['Beta Tools', 'onlyB'],
      ['Conga', 'onlyA'],
      ['CPQ', 'newerB'],
      ['DocuSign', 'same'],
    ]);
    expect(differences(rows)).toBe(3);
  });
});
