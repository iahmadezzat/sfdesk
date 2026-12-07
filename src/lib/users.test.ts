import { describe, expect, it } from 'vitest';
import type { Org } from './types';
import {
  allowed,
  available,
  batchOutcome,
  filterAssignments,
  filterGrantable,
  friendlyError,
  initials,
  isSelf,
  isSystemUser,
  kindLabel,
  lastLoginText,
  loginOk,
  normalizeDetail,
  normalizeCounts,
  normalizeGrantable,
  normalizeUserList,
  sameId,
  sortAssignments,
  userState,
  userTypeLabel,
  usersCmd,
  type Assignment,
  type Grantable,
} from './users';

const org = (username: string): Org => ({
  username,
  alias: 'acme',
  name: 'Acme',
  target: 'acme',
  orgId: '00D000000000001AAA',
  instanceUrl: 'https://acme.my.salesforce.com',
  instanceHost: 'acme.my.salesforce.com',
  kind: 'sandbox',
  detectedKind: 'sandbox',
  sub: '',
  status: 'connected',
  statusLabel: 'Connected',
  signedIn: true,
  lastUsedMs: null,
  isDefault: false,
  isDevHubDefault: false,
  isDevHub: false,
  auth: 'web',
  expirationDate: null,
  devHubUsername: null,
  tracksSource: false,
});

const assignment = (o: Partial<Assignment>): Assignment => ({ id: '0Pa000000000001AAA', of: '0PS000000000001AAA', group: false, name: 'Sales', label: 'Sales', description: null, since: null, ...o });
const grantable = (o: Partial<Grantable>): Grantable => ({ id: '0PS000000000001AAA', group: false, name: 'Sales', label: 'Sales', description: null, status: null, ...o });

