// The Users page in the browser preview: acme's people, with profiles, roles,
// permission sets and groups, recent logins, and one user each frozen, locked out
// and inactive. Sandboxes get the same people with the sandbox's username suffix
// and emails ending in .invalid, as Salesforce does; scratch and Developer
// Edition orgs get a handful. Changes made on the page last until reload.

import type { Backend } from './backend';
import { sfId } from './mock-query';
import type { Ran } from './types';
import type { UserShow } from './users';

/** The mock's org shape (see mock.ts), as far as users go. */
interface Host {
  signedIn(target: string): { username: string; orgId?: string; isSandbox?: boolean; scratch?: boolean; instanceUrl?: string };
  productionCheck(o: ReturnType<Host['signedIn']>, confirmed: string | null, message: string): Promise<void>;
  ran(command: string, ms: number, result?: unknown): Promise<Ran>;
  fail(message: string, name?: string): never;
}

interface MockUser {
  id: string;
  name: string;
  username: string;
  email: string;
  alias: string;
  active: boolean;
  type: string;
  profile: string;
  license: string;
  role: string | null;
  manager: string | null;
  title: string | null;
  department: string | null;
  /** Hours since the last login; null for never. */
  lastLogin: number | null;
  created: number;
  passwordChanged: number | null;
  timeZone: string;
  locale: string;
  federationId: string | null;
  frozen: boolean;
  locked: boolean;
  /** Permission sets and groups, by API name. */
  grants: string[];
  /** Logins: hours ago and how it went. */
  logins: [number, string, string][];
}

