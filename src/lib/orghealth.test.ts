import { describe, expect, it } from 'vitest';
import { mockHealth } from './mock-health';
import {
  grantedBy,
  healthFindings,
  lastSignIn,
  normalizeHealth,
  partError,
  powersText,
  riskCounts,
  scoreBand,
  settingGroups,
  type Health,
  type HealthSetting,
  type PowerUser,
} from './orghealth';
import { toLimit, type Licenses } from './orginfo';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString().replace('Z', '+0000');

const empty: Health = { latest: null, standard: null, admins: null, neverSignedIn: null, coverage: null, code: null, processes: null, failedJobs: null, errors: {} };

const setting = (name: string, status: HealthSetting['status'], category: HealthSetting['category'] = 'HIGH_RISK'): HealthSetting => ({ setting: name, group: 'Session Settings', orgValue: 'x', standardValue: 'y', status, category });

const user = (over: Partial<PowerUser>): PowerUser => ({
  id: '005',
  name: 'Ana Admin',
  username: 'ana@x.com',
  lastLogin: daysAgo(1),
  userType: 'Standard',
  profile: 'System Administrator',
  modifyAll: true,
  viewAll: true,
  manageUsers: true,
  permissionSets: [],
  ...over,
});

const findings = (h: Partial<Health>, limits = null as Parameters<typeof healthFindings>[1], licenses = null as Licenses | null) => healthFindings({ ...empty, ...h }, limits, licenses, NOW);
const byKey = (h: Partial<Health>, key: string, limits?: Parameters<typeof healthFindings>[1], licenses?: Licenses | null) => findings(h, limits ?? null, licenses ?? null).find((f) => f.key === key);

describe('normalizeHealth', () => {
  it('reads what the core sends', () => {
    const h = normalizeHealth({
      latest: '68.0',
      standard: { score: 64, customBaseline: true, settings: [{ setting: 'Timeout value', group: 'Session Settings', orgValue: '12 hours', standardValue: '2 hours', status: 'MEDIUM_RISK', category: 'MEDIUM_RISK' }] },
      admins: [{ id: '005A', name: 'Ana', username: 'ana@x.com', lastLogin: null, userType: 'Standard', profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: false, permissionSets: ['Data Migration', 3] }],
      neverSignedIn: 4,
      coverage: { orgWide: 81, classes: [{ name: 'A', covered: 9, uncovered: 1 }] },
      code: [['class', 'A', 64], ['flow', 'B', 50], ['lwc', 'c', '60']],
      processes: [{ name: 'P', label: '', modified: null }],
      failedJobs: [{ name: 'Job', type: 'Queueable', count: 3 }],
      errors: { coverage: { message: 'No access', name: 'INSUFFICIENT_ACCESS' }, other: { message: 'x' } },
    });
    expect(h.latest).toBe('68.0');
    expect(h.standard).toEqual({ score: 64, customBaseline: true, settings: [{ setting: 'Timeout value', group: 'Session Settings', orgValue: '12 hours', standardValue: '2 hours', status: 'MEDIUM_RISK', category: 'MEDIUM_RISK' }] });
    expect(h.admins?.[0].permissionSets).toEqual(['Data Migration']);
    expect(h.admins?.[0].lastLogin).toBeNull();
    expect(h.code).toEqual([{ kind: 'class', name: 'A', version: 64 }]);
    expect(h.processes).toEqual([{ name: 'P', label: 'P', modified: null }]);
    expect(h.errors).toEqual({ coverage: { message: 'No access', name: 'INSUFFICIENT_ACCESS' } });
  });

  it('keeps parts that failed as null, and survives nonsense', () => {
    expect(normalizeHealth({ standard: null, admins: null, errors: {} })).toEqual(empty);
    expect(normalizeHealth(null)).toEqual(empty);
    expect(normalizeHealth({ standard: { score: 'high', settings: [{ status: 'LOW', category: '?' }] } }).standard).toEqual({
      score: null,
      customBaseline: false,
      settings: [{ setting: '', group: '', orgValue: '', standardValue: '', status: 'MEETS_STANDARD', category: 'INFORMATIONAL' }],
    });
  });

  it('reads the preview’s made-up checks for every kind of org', () => {
    for (const o of [{ username: 'a@acme.com' }, { username: 'b@acme.com', isSandbox: true }, { username: 'c@acme.com', isDevHub: true }, { username: 'me@my-dev-ed.example', alias: 'my-dev-ed' }, { username: 'd@x.com', scratch: true }]) {
      const h = normalizeHealth(mockHealth(o));
      expect(h.standard?.settings.length).toBeGreaterThan(20);
      expect(h.admins?.length).toBeGreaterThan(0);
      expect(h.code?.length).toBeGreaterThan(0);
      expect(healthFindings(h, null, null, NOW).length).toBeGreaterThan(3);
    }
  });
});