describe('normalizing what the core returns', () => {
  it('reads the tab counts and leaves out the ones that could not be read', () => {
    expect(normalizeCounts({ active: 42, inactive: 7, all: 49, frozen: 2 })).toEqual({ active: 42, inactive: 7, all: 49, frozen: 2 });
    expect(normalizeCounts({ active: 3, inactive: 0, all: 3, frozen: null })).toEqual({ active: 3, inactive: 0, all: 3, frozen: null });
    expect(normalizeCounts({ active: '3', inactive: -1, all: Number.NaN })).toEqual({ active: null, inactive: null, all: null, frozen: null });
    expect(normalizeCounts(null)).toEqual({ active: null, inactive: null, all: null, frozen: null });
  });

  it('keeps users with an id and reads the flags strictly', () => {
    const list = normalizeUserList({
      users: [
        { id: '005A', name: 'Maya Chen', username: 'maya@acme.com', active: true, frozen: false, locked: null },
        { id: '', name: 'No id' },
        { id: '005B', username: 'ivan@acme.com', active: 'yes' },
      ],
      more: true,
    });
    expect(list.more).toBe(true);
    expect(list.users.map((u) => u.id)).toEqual(['005A', '005B']);
    expect(list.users[0]).toMatchObject({ frozen: false, locked: null, email: null });
    // No name falls back to the username; only `true` counts as active.
    expect(list.users[1]).toMatchObject({ name: 'ivan@acme.com', active: false });
  });

  it('copes with anything that isn’t the expected shape', () => {
    expect(normalizeUserList(null)).toEqual({ users: [], more: false });
    expect(normalizeUserList({ users: 'nope' })).toEqual({ users: [], more: false });
  });

  it('reads a user’s detail, sorted assignments and the parts that failed', () => {
    const d = normalizeDetail({
      user: { id: '005A', name: 'Maya Chen', username: 'maya@acme.com', active: true, profile: 'Standard User' },
      login: { id: '05GA', frozen: false, locked: true },
      permsets: [
        { id: '0PaB', of: '0PSB', name: 'Sales_Ops', label: 'Sales Ops' },
        { id: '0PaA', of: '0PGA', group: true, name: 'Account_Team', label: 'account team' },
        { id: '', of: '0PSC', name: 'Dropped' },
      ],
      logins: null,
      errors: { logins: { message: 'No access to LoginHistory', name: 'INSUFFICIENT_ACCESS' }, login: { name: 'x' } },
    });
    expect(d.user).toMatchObject({ name: 'Maya Chen', profile: 'Standard User', role: null });
    expect(d.login).toEqual({ id: '05GA', frozen: false, locked: true });
    expect(d.permsets?.map((a) => a.label)).toEqual(['account team', 'Sales Ops']);
    expect(d.permsets?.[0].group).toBe(true);
    expect(d.logins).toBeNull();
    expect(d.errors).toEqual({ logins: { message: 'No access to LoginHistory', name: 'INSUFFICIENT_ACCESS' } });
  });

  it('has no login settings or permission sets when the core couldn’t read them', () => {
    const d = normalizeDetail({ user: { id: '005A', username: 'a@b.c' }, login: { frozen: true } });
    expect(d.login).toBeNull();
    expect(d.permsets).toBeNull();
    expect(d.user.name).toBe('a@b.c');
  });

  it('reads permission sets and groups, and a groups error on its own', () => {
    const g = normalizeGrantable({
      items: [{ id: '0PSA', name: 'Sales', label: 'Sales' }, { id: '0PGA', group: true, name: 'Finance', status: 'Outdated' }, { name: 'no id' }],
      errors: { groups: { message: 'Permission set groups aren’t available' } },
    });
    expect(g.items).toHaveLength(2);
    expect(g.items[1]).toMatchObject({ group: true, label: 'Finance', status: 'Outdated' });
    expect(g.groupsError).toBe('Permission set groups aren’t available');
    expect(normalizeGrantable({}).groupsError).toBeNull();
  });

  it('reads the outcome of an assign or remove', () => {
    expect(batchOutcome({ done: ['0PaA', 7], failed: [{ id: '0PSB', message: 'License mismatch' }, { id: '0PSC' }] })).toEqual({
      done: ['0PaA'],
      failed: [
        { id: '0PSB', message: 'License mismatch' },
        { id: '0PSC', message: 'Salesforce didn’t say why.' },
      ],
    });
  });
});

describe('permission sets', () => {
  it('matches ids whether they have 15 or 18 characters', () => {
    expect(sameId('0PS000000000001', '0PS000000000001AAA')).toBe(true);
    expect(sameId('0PS000000000001AAA', '0PS000000000002AAA')).toBe(false);
  });

  it('offers only what the user doesn’t have yet, by label', () => {
    const items = [grantable({ id: '0PS000000000002AAA', label: 'zeta' }), grantable({ id: '0PS000000000001AAA', label: 'Alpha' }), grantable({ id: '0PG000000000001AAA', group: true, label: 'Beta' })];
    const out = available(items, [assignment({ of: '0PS000000000001' })]);
    expect(out.map((g) => g.label)).toEqual(['Beta', 'zeta']);
  });

  it('searches every word over label, API name and description, by kind', () => {
    const items = [
      grantable({ id: '1', label: 'Sales Manager', name: 'Sales_Manager', description: 'Approves discounts' }),
      grantable({ id: '2', label: 'Sales Ops', name: 'SBQQ__Sales_Ops', group: true }),
      grantable({ id: '3', label: 'Service', name: 'Service_Agent' }),
    ];
    expect(filterGrantable(items, 'sales', 'all').map((g) => g.id)).toEqual(['1', '2']);
    expect(filterGrantable(items, 'sales discounts', 'all').map((g) => g.id)).toEqual(['1']);
    expect(filterGrantable(items, 'sbqq', 'all').map((g) => g.id)).toEqual(['2']);
    expect(filterGrantable(items, '', 'groups').map((g) => g.id)).toEqual(['2']);
    expect(filterGrantable(items, 'sales', 'sets').map((g) => g.id)).toEqual(['1']);
  });

  it('searches what a user has the same way', () => {
    const items = [assignment({ id: '1', label: 'Sales Manager' }), assignment({ id: '2', label: 'Flow Builder', name: 'Flow_Builder' })];
    expect(filterAssignments(items, 'flow_').map((a) => a.id)).toEqual(['2']);
    expect(filterAssignments(items, '  ')).toHaveLength(2);
  });

  it('sorts by label without minding case, then by API name', () => {
    const out = sortAssignments([assignment({ label: 'b', name: 'B' }), assignment({ label: 'A', name: 'Z' }), assignment({ label: 'a', name: 'Y' })]);
    expect(out.map((a) => a.name)).toEqual(['Y', 'Z', 'B']);
  });
});

