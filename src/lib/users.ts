// The Users page's logic: reading what the core returns about users, their
// permission sets and logins, which actions fit a user, and the sf commands
// shown for them. The Rust side is src-tauri/src/users.rs.

import { parseSfTime } from './orginfo';
import { shellArg } from './shell';
import type { Org } from './types';

/** Which users the list shows. */
export type UserShow = 'active' | 'frozen' | 'inactive' | 'all';
export const USER_SHOWS: UserShow[] = ['active', 'frozen', 'inactive', 'all'];

export interface UserRow {
  id: string;
  name: string;
  username: string;
  email: string | null;
  active: boolean;
  type: string | null;
  profile: string | null;
  role: string | null;
  lastLogin: string | null;
  /** Null when sfDesk couldn't read it (it needs the Manage Users permission). */
  frozen: boolean | null;
  locked: boolean | null;
}

export interface UserList {
  users: UserRow[];
  /** The list stopped at its limit: searching finds the others. */
  more: boolean;
}

/** A permission set or permission set group the user has. */
export interface Assignment {
  /** The assignment's own id (0Pa), which removing it needs. */
  id: string;
  /** The permission set (0PS) or group (0PG). */
  of: string;
  group: boolean;
  /** API name, with its namespace: `ns__Name`. */
  name: string;
  label: string;
  description: string | null;
  /** When the assignment last changed, which is usually when it was made. */
  since: string | null;
}

export interface LoginEvent {
  time: string | null;
  status: string | null;
  ip: string | null;
  type: string | null;
  application: string | null;
  browser: string | null;
  platform: string | null;
}

export interface UserInfo {
  id: string;
  name: string;
  username: string;
  email: string | null;
  alias: string | null;
  title: string | null;
  department: string | null;
  active: boolean;
  type: string | null;
  profile: string | null;
  license: string | null;
  role: string | null;
  manager: string | null;
  lastLogin: string | null;
  passwordChanged: string | null;
  created: string | null;
  timeZone: string | null;
  locale: string | null;
  language: string | null;
  federationId: string | null;
}

export interface PartError {
  message: string;
  name: string | null;
}

export interface UserDetail {
  user: UserInfo;
  /** Null when there's no UserLogin row, or it couldn't be read (see errors.login). */
  login: { id: string; frozen: boolean | null; locked: boolean | null } | null;
  permsets: Assignment[] | null;
  logins: LoginEvent[] | null;
  errors: Partial<Record<'login' | 'permsets' | 'logins', PartError>>;
}