describe('Salesforce’s score and settings', () => {
  it('names score ranges the way Salesforce does', () => {
    expect(scoreBand(100)).toEqual({ label: 'Excellent', tone: 'green' });
    expect(scoreBand(90).label).toBe('Excellent');
    expect(scoreBand(89).label).toBe('Very good');
    expect(scoreBand(80).tone).toBe('green');
    expect(scoreBand(79)).toEqual({ label: 'Good', tone: 'amber' });
    expect(scoreBand(70).label).toBe('Good');
    expect(scoreBand(69)).toEqual({ label: 'Poor', tone: 'red' });
    expect(scoreBand(55).label).toBe('Poor');
    expect(scoreBand(54).label).toBe('Very poor');
    expect(scoreBand(0).label).toBe('Very poor');
  });

  it('groups settings high-risk first, the worst of each first, and hides those that meet the standard unless asked', () => {
    const list = [setting('B', 'MEETS_STANDARD'), setting('C', 'MEDIUM_RISK'), setting('A', 'HIGH_RISK'), setting('Z', 'MEETS_STANDARD', 'INFORMATIONAL'), setting('Low', 'MEDIUM_RISK', 'LOW_RISK')];
    const short = settingGroups(list, false);
    expect(short.map((g) => [g.category, g.settings.map((s) => s.setting), g.short, g.total])).toEqual([
      ['HIGH_RISK', ['A', 'C'], 2, 3],
      ['LOW_RISK', ['Low'], 1, 1],
      ['INFORMATIONAL', [], 0, 1],
    ]);
    expect(settingGroups(list, true)[0].settings.map((s) => s.setting)).toEqual(['A', 'C', 'B']);
    expect(riskCounts(list)).toEqual({ high: 1, medium: 2, meets: 2 });
  });
});

describe('people', () => {
  it('says when someone last signed in', () => {
    expect(lastSignIn(null, NOW)).toBe('Never');
    expect(lastSignIn(daysAgo(0.2), NOW)).toBe('Today');
    expect(lastSignIn(daysAgo(1.2), NOW)).toBe('Yesterday');
    expect(lastSignIn(daysAgo(45), NOW)).toBe('45 days ago');
    expect(lastSignIn(daysAgo(141), NOW)).toBe('4 months ago');
    expect(lastSignIn(daysAgo(800), NOW)).toBe('2 years ago');
  });

  it('says what makes someone powerful, and where it comes from', () => {
    expect(powersText(user({}))).toBe('Modify All Data, Manage Users');
    expect(powersText(user({ modifyAll: false, manageUsers: false }))).toBe('View All Data');
    expect(grantedBy(user({ permissionSets: ['Data Migration Access'] }))).toBe('Profile: System Administrator · Data Migration Access');
    expect(grantedBy(user({ profile: '', permissionSets: ['A', 'B'] }))).toBe('A · B');
  });
});