interface MockGrant {
  id: string;
  name: string;
  label: string;
  description: string | null;
  group: boolean;
  status: string | null;
  /** Licenses it can't go with, and the permission Salesforce names. */
  needs?: { license: string; permission: string };
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const uid = (n: number) => `0055j00000Usr${pad(n, 2)}AAA`;
const DAY_H = 24;

const GRANTS: MockGrant[] = [
  ['API_Enabled', 'API Enabled', 'Lets integrations and the Salesforce CLI sign in as this user.'],
  ['Data_Export', 'Data Export', 'Weekly export and Data Loader exports.'],
  ['Deploy_Tools', 'Deploy Tools', 'Deploy and retrieve metadata, and run all Apex tests.'],
  ['Flow_Builder', 'Flow Builder', 'Build and run flows.', { license: 'Salesforce Platform', permission: 'Manage Flows' }],
  ['Knowledge_Author', 'Knowledge Author', 'Write and publish Knowledge articles.'],
  ['Manage_Price_Books', 'Manage Price Books', null],
  ['Report_Builder', 'Report Builder', 'Create and customize reports and dashboards.'],
  ['Sales_Ops_Tools', 'Sales Ops Tools', 'Mass transfer records, edit forecasts and manage territories.'],
  ['Service_Console', 'Service Console', 'The Service Console app and its macros.'],
  ['Survey_Creator', 'Survey Creator', null],
  ['Temp_Modify_All_Data', 'Modify All Data (temporary)', 'For data fixes. Remove it when the fix is done.'],
  ['Territory_Manager', 'Territory Manager', null],
  ['View_Setup', 'View Setup and Configuration', null],
  ['SBQQ__SteelBrickCPQAdmin', 'Salesforce CPQ Admin', 'Salesforce CPQ: configure products, prices and quote templates.'],
  ['SBQQ__SteelBrickCPQUser', 'Salesforce CPQ User', 'Salesforce CPQ: build and send quotes.'],
].map(([name, label, description, needs], i) => ({ id: `0PS5j00000Prm${pad(i + 1, 2)}GAA`, name: name as string, label: label as string, description: (description as string | null) ?? null, group: false, status: null, needs: needs as MockGrant['needs'] }));

const GROUPS: MockGrant[] = [
  ['Sales_Manager_Bundle', 'Sales Manager', 'Report Builder, Sales Ops Tools and forecast access for sales managers.', 'Updated'],
  ['Support_Agent_Bundle', 'Support Agent', 'Service Console, Knowledge and case macros.', 'Updated'],
  ['Release_Manager', 'Release Manager', 'Deploy Tools, API access and View Setup for whoever ships changes.', 'Updated'],
  ['Finance_Approvals', 'Finance Approvals', 'Approve discounts and contracts.', 'Outdated'],
].map(([name, label, description, status], i) => ({ id: `0PG5j00000Grp${pad(i + 1, 2)}GAA`, name, label, description, group: true, status }));

const ALL = [...GRANTS, ...GROUPS];
const grant = (name: string) => ALL.find((g) => g.name === name) as MockGrant;

const OK = 'Success';
const BAD_PASSWORD = 'Invalid Password';
const web = (h: number): [number, string, string] => [h, OK, 'mac'];
const people = (me: string): Omit<MockUser, 'id'>[] => {
  const u = (
    name: string,
    username: string,
    profile: string,
    role: string | null,
    lastLogin: number | null,
    grants: string[],
    more: Partial<MockUser> = {},
  ): Omit<MockUser, 'id'> => ({
    name,
    username,
    email: username.includes('@acme.example') ? username : `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@acme.example`,
    alias: name.replace(/[^A-Za-z]/g, '').slice(0, 5).toLowerCase(),
    active: true,
    type: 'Standard',
    profile,
    license: profile === 'Integration' ? 'Salesforce Integration' : profile === 'Read Only' ? 'Salesforce Platform' : 'Salesforce',
    role,
    manager: null,
    title: null,
    department: null,
    lastLogin,
    created: 900 * DAY_H,
    passwordChanged: lastLogin === null ? null : 40 * DAY_H,
    timeZone: 'America/Los_Angeles',
    locale: 'en_US',
    federationId: null,
    frozen: false,
    locked: false,
    grants,
    logins: lastLogin === null ? [] : [web(lastLogin), web(lastLogin + 26), web(lastLogin + 51), web(lastLogin + 75)],
    ...more,
  });
  return [
    u('Alex Morgan', me, 'System Administrator', 'CEO', 0.2, ['Deploy_Tools', 'API_Enabled', 'Release_Manager'], { title: 'Salesforce Admin', department: 'IT', created: 2100 * DAY_H }),
    u('Maya Chen', 'maya.chen@acme.example', 'Sales User', 'Sales Manager, West', 1.5, ['Sales_Manager_Bundle', 'Report_Builder', 'SBQQ__SteelBrickCPQUser', 'Sales_Ops_Tools', 'Survey_Creator'], {
      title: 'Regional Sales Manager',
      department: 'Sales',
      manager: 'Priya Nair',
      federationId: 'maya.chen@acme.example',
      created: 620 * DAY_H,
      passwordChanged: 52 * DAY_H,
      logins: [
        [1.5, OK, 'mac'],
        [6, OK, 'ios'],
        [27, OK, 'mac'],
        [49, BAD_PASSWORD, 'win'],
        [49.1, OK, 'mac'],
        [74, OK, 'ios'],
        [98, OK, 'mac'],
        [122, OK, 'mac'],
      ],
    }),
    u('Omar Haddad', 'omar.haddad@acme.example', 'Service Agent', 'Support Agent', 3, ['Support_Agent_Bundle', 'Knowledge_Author'], { title: 'Support Specialist', department: 'Support', manager: 'Sara Ali' }),
    u('Priya Nair', 'priya.nair@acme.example', 'Sales Manager', 'VP Sales', 20, ['Sales_Manager_Bundle', 'Report_Builder', 'Finance_Approvals'], {
      title: 'VP of Sales',
      department: 'Sales',
      locked: true,
      logins: [
        [0.4, 'Password Lockout', 'win'],
        [0.5, BAD_PASSWORD, 'win'],
        [0.6, BAD_PASSWORD, 'win'],
        [0.7, BAD_PASSWORD, 'win'],
        [20, OK, 'mac'],
        [44, OK, 'mac'],
      ],
    }),
    u('Integration User', 'integration@acme.example', 'Integration', null, 0.05, ['API_Enabled', 'Data_Export'], { alias: 'integ', department: 'IT', logins: [[0.05, OK, 'api'], [0.3, OK, 'api'], [0.55, OK, 'api'], [0.8, OK, 'api']] }),
    u('Lucas Martin', 'lucas.martin@acme.example', 'Marketing User', 'Marketing', 190, ['Report_Builder'], { title: 'Campaign Manager', department: 'Marketing', frozen: true }),
    u('Sara Ali', 'sara.ali@acme.example', 'Service Agent', 'Support Manager', 5, ['Support_Agent_Bundle', 'Service_Console', 'Knowledge_Author', 'Report_Builder'], { title: 'Support Lead', department: 'Support' }),
    u('Ben Okafor', 'ben.okafor@acme.example', 'Sales User', 'Sales Rep, East', 30, ['SBQQ__SteelBrickCPQUser'], { title: 'Account Executive', department: 'Sales', manager: 'Priya Nair' }),
    u('Chloé Dubois', 'chloe.dubois@acme.example', 'Sales User', 'Sales Rep, West', 4, ['SBQQ__SteelBrickCPQUser', 'Survey_Creator'], { title: 'Account Executive', department: 'Sales', manager: 'Maya Chen', timeZone: 'Europe/Paris', locale: 'fr_FR' }),
    u('Daniel Kim', 'daniel.kim@acme.example', 'System Administrator', 'CEO', 9, ['Deploy_Tools', 'Temp_Modify_All_Data', 'Release_Manager'], { title: 'Salesforce Developer', department: 'IT' }),
    u('Elena Rossi', 'elena.rossi@acme.example', 'Read Only', 'Finance', 400, ['Finance_Approvals'], { title: 'Controller', department: 'Finance' }),
    u('Fatima Zahra', 'fatima.zahra@acme.example', 'Service Agent', 'Support Agent', 2, ['Support_Agent_Bundle'], { title: 'Support Specialist', department: 'Support', manager: 'Sara Ali', timeZone: 'Africa/Casablanca' }),
    u('George Lee', 'george.lee@acme.example', 'Marketing User', 'Marketing', 70, ['Report_Builder', 'Survey_Creator'], { title: 'Marketing Analyst', department: 'Marketing' }),
    u('Hannah Weber', 'hannah.weber@acme.example', 'Sales User', 'Sales Rep, East', null, [], { title: 'Account Executive', department: 'Sales', created: 12 * DAY_H, timeZone: 'Europe/Berlin', locale: 'de_DE' }),
    u('Ivan Petrov', 'ivan.petrov@acme.example', 'Sales User', 'Sales Rep, East', 2400, ['SBQQ__SteelBrickCPQUser'], { active: false, title: 'Account Executive', department: 'Sales' }),
    u('Julia Santos', 'julia.santos@acme.example', 'Sales Manager', 'Sales Manager, East', 7, ['Sales_Manager_Bundle', 'SBQQ__SteelBrickCPQAdmin'], { title: 'Sales Manager', department: 'Sales', manager: 'Priya Nair', timeZone: 'America/Sao_Paulo' }),
    u('Kenji Tanaka', 'kenji.tanaka@acme.example', 'Service Agent', 'Support Agent', 11, ['Support_Agent_Bundle'], { title: 'Support Specialist', department: 'Support', manager: 'Sara Ali', timeZone: 'Asia/Tokyo', locale: 'ja_JP' }),
    u('Partner Portal: Nordic Solar', 'ops@nordicsolar.example', 'Partner Community User', 'Nordic Solar Partner User', 50, [], { type: 'PowerPartner', license: 'Partner Community', email: 'ops@nordicsolar.example' }),
    u('Automated Process', 'autoproc@00d5j00000a1cmeear', '', null, null, [], { type: 'AutomatedProcess', license: '', email: 'autoproc@00d5j00000a1cmeear', profile: '' }),
  ];
};

/** A sandbox's username: the production one with the sandbox's suffix. */
const sandboxed = (username: string, suffix: string) => (username.startsWith('autoproc@') ? username : `${username}.${suffix}`);

function seedFor(o: ReturnType<Host['signedIn']>): MockUser[] {
  const me = o.username;
  if (o.scratch || /develop|trailblaze/.test(o.instanceUrl ?? '')) {
    return people(me)
      .filter((p) => ['Alex Morgan', 'Integration User', 'Automated Process'].includes(p.name))
      .map((p, i) => ({ ...p, id: uid(i + 1), name: p.name === 'Alex Morgan' ? 'User User' : p.name, grants: p.grants.filter((g) => !g.startsWith('SBQQ')) }));
  }
  const suffix = o.isSandbox ? me.split('.').pop() : null;
  return people(me).map((p, i) => ({
    ...p,
    id: uid(i + 1),
    username: suffix && p.username !== me ? sandboxed(p.username, suffix) : p.username,
    email: suffix && !p.email.startsWith('autoproc@') ? `${p.email}.invalid` : p.email,
  }));
}

const DEVICES: Record<string, { app: string; browser: string; platform: string; type: string; ip: string }> = {
  mac: { app: 'Browser', browser: 'Chrome 143', platform: 'Mac OSX', type: 'Application', ip: '203.0.113.24' },
  win: { app: 'Browser', browser: 'Edge 143', platform: 'Windows 11', type: 'Application', ip: '198.51.100.71' },
  ios: { app: 'Salesforce for iOS', browser: 'Unknown', platform: 'iPhone', type: 'Remote Access 2.0', ip: '192.0.2.18' },
  api: { app: 'Salesforce CLI', browser: 'Unknown', platform: 'Unknown', type: 'Remote Access 2.0', ip: '198.51.100.12' },
};

type UserCalls = Pick<Backend, 'usersSearch' | 'usersCounts' | 'userDetail' | 'permsetsList' | 'permsetsAssign' | 'permsetsRemove' | 'userLoginSet' | 'userPasswordReset' | 'userOpen'>;

/** A Users-page user as a User record, for the record panel, and saving changes to it. */
interface UserRecords {
  /** The user's record, or null when the id isn't one of the Users page's people. */
  userRecord(target: string, id: string): Record<string, unknown> | null;
  /** Saves changed fields, as `recordUpdate` returns it, or null when the id isn't one of them. */
  userSave(target: string, id: string, values: Record<string, unknown>): { saved: boolean; errors: { message: string; code: string; fields: string[] }[] } | null;
}

const PROFILES = ['System Administrator', 'Standard User', 'Sales User', 'Sales Manager', 'Marketing User', 'Read Only', 'Integration', 'Partner Community User', 'Analytics Cloud Integration User'];
const ROLES = ['CEO', 'VP Sales', 'Sales Manager, West', 'Sales Rep, West', 'Marketing', 'Finance', 'Support'];
const refId = (object: string, list: string[], name: string | null) => (name === null ? null : sfId(object, Math.max(0, list.indexOf(name)) + 1));

export function mockUsersCalls(host: Host): UserCalls & UserRecords {
  const byOrg = new Map<string, MockUser[]>();
  const usersOf = (o: ReturnType<Host['signedIn']>) => {
    if (!byOrg.has(o.username)) byOrg.set(o.username, seedFor(o));
    return byOrg.get(o.username) as MockUser[];
  };
  const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString().replace('Z', '+0000');
  const find = (o: ReturnType<Host['signedIn']>, id: string) => usersOf(o).find((u) => u.id.slice(0, 15) === id.slice(0, 15)) ?? host.fail('This user isn’t in the org any more, or you can’t see them.');
  const assignmentId = (u: MockUser, g: MockGrant) => `0Pa5j0000${u.id.slice(13, 15)}${g.id.slice(13, 15)}${g.group ? 'G' : 'S'}CAA`.padEnd(18, 'A').slice(0, 18);
  const row = (u: MockUser) => ({
    id: u.id,
    name: u.name,
    username: u.username,
    email: u.email,
    active: u.active,
    type: u.type,
    profile: u.profile || null,
    role: u.role,
    lastLogin: u.lastLogin === null ? null : at(u.lastLogin),
    frozen: u.frozen,
    locked: u.locked,
  });
  const prodMessage = 'This is a production org. Changes to users there are real.';
  // When this session assigned something, by assignment id, so it shows as just now.
  const assignedAt = new Map<string, number>();

  return {
    async usersSearch(target, search, show: UserShow) {
      const o = host.signedIn(target);
      const words = search.toLowerCase().split(/\s+/).filter(Boolean);
      const users = usersOf(o)
        .filter((u) => (show === 'active' ? u.active : show === 'inactive' ? !u.active : show === 'frozen' ? u.frozen : true))
        .filter((u) => words.every((w) => `${u.name} ${u.username} ${u.email}`.toLowerCase().includes(w)))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(row);
      return host.ran(`sf data query --query "SELECT Id, Name, Username, Email, IsActive, UserType, Profile.Name, UserRole.Name, LastLoginDate FROM User …" --target-org ${target} --json`, 650, { users, more: false });
    },

    async usersCounts(target) {
      const o = host.signedIn(target);
      const all = usersOf(o);
      const active = all.filter((u) => u.active).length;
      return host.ran(`sf data query --query "SELECT IsActive, COUNT(Id) n FROM User GROUP BY IsActive" --target-org ${target} --json`, 500, {
        active,
        inactive: all.length - active,
        all: all.length,
        frozen: all.filter((u) => u.frozen).length,
      });
    },

    userRecord(target, id) {
      const o = host.signedIn(target);
      const u = usersOf(o).find((x) => x.id.slice(0, 15) === id.slice(0, 15));
      if (!u) return null;
      const space = u.name.lastIndexOf(' ');
      const manager = u.manager ? (usersOf(o).find((x) => x.name === u.manager)?.id ?? null) : null;
      return {
        attributes: { type: 'User', url: `/services/data/v68.0/sobjects/User/${u.id}` },
        Id: u.id,
        Name: u.name,
        Username: u.username,
        FirstName: space > 0 ? u.name.slice(0, space) : null,
        LastName: space > 0 ? u.name.slice(space + 1) : u.name,
        Email: u.email,
        Alias: u.alias,
        IsActive: u.active,
        ProfileId: refId('Profile', PROFILES, u.profile),
        UserRoleId: refId('UserRole', ROLES, u.role),
        ManagerId: manager,
        Title: u.title,
        Department: u.department,
        Phone: null,
        FederationIdentifier: u.federationId,
        TimeZoneSidKey: u.timeZone,
        LocaleSidKey: u.locale,
        LanguageLocaleKey: u.locale.startsWith('fr') ? 'fr' : u.locale.startsWith('de') ? 'de' : u.locale.startsWith('ja') ? 'ja' : 'en_US',
        LastLoginDate: u.lastLogin === null ? null : at(u.lastLogin),
        CreatedDate: at(u.created),
        CreatedById: usersOf(o)[0].id,
        LastModifiedDate: at(Math.min(u.created, 30 * DAY_H)),
        LastModifiedById: usersOf(o)[0].id,
        SystemModstamp: at(Math.min(u.created, 30 * DAY_H)),
      };
    },

    userSave(target, id, values) {
      const o = host.signedIn(target);
      const u = usersOf(o).find((x) => x.id.slice(0, 15) === id.slice(0, 15));
      if (!u) return null;
      const str = (k: string) => (typeof values[k] === 'string' ? (values[k] as string).trim() : values[k] === null ? '' : undefined);
      const errors: { message: string; code: string; fields: string[] }[] = [];
      const username = str('Username');
      if (username !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(username)) errors.push({ message: 'Username must be in the form of an email address (for example, john@acme.com)', code: 'INVALID_NEW_VALUE', fields: ['Username'] });
      else if (username !== undefined && usersOf(o).some((x) => x !== u && x.username.toLowerCase() === username.toLowerCase())) errors.push({ message: 'Duplicate Username.<br>The username already exists in this or another Salesforce organization. Usernames must be unique across all Salesforce organizations.', code: 'DUPLICATE_USERNAME', fields: ['Username'] });
      const email = str('Email');
      if (email !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.push({ message: 'Email: invalid email address: ' + email, code: 'INVALID_EMAIL_ADDRESS', fields: ['Email'] });
      if (str('LastName') === '') errors.push({ message: 'Required fields are missing: [LastName]', code: 'REQUIRED_FIELD_MISSING', fields: ['LastName'] });
      if (values.IsActive === false && u.username === o.username) errors.push({ message: 'You cannot deactivate yourself.', code: 'FIELD_INTEGRITY_EXCEPTION', fields: ['IsActive'] });
      if (errors.length) return { saved: false, errors };
      const space = u.name.lastIndexOf(' ');
      const first = str('FirstName') ?? (space > 0 ? u.name.slice(0, space) : '');
      const last = str('LastName') ?? (space > 0 ? u.name.slice(space + 1) : u.name);
      if ('FirstName' in values || 'LastName' in values) u.name = [first, last].filter(Boolean).join(' ');
      if (username !== undefined) u.username = username;
      if (email !== undefined) u.email = email;
      if (str('Alias') !== undefined) u.alias = str('Alias') as string;
      if (typeof values.IsActive === 'boolean') u.active = values.IsActive;
      if ('Title' in values) u.title = str('Title') || null;
      if ('Department' in values) u.department = str('Department') || null;
      if ('FederationIdentifier' in values) u.federationId = str('FederationIdentifier') || null;
      if (str('TimeZoneSidKey')) u.timeZone = str('TimeZoneSidKey') as string;
      if (str('LocaleSidKey')) u.locale = str('LocaleSidKey') as string;
      return { saved: true, errors: [] };
    },

    async userDetail(target, id) {
      const o = host.signedIn(target);
      const u = find(o, id);
      const permsets = u.grants.map((name, i) => {
        const g = grant(name);
        const aid = assignmentId(u, g);
        const added = assignedAt.get(aid);
        return { id: aid, of: g.id, group: g.group, name: g.name, label: g.label, description: g.description, since: added === undefined ? at((i + 1) * 13 * DAY_H) : at((Date.now() - added) / 3_600_000) };
      });
      const logins = u.logins.map(([h, status, device]) => {
        const d = DEVICES[device];
        return { time: at(h), status, ip: d.ip, type: d.type, application: d.app, browser: d.browser, platform: d.platform };
      });
      return host.ran(`sf data query --query "SELECT Id, Name, Username, Email, Profile.Name, UserRole.Name, … FROM User WHERE Id = '${u.id}'" --target-org ${target} --json`, 900, {
        user: {
          id: u.id,
          name: u.name,
          username: u.username,
          email: u.email,
          alias: u.alias,
          title: u.title,
          department: u.department,
          active: u.active,
          type: u.type,
          profile: u.profile || null,
          license: u.license || null,
          role: u.role,
          manager: u.manager,
          lastLogin: u.lastLogin === null ? null : at(u.lastLogin),
          passwordChanged: u.passwordChanged === null ? null : at(u.passwordChanged),
          created: at(u.created),
          timeZone: u.timeZone,
          locale: u.locale,
          language: u.locale.startsWith('fr') ? 'fr' : u.locale.startsWith('de') ? 'de' : u.locale.startsWith('ja') ? 'ja' : 'en_US',
          federationId: u.federationId,
        },
        login: u.type === 'AutomatedProcess' ? null : { id: `0605j00000Lgn${u.id.slice(13, 15)}AAA`, frozen: u.frozen, locked: u.locked },
        permsets,
        logins,
        errors: {},
      });
    },

    async permsetsList(target) {
      const o = host.signedIn(target);
      const items = (o.scratch ? ALL.filter((g) => !g.name.startsWith('SBQQ')) : ALL).map(({ id, group, name, label, description, status }) => ({ id, group, name, label, description, status }));
      return host.ran(`sf data query --query "SELECT Id, Name, Label, NamespacePrefix, Description FROM PermissionSet WHERE IsOwnedByProfile = false AND PermissionSetGroupId = null ORDER BY Label LIMIT 2000" --target-org ${target} --json`, 800, { items, errors: {} });
    },

    async permsetsAssign(target, id, ids, confirmed) {
      const o = host.signedIn(target);
      await host.productionCheck(o, confirmed, prodMessage);
      const u = find(o, id);
      const done: string[] = [];
      const failed: { id: string; message: string }[] = [];
      for (const gid of ids) {
        const g = ALL.find((x) => x.id === gid) ?? host.fail('That isn’t a permission set or a group.');
        if (u.grants.includes(g.name)) failed.push({ id: gid, message: 'Duplicate PermissionSetAssignment. Assignee: ' + u.id + '; Permission Set: ' + g.id });
        else if (g.needs && u.license === g.needs.license) failed.push({ id: gid, message: `The user license doesn't allow the permission: ${g.needs.permission}` });
        else {
          u.grants.push(g.name);
          assignedAt.set(assignmentId(u, g), Date.now());
          done.push(gid);
        }
      }
      return host.ran(`sf api request rest services/data/v68.0/composite/sobjects --method POST --body @assignments.json --target-org ${target} --json`, 1100, { done, failed });
    },

    async permsetsRemove(target, ids, confirmed) {
      const o = host.signedIn(target);
      await host.productionCheck(o, confirmed, prodMessage);
      const done: string[] = [];
      for (const u of usersOf(o)) {
        for (const name of [...u.grants]) {
          const aid = assignmentId(u, grant(name));
          if (ids.includes(aid)) {
            u.grants = u.grants.filter((n) => n !== name);
            done.push(aid);
          }
        }
      }
      const failed = ids.filter((x) => !done.includes(x)).map((x) => ({ id: x, message: 'entity is deleted' }));
      return host.ran(`sf api request rest "services/data/v68.0/composite/sobjects?ids=${ids.join(',')}&allOrNone=false" --method DELETE --body @empty.txt --target-org ${target} --json`, 900, { done, failed });
    },

    async userLoginSet(target, id, change, confirmed) {
      const o = host.signedIn(target);
      await host.productionCheck(o, confirmed, prodMessage);
      const u = find(o, id);
      if (change === 'freeze') u.frozen = true;
      else if (change === 'unfreeze') u.frozen = false;
      else u.locked = false;
      const values = change === 'freeze' ? 'IsFrozen=true' : change === 'unfreeze' ? 'IsFrozen=false' : 'IsPasswordLocked=false';
      return host.ran(`sf data update record --sobject UserLogin --record-id 0605j00000Lgn${u.id.slice(13, 15)}AAA --values ${values} --target-org ${target} --json`, 1000, { id: u.id, success: true });
    },

    async userPasswordReset(target, id, confirmed) {
      const o = host.signedIn(target);
      await host.productionCheck(o, confirmed, prodMessage);
      const u = find(o, id);
      u.locked = false;
      u.passwordChanged = 0;
      return host.ran(`sf api request rest services/data/v68.0/sobjects/User/${u.id}/password --method DELETE --body @empty.txt --target-org ${target} --json`, 1200, { password: 'kT4vQm9xR2' });
    },

    async userOpen(target, id, page, privateWindow) {
      const o = host.signedIn(target);
      const u = find(o, id);
      const path = page === 'setup' ? `lightning/setup/ManageUsers/page?address=/${u.id}?noredirect=1` : `servlet/servlet.su?oid=${(o.orgId ?? '').slice(0, 15)}&suorgadminid=${u.id.slice(0, 15)}&retURL=/lightning/setup/ManageUsers/home&targetURL=/`;
      return host.ran(`sf org open --target-org ${target} --path "${path}"${privateWindow ? ' --private' : ''} --json`, 1100, { orgId: o.orgId, username: o.username });
    },
  };
}