describe('what each user can have done to them', () => {
  const active = { username: 'maya@acme.com', active: true, type: 'Standard' };

  it('allows everything for an active, unfrozen person', () => {
    expect(allowed(active, false, org('admin@acme.com'))).toEqual({ loginAs: null, reset: null, freeze: null });
  });

  it('blocks only logging in as someone frozen', () => {
    const a = allowed(active, true, org('admin@acme.com'));
    expect(a.loginAs).toMatch(/Unfreeze/);
    expect(a.reset).toBeNull();
    expect(a.freeze).toBeNull();
  });

  it('blocks everything for the connection’s own user, inactive users and system users', () => {
    expect(allowed({ ...active, username: 'Admin@Acme.com' }, false, org('admin@acme.com')).freeze).toMatch(/This is you/);
    expect(allowed({ ...active, active: false }, false, org('admin@acme.com')).reset).toMatch(/Inactive/);
    expect(allowed({ ...active, type: 'AutomatedProcess' }, false, org('admin@acme.com')).loginAs).toMatch(/Salesforce uses this user/);
  });

  it('leaves alone the users Salesforce runs itself, even with an ordinary user type', () => {
    // Insights Integration is Standard, but Salesforce won't freeze it again once unfrozen.
    const insights = { username: 'insightsintegration@00dfv002zzmnraa2yl.ext', active: true, type: 'Standard' };
    expect(isSystemUser(insights)).toBe(true);
    expect(allowed(insights, true, org('admin@acme.com')).freeze).toMatch(/Salesforce uses this user/);
    expect(isSystemUser({ username: 'autoproc@00d5j00000a1cmeear', type: 'Standard' })).toBe(true);
    expect(isSystemUser({ username: 'cloud@00d5j00000a1cme.ext', type: 'Standard' })).toBe(true);
    expect(isSystemUser({ username: 'maya@acme.com', type: 'Guest' })).toBe(true);
    expect(isSystemUser({ username: 'maya@00dash.example', type: 'Standard' })).toBe(false);
    expect(isSystemUser({ username: 'maya@acme.com', type: 'Standard' })).toBe(false);
  });

  it('labels Salesforce’s own users as System', () => {
    expect(kindLabel({ username: 'insightsintegration@00dfv002zzmnraa2yl.ext', type: 'Standard' })).toBe('System');
    expect(kindLabel({ username: 'ops@nordic.example', type: 'PowerPartner' })).toBe('Partner');
    expect(kindLabel({ username: 'maya@acme.com', type: 'Standard' })).toBeNull();
  });

  it('knows the connection’s own user without minding case', () => {
    expect(isSelf('ADMIN@acme.com', org('admin@acme.com'))).toBe(true);
    expect(isSelf('admin@acme.com', null)).toBe(false);
  });
});