/** A permission set or group that can be assigned. */
export interface Grantable {
  id: string;
  group: boolean;
  name: string;
  label: string;
  description: string | null;
  /** A group's status: Updated, Outdated, Updating or Failed. */
  status: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function normalizeUser(raw: unknown): UserRow {
  const r = obj(raw);
  return {
    id: str(r.id) ?? '',
    name: str(r.name) ?? str(r.username) ?? '',
    username: str(r.username) ?? '',
    email: str(r.email),
    active: r.active === true,
    type: str(r.type),
    profile: str(r.profile),
    role: str(r.role),
    lastLogin: str(r.lastLogin),
    frozen: bool(r.frozen),
    locked: bool(r.locked),
  };
}

/** How many users each list holds. A null count couldn't be read. */
export type UserCounts = Record<UserShow, number | null>;

export function normalizeCounts(raw: unknown): UserCounts {
  const r = obj(raw);
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
  return { active: n(r.active), frozen: n(r.frozen), inactive: n(r.inactive), all: n(r.all) };
}

export function normalizeUserList(raw: unknown): UserList {
  const r = obj(raw);
  return { users: list(r.users).map(normalizeUser).filter((u) => u.id), more: r.more === true };
}

function normalizeAssignment(raw: unknown): Assignment {
  const r = obj(raw);
  const name = str(r.name) ?? '';
  return { id: str(r.id) ?? '', of: str(r.of) ?? '', group: r.group === true, name, label: str(r.label) ?? name, description: str(r.description), since: str(r.since) };
}

function normalizeLogin(raw: unknown): LoginEvent {
  const r = obj(raw);
  return { time: str(r.time), status: str(r.status), ip: str(r.ip), type: str(r.type), application: str(r.application), browser: str(r.browser), platform: str(r.platform) };
}

function partErrors(raw: unknown): UserDetail['errors'] {
  const r = obj(raw);
  const out: UserDetail['errors'] = {};
  for (const key of ['login', 'permsets', 'logins'] as const) {
    const e = obj(r[key]);
    if (str(e.message)) out[key] = { message: str(e.message) as string, name: str(e.name) };
  }
  return out;
}

export function normalizeDetail(raw: unknown): UserDetail {
  const r = obj(raw);
  const u = obj(r.user);
  const user: UserInfo = {
    id: str(u.id) ?? '',
    name: str(u.name) ?? str(u.username) ?? '',
    username: str(u.username) ?? '',
    email: str(u.email),
    alias: str(u.alias),
    title: str(u.title),
    department: str(u.department),
    active: u.active === true,
    type: str(u.type),
    profile: str(u.profile),
    license: str(u.license),
    role: str(u.role),
    manager: str(u.manager),
    lastLogin: str(u.lastLogin),
    passwordChanged: str(u.passwordChanged),
    created: str(u.created),
    timeZone: str(u.timeZone),
    locale: str(u.locale),
    language: str(u.language),
    federationId: str(u.federationId),
  };
  const l = r.login && typeof r.login === 'object' ? obj(r.login) : null;
  return {
    user,
    login: l && str(l.id) ? { id: str(l.id) as string, frozen: bool(l.frozen), locked: bool(l.locked) } : null,
    permsets: Array.isArray(r.permsets) ? sortAssignments(r.permsets.map(normalizeAssignment).filter((a) => a.id)) : null,
    logins: Array.isArray(r.logins) ? r.logins.map(normalizeLogin) : null,
    errors: partErrors(r.errors),
  };
}

export function normalizeGrantable(raw: unknown): { items: Grantable[]; groupsError: string | null } {
  const r = obj(raw);
  const items = list(r.items)
    .map((x) => {
      const g = obj(x);
      const name = str(g.name) ?? '';
      return { id: str(g.id) ?? '', group: g.group === true, name, label: str(g.label) ?? name, description: str(g.description), status: str(g.status) };
    })
    .filter((g) => g.id);
  return { items, groupsError: str(obj(obj(r.errors).groups).message) };
}

/** By label, as people know them, with groups among the permission sets. */
export function sortAssignments(a: Assignment[]): Assignment[] {
  return [...a].sort((x, y) => x.label.localeCompare(y.label, undefined, { sensitivity: 'base' }) || x.name.localeCompare(y.name));
}

/** The same record id, whether it's written with 15 or 18 characters. */
export const sameId = (a: string, b: string) => a.slice(0, 15) === b.slice(0, 15);

/** What the user doesn't have yet, by label. */
export function available(items: Grantable[], assigned: Assignment[]): Grantable[] {
  return items
    .filter((g) => !assigned.some((a) => sameId(a.of, g.id)))
    .sort((x, y) => x.label.localeCompare(y.label, undefined, { sensitivity: 'base' }) || x.name.localeCompare(y.name));
}

export type GrantKind = 'all' | 'sets' | 'groups';

/** Permission sets and groups whose label, API name or description has every word typed. */
export function filterGrantable(items: Grantable[], search: string, kind: GrantKind): Grantable[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((g) => {
    if (kind === 'sets' && g.group) return false;
    if (kind === 'groups' && !g.group) return false;
    const hay = `${g.label} ${g.name} ${g.description ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** The same search over what a user has. */
export function filterAssignments(items: Assignment[], search: string): Assignment[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((a) => words.every((w) => `${a.label} ${a.name} ${a.description ?? ''}`.toLowerCase().includes(w)));
}

/** A short name for the kinds of user that aren't regular Salesforce users. Null for those. */
export function userTypeLabel(type: string | null): string | null {
  switch (type) {
    case null:
    case 'Standard':
      return null;
    case 'PowerPartner':
    case 'Partner':
      return 'Partner';
    case 'PowerCustomerSuccess':
    case 'CustomerSuccess':
    case 'CspLitePortal':
    case 'SelfService':
      return 'Customer';
    case 'CsnOnly':
      return 'Chatter';
    case 'Guest':
      return 'Guest';
    case 'AutomatedProcess':
    case 'CloudIntegrationUser':
      return 'System';
    default:
      return type;
  }
}

/** A user's state as the list shows it, most important first. */
export type UserState = 'inactive' | 'frozen' | 'locked' | 'active';

export function userState(u: { active: boolean; frozen: boolean | null; locked: boolean | null }): UserState {
  if (!u.active) return 'inactive';
  if (u.frozen) return 'frozen';
  if (u.locked) return 'locked';
  return 'active';
}

export const STATE_LABEL: Record<UserState, string> = { inactive: 'Inactive', frozen: 'Frozen', locked: 'Locked out', active: 'Active' };

/** "MC" for Maya Chen; one letter for one name. */
export function initials(name: string): string {
  const parts = name
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return '?';
  const first = [...parts[0]][0] ?? '';
  const last = parts.length > 1 ? ([...parts[parts.length - 1]][0] ?? '') : '';
  return (first + last).toUpperCase();
}

/**
 * Users Salesforce makes and runs itself: Automated Process, Platform Integration,
 * Insights Integration, site guests and the like. Some have an ordinary user type,
 * but their usernames end in the org's ID, like insightsintegration@00d….ext.
 * Salesforce can refuse to freeze one again once it's unfrozen, so sfDesk leaves
 * them alone.
 */
export function isSystemUser(u: { username: string; type: string | null }): boolean {
  if (u.type === 'AutomatedProcess' || u.type === 'CloudIntegrationUser' || u.type === 'Guest') return true;
  return /@00d[a-z0-9]{12}(?:[a-z0-9]{3})?(?:\.ext)?$/i.test(u.username);
}

/** The short label for a user's kind, with Salesforce's own users as System. */
export const kindLabel = (u: { username: string; type: string | null }) => (isSystemUser(u) ? 'System' : userTypeLabel(u.type));

/** The connection's own user: sfDesk doesn't freeze, reset or log in as them. */
export const isSelf = (username: string, org: Org | null) => !!org && username.toLowerCase() === org.username.toLowerCase();

/** Why an action can't be used for this user, or null when it can. */
export interface Allowed {
  loginAs: string | null;
  reset: string | null;
  freeze: string | null;
}

export function allowed(u: { username: string; active: boolean; type: string | null }, frozen: boolean | null, org: Org | null): Allowed {
  if (isSelf(u.username, org)) {
    const why = `This is you: ${org?.name ?? 'the connection'} signs in as this user.`;
    return { loginAs: why, reset: why, freeze: why };
  }
  if (!u.active) {
    const why = 'Inactive users can’t log in. Activate them in Setup first.';
    return { loginAs: why, reset: why, freeze: why };
  }
  if (isSystemUser(u)) {
    const why = 'Salesforce uses this user itself, so it can’t log in like a person.';
    return { loginAs: why, reset: why, freeze: why };
  }
  return { loginAs: frozen ? 'Frozen users can’t log in. Unfreeze them first.' : null, reset: null, freeze: null };
}

/** "Success" is the only login status that let the person in. */
export const loginOk = (status: string | null) => (status ?? '').toLowerCase() === 'success';

/** How long ago a user last logged in, or "Never". */
export function lastLoginText(iso: string | null, now = Date.now()): string {
  const at = parseSfTime(iso);
  if (at === null) return 'Never';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86_400);
  if (d < 60) return `${d} ${d === 1 ? 'day' : 'days'} ago`;
  const m = Math.round(d / 30.4);
  if (m < 24) return `${m} months ago`;
  return `${Math.round(d / 365)} years ago`;
}

/** A date with the time, in this computer's time zone: "Dec 1, 2026, 09:30". */
export function when(iso: string | null): string {
  const at = parseSfTime(iso);
  if (at === null) return '';
  return new Date(at).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** A date alone: "Dec 1, 2026". */
export function day(iso: string | null): string {
  const at = parseSfTime(iso);
  if (at === null) return '';
  return new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** What happened to each permission set sent: `{done, failed}` from the core. */
export function batchOutcome(raw: unknown): { done: string[]; failed: { id: string; message: string }[] } {
  const r = obj(raw);
  return {
    done: list(r.done).filter((x): x is string => typeof x === 'string'),
    failed: list(r.failed)
      .map((x) => obj(x))
      .map((f) => ({ id: str(f.id) ?? '', message: str(f.message) ?? 'Salesforce didn’t say why.' })),
  };
}

/** Plain words for the errors Salesforce gives most often on this page. */
export function friendlyError(message: string): string {
  if (/INSUFFICIENT_ACCESS|insufficient access/i.test(message)) return 'Your user can’t do this here. It needs the Manage Users permission.';
  if (/DUPLICATE_VALUE|Duplicate PermissionSetAssignment/i.test(message)) return 'The user already has this.';
  if (/owner or user is inactive|INACTIVE_OWNER_OR_USER/i.test(message)) return 'This user is inactive. Activate them in Setup first.';
  if (/You cannot edit this field/i.test(message)) return 'Salesforce doesn’t allow this change for this user. Some users that Salesforce runs itself can only be changed in Setup, if at all.';
  return message;
}

/**
 * The commands shown with "Show sf commands", matching what the core runs. `api`
 * is where the connection's REST requests go, like services/data/v68.0.
 */
export const usersCmd = {
  counts: (target: string) => `sf data query --query "SELECT IsActive, COUNT(Id) n FROM User GROUP BY IsActive" --target-org ${shellArg(target)} --json`,
  search: (target: string) => `sf data query --query "SELECT Id, Name, Username, Email, IsActive, Profile.Name, … FROM User WHERE … ORDER BY Name LIMIT 200" --target-org ${shellArg(target)} --json`,
  detail: (target: string, id: string) => `sf data query --query "SELECT Id, Name, Username, Email, Profile.Name, UserRole.Name, … FROM User WHERE Id = '${id}'" --target-org ${shellArg(target)} --json`,
  permsets: (target: string) => `sf data query --query "SELECT Id, Name, Label, NamespacePrefix, Description FROM PermissionSet WHERE IsOwnedByProfile = false AND PermissionSetGroupId = null ORDER BY Label LIMIT 2000" --target-org ${shellArg(target)} --json`,
  assign: (target: string, api: string) => `sf api request rest ${api}/composite/sobjects --method POST --body @assignments.json --target-org ${shellArg(target)} --json`,
  remove: (target: string, api: string, ids: string[]) => `sf api request rest "${api}/composite/sobjects?ids=${ids.join(',')}&allOrNone=false" --method DELETE --body @empty.txt --target-org ${shellArg(target)} --json`,
  login: (target: string, change: 'freeze' | 'unfreeze' | 'unlock') =>
    `sf data update record --sobject UserLogin --record-id … --values ${change === 'freeze' ? 'IsFrozen=true' : change === 'unfreeze' ? 'IsFrozen=false' : 'IsPasswordLocked=false'} --target-org ${shellArg(target)} --json`,
  reset: (target: string, api: string, id: string) => `sf api request rest ${api}/sobjects/User/${id}/password --method DELETE --body @empty.txt --target-org ${shellArg(target)} --json`,
  open: (target: string, id: string, page: 'setup' | 'loginAs', priv: boolean) =>
    `sf org open --target-org ${shellArg(target)} --path "${page === 'setup' ? `lightning/setup/ManageUsers/page?address=/${id}?noredirect=1` : `servlet/servlet.su?oid=…&suorgadminid=${id.slice(0, 15)}&retURL=/lightning/setup/ManageUsers/home&targetURL=/`}"${priv ? ' --private' : ''} --json`,
};