describe('healthFindings', () => {
  it('turns Salesforce’s risks into findings that point at the settings', () => {
    const list = findings({ standard: { score: 60, customBaseline: false, settings: [setting('A', 'HIGH_RISK'), setting('B', 'HIGH_RISK'), setting('C', 'HIGH_RISK'), setting('D', 'HIGH_RISK'), setting('E', 'MEDIUM_RISK')] } });
    expect(list.map((f) => [f.key, f.level, f.title, f.detail, f.go])).toEqual([
      ['std-high', 'high', '4 security settings are a high risk', 'A, B, C and 1 more.', 'settings'],
      ['std-medium', 'medium', '1 security setting is a medium risk', 'E.', 'settings'],
    ]);
    expect(findings({ standard: { score: 100, customBaseline: false, settings: [setting('A', 'MEETS_STANDARD')] } }).map((f) => [f.key, f.level])).toEqual([['std-ok', 'ok']]);
  });

  it('flags admins who haven’t signed in for 90 days, with who they are', () => {
    const f = byKey({ admins: [user({ name: 'Old', lastLogin: daysAgo(120) }), user({ name: 'Never', lastLogin: null }), user({ name: 'Fine' }), user({ name: 'Viewer', modifyAll: false, manageUsers: false, lastLogin: null })] }, 'admins-idle');
    expect(f?.level).toBe('high');
    expect(f?.title).toBe('2 admins haven’t signed in for 90 days');
    expect(f?.table?.rows.map((r) => [r[0], r[4]])).toEqual([
      ['Old', '3 months ago'],
      ['Never', 'Never'],
    ]);
    expect(byKey({ admins: [user({})] }, 'admins-idle')?.level).toBe('ok');
  });

  it('is calm about a few admins and not about many', () => {
    expect(byKey({ admins: [user({}), user({})] }, 'admins')).toMatchObject({ level: 'ok', title: 'Only 2 people can change all data' });
    const four = byKey({ admins: [user({}), user({}), user({}), user({ permissionSets: ['Data Migration'] })] }, 'admins');
    expect(four).toMatchObject({ level: 'low', title: '4 people can change all data' });
    expect(four?.detail).toBe('Modify All Data skips sharing rules everywhere, so keep it to a few admins. 1 of them gets Modify All Data from a permission set, not a profile.');
    const many = byKey({ admins: [...Array(6)].map(() => user({})).concat(user({ modifyAll: false, manageUsers: false })) }, 'admins');
    expect(many).toMatchObject({ level: 'medium', title: '6 people can change all data, and 1 more can see it' });
    expect(many?.table?.rows).toHaveLength(7);
    expect(byKey({ admins: [user({}), user({ modifyAll: false, manageUsers: false })] }, 'admins')?.level).toBe('low');
  });

  it('counts idle users and spare seats, leaving out free and pooled licenses', () => {
    const lic = (name: string, total: number, used: number, status = 'Active') => ({ id: name, name, apiName: null, status, total, used, expires: null });
    const licenses: Licenses = {
      user: [lic('Salesforce', 150, 142), lic('Salesforce Platform', 60, 58), lic('Chatter Free', 5000, 64), lic('Customer Community Plus', 2000, 10), lic('Old', 10, 0, 'Disabled')],
      permissionSet: [],
      profiles: [],
      dormant: 23,
    };
    expect(byKey({ neverSignedIn: 9 }, 'idle-users', null, licenses)).toMatchObject({ level: 'medium', title: '23 active users haven’t signed in for 90 days', go: 'licenses' });
    expect(byKey({ neverSignedIn: 9 }, 'idle-users', null, licenses)?.detail).toMatch(/^9 of them never have/);
    expect(byKey({ neverSignedIn: 2 }, 'idle-users')?.title).toBe('2 users have never signed in');
    expect(byKey({ neverSignedIn: 0 }, 'idle-users', null, { ...licenses, dormant: 0 })?.level).toBe('ok');
    const spare = byKey({}, 'spare', null, licenses);
    expect(spare?.title).toBe('10 user licenses aren’t assigned to anyone');
    expect(spare?.detail).toMatch(/^Salesforce: 8 of 150 unassigned and Salesforce Platform: 2 of 60 unassigned\./);
    expect(byKey({}, 'spare', null, { ...licenses, user: [lic('Salesforce', 10, 6)] })).toBeUndefined();
  });

  it('flags limits over 80%, and over 95% as high', () => {
    const limits = [toLimit('DailyApiRequests', 100, 3), toLimit('DataStorageMB', 1000, 180), toLimit('HourlyODataCallout', 0, 0)];
    expect(byKey({}, 'limits', limits)).toMatchObject({ level: 'high', title: '2 limits are over 80% used', go: 'limits' });
    expect(byKey({}, 'limits', [toLimit('DataStorageMB', 1000, 180)])?.level).toBe('medium');
    expect(byKey({}, 'limits', [toLimit('DataStorageMB', 1000, 900)])?.level).toBe('ok');
    expect(byKey({}, 'limits', [toLimit('HourlyODataCallout', 0, 0)])).toBeUndefined();
  });

  it('checks Apex coverage against what production deploys need', () => {
    const code = [{ kind: 'class' as const, name: 'A', version: 64 }];
    const low = byKey({ code, coverage: { orgWide: 70, classes: [{ name: 'A', covered: 7, uncovered: 3 }, { name: 'B', covered: 1, uncovered: 9 }, { name: 'Empty', covered: 0, uncovered: 0 }] } }, 'coverage');
    expect(low).toMatchObject({ level: 'high', title: 'Apex code coverage is 70%', go: 'tests' });
    expect(low?.detail).toBe('Deploying Apex to production needs 75% overall. 2 classes and triggers are below 75%. The numbers come from the last test runs.');
    expect(low?.table?.rows).toEqual([
      ['B', '10%', '1 of 10'],
      ['A', '70%', '7 of 10'],
    ]);
    expect(byKey({ code, coverage: { orgWide: 80, classes: [{ name: 'B', covered: 1, uncovered: 9 }] } }, 'coverage')).toMatchObject({ level: 'low', title: 'Apex code coverage is 80%, but 1 class is below 75%' });
    expect(byKey({ code, coverage: { orgWide: 91, classes: [] } }, 'coverage')?.level).toBe('ok');
    // No Apex: nothing to say.
    expect(byKey({ code: [{ kind: 'lwc', name: 'c', version: 60 }], coverage: { orgWide: null, classes: [] } }, 'coverage')).toBeUndefined();
  });

  it('flags code saved at old API versions, by kind', () => {
    const f = byKey(
      {
        latest: '68.0',
        code: [
          { kind: 'class', name: 'Old', version: 45 },
          { kind: 'page', name: 'OldPage', version: 40 },
          { kind: 'class', name: 'New', version: 66 },
          { kind: 'lwc', name: 'edge', version: 59 },
        ],
      },
      'versions',
    );
    expect(f?.level).toBe('medium');
    expect(f?.title).toBe('2 pieces of code are saved at an API version over 3 years old');
    expect(f?.detail).toMatch(/^1 Apex class and 1 Visualforce page, older than 59\.0\. The newest is 68\.0\./);
    expect(f?.table?.rows).toEqual([
      ['OldPage', 'Visualforce page', '40.0'],
      ['Old', 'Apex class', '45.0'],
    ]);
    expect(byKey({ latest: '68.0', code: [{ kind: 'class', name: 'New', version: 66 }] }, 'versions')).toMatchObject({ level: 'ok', title: 'All code is saved at API 59.0 or newer' });
    expect(byKey({ latest: null, code: [{ kind: 'class', name: 'Old', version: 30 }] }, 'versions')).toBeUndefined();
  });

  it('flags Process Builder and failed background jobs', () => {
    expect(byKey({ processes: [{ name: 'P', label: 'Process', modified: daysAgo(400) }] }, 'processes')).toMatchObject({ level: 'medium', title: '1 Process Builder process is still active' });
    expect(byKey({ processes: [] }, 'processes')?.level).toBe('ok');
    const jobs = byKey({ failedJobs: [{ name: 'Sync', type: 'Queueable', count: 14 }, { name: '', type: 'BatchApex', count: 2 }] }, 'jobs');
    expect(jobs?.title).toBe('16 background Apex jobs failed in the last 7 days');
    expect(jobs?.detail).toMatch(/^Sync \(Queueable\) 14 and Unknown class \(Batch Apex\) 2\./);
    expect(byKey({ failedJobs: [] }, 'jobs')?.level).toBe('ok');
  });

  it('puts the worst first and leaves out parts that couldn’t be read', () => {
    const list = findings({ processes: [], failedJobs: [{ name: 'A', type: 'Future', count: 1 }], admins: [user({ lastLogin: null })] });
    expect(list.map((f) => [f.key, f.level])).toEqual([['admins-idle', 'high'], ['jobs', 'medium'], ['admins', 'ok'], ['processes', 'ok']]);
    expect(findings({})).toEqual([]);
  });
});

describe('partError', () => {
  it('explains missing permissions and missing features', () => {
    expect(partError({ message: 'Insufficient access rights on cross-reference id', name: 'INSUFFICIENT_ACCESS' })).toBe('It needs the View Setup and Configuration permission.');
    expect(partError({ message: "sObject type 'SecurityHealthCheck' is not supported.", name: 'INVALID_TYPE' })).toBe('This org doesn’t have it.');
    expect(partError({ message: 'Timed out', name: null })).toBe('Timed out');
  });
});