describe('labels', () => {
  it('names the states, most important first', () => {
    expect(userState({ active: false, frozen: true, locked: true })).toBe('inactive');
    expect(userState({ active: true, frozen: true, locked: true })).toBe('frozen');
    expect(userState({ active: true, frozen: false, locked: true })).toBe('locked');
    expect(userState({ active: true, frozen: null, locked: null })).toBe('active');
  });

  it('gives short names to the kinds of user that aren’t regular ones', () => {
    expect(userTypeLabel('Standard')).toBeNull();
    expect(userTypeLabel(null)).toBeNull();
    expect(userTypeLabel('PowerPartner')).toBe('Partner');
    expect(userTypeLabel('CspLitePortal')).toBe('Customer');
    expect(userTypeLabel('AutomatedProcess')).toBe('System');
    expect(userTypeLabel('Something')).toBe('Something');
  });

  it('makes initials from names in any script', () => {
    expect(initials('Maya Chen')).toBe('MC');
    expect(initials('Ahmad')).toBe('A');
    expect(initials('Jean-Luc  Picard')).toBe('JP');
    expect(initials('Élodie Dubois')).toBe('ÉD');
    expect(initials('   ')).toBe('?');
  });

  it('says how long ago someone last logged in', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    expect(lastLoginText(null, now)).toBe('Never');
    expect(lastLoginText('2026-12-07T11:59:30.000+0000', now)).toBe('Just now');
    expect(lastLoginText('2026-12-07T11:15:00.000+0000', now)).toBe('45 min ago');
    expect(lastLoginText('2026-12-07T07:00:00.000+0000', now)).toBe('5 h ago');
    expect(lastLoginText('2026-12-06T12:00:00.000+0000', now)).toBe('1 day ago');
    expect(lastLoginText('2026-11-07T12:00:00.000+0000', now)).toBe('30 days ago');
    expect(lastLoginText('2026-03-07T12:00:00.000+0000', now)).toBe('9 months ago');
    expect(lastLoginText('2022-12-07T12:00:00.000+0000', now)).toBe('4 years ago');
  });

  it('counts only a successful login as one', () => {
    expect(loginOk('Success')).toBe(true);
    expect(loginOk('Invalid Password')).toBe(false);
    expect(loginOk(null)).toBe(false);
  });

  it('puts the errors people hit most in plain words', () => {
    expect(friendlyError('INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights')).toMatch(/Manage Users/);
    expect(friendlyError('DUPLICATE_VALUE: Duplicate PermissionSetAssignment')).toBe('The user already has this.');
    expect(friendlyError('owner or user is inactive')).toMatch(/inactive/);
    expect(friendlyError('You cannot edit this field')).toMatch(/only be changed in Setup/);
    expect(friendlyError('Something else')).toBe('Something else');
  });
});

describe('shown commands', () => {
  it('never puts a percent sign in what Windows passes to sf', () => {
    for (const line of [usersCmd.open('acme', '005000000000001AAA', 'loginAs', true), usersCmd.open('acme', '005000000000001AAA', 'setup', false)]) {
      expect(line).not.toContain('%');
    }
    expect(usersCmd.open('acme', '005000000000001AAA', 'loginAs', true)).toContain('suorgadminid=005000000000001&');
    expect(usersCmd.open('acme', '005000000000001AAA', 'loginAs', true)).toMatch(/--private --json$/);
  });

  it('shows the change a freeze, unfreeze or unlock makes', () => {
    expect(usersCmd.login('acme', 'freeze')).toContain('IsFrozen=true');
    expect(usersCmd.login('acme', 'unfreeze')).toContain('IsFrozen=false');
    expect(usersCmd.login('acme', 'unlock')).toContain('IsPasswordLocked=false');
  });

  it('shows the REST calls with the connection’s API path', () => {
    expect(usersCmd.reset('acme', 'services/data/v66.0', '005A')).toContain('services/data/v66.0/sobjects/User/005A/password --method DELETE');
    expect(usersCmd.remove('acme', 'services/data/v66.0', ['0PaA', '0PaB'])).toContain('ids=0PaA,0PaB&allOrNone=false');
  });

  it('shows the count query', () => {
    expect(usersCmd.counts('acme')).toContain('GROUP BY IsActive');
    expect(usersCmd.counts('acme')).toMatch(/--target-org acme --json$/);
  });
});
