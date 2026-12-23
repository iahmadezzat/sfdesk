// Turns `sf org list --all --json` output into the rows sfDesk shows.
// Pure functions only, so they are easy to test.

import { groupEntries, pushRecent, rankEntries } from './palette';
import { shellArg } from './shell';
import type { Kind, Org, Settings, StatusKey } from './types';

export const DAY = 24 * 60 * 60 * 1000;
/** Orgs not used for this long are marked Stale. */
export const STALE_DAYS = 90;
/** Scratch orgs this close to expiry are marked Expires soon. */
export const EXPIRING_DAYS = 3;

export type ToneKey = 'green' | 'amber' | 'orange' | 'red' | 'slate' | 'gray';

export const STATUS: Record<StatusKey, { label: string; tone: ToneKey; attention: boolean; busy?: boolean }> = {
  connected: { label: 'Connected', tone: 'green', attention: false },
  unknown: { label: 'Not checked', tone: 'gray', attention: false },
  checking: { label: 'Checking…', tone: 'gray', attention: false, busy: true },
  signing: { label: 'Signing in…', tone: 'gray', attention: false, busy: true },
  expiring: { label: 'Expires soon', tone: 'amber', attention: true },
  relogin: { label: 'Needs sign-in', tone: 'orange', attention: true },
  expired: { label: 'Expired', tone: 'red', attention: true },
  down: { label: 'Unreachable', tone: 'slate', attention: true },
  // Unused for a long time is worth seeing, but nothing is broken, so it is not "needs attention".
  stale: { label: 'Stale', tone: 'gray', attention: false },
};

export const KINDS: Record<Kind, { label: string; color: string; initial: string }> = {
  prod: { label: 'Production', color: '#2b5fd9', initial: 'P' },
  dev: { label: 'Developer org', color: '#7a3fd6', initial: 'D' },
  sandbox: { label: 'Sandbox', color: '#b45309', initial: 'S' },
  scratch: { label: 'Scratch org', color: '#0f766e', initial: 'X' },
};

export const CATS: { key: Kind; title: string }[] = [
  { key: 'prod', title: 'Production' },
  { key: 'dev', title: 'Developer orgs' },
  { key: 'sandbox', title: 'Sandboxes' },
  { key: 'scratch', title: 'Scratch orgs' },
];

export type FilterKey = 'all' | 'attention' | Kind;

export const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'attention', label: 'Needs attention' },
  { key: 'prod', label: 'Production' },
  { key: 'dev', label: 'Developer' },
  { key: 'sandbox', label: 'Sandboxes' },
  { key: 'scratch', label: 'Scratch' },
];

export function matches(o: Org, f: FilterKey): boolean {
  if (f === 'all') return true;
  if (f === 'attention') return STATUS[o.status].attention;
  return o.kind === f;
}

/** Makes typed text into a valid sf alias: letters, digits, dot, dash, underscore. */
export function slug(v: string | null | undefined): string {
  return (v ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 80);
}

/**
 * Whether the core can hand this name to sf as a target. Matches `sf::check_target`:
 * letters, digits, `. - _ @ +`, spaces inside, and the `:` and `/` of an org URL
 * that someone used as its name. An alias made outside sfDesk with anything else,
 * like "Acme (UAT)", still works: the connection is then reached by its username.
 */
export function targetFits(v: string): boolean {
  return v.length <= 255 && !v.endsWith(' ') && /^(?![- ])[A-Za-z0-9._@+:/ -]+$/.test(v);
}

/**
 * The old alias a rename can remove, or null when there is none or sf can't be
 * given it. The new name is still set then, and the old one stays in sf.
 */
export function removableAlias(o: Pick<Org, 'alias'>): string | null {
  return o.alias && targetFits(o.alias) ? o.alias : null;
}

/**
 * The name a system notification shows: the connection's name when it is a plain
 * one, otherwise the username. The core refuses anything that reads like a link.
 */
export function noticeName(name: string, username: string): string {
  return targetFits(name) && !/[:/]/.test(name) ? name : username;
}

/**
 * Splits a connection name where it can break nicely across lines: after a dash,
 * dot or underscore, before a capital that follows a small letter, and before a
 * number that follows a letter. "MountainView3" gives Mountain, View, 3.
 */
export function nameBreaks(name: string): string[] {
  return name
    .replace(/([-._])(?=.)/g, '$1\u0000')
    .replace(/([a-z])(?=[A-Z])/g, '$1\u0000')
    .replace(/([A-Za-z])(?=\d)/g, '$1\u0000')
    .split('\u0000');
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(d: Date, now: Date): string {
  const s = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? s : `${s}, ${d.getFullYear()}`;
}

/** "Just now", "5 min ago", "3 hours ago", "Yesterday", "12 days ago", "Jul 10". */
export function relTime(ms: number | null, nowMs: number): string {
  if (ms == null) return 'Never';
  const diff = Math.max(0, nowMs - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return h === 1 ? '1 hour ago' : `${h} hours ago`;
  const days = Math.floor(diff / DAY);
  if (days <= 1) return 'Yesterday';
  if (days < 30) return `${days} days ago`;
  return shortDate(new Date(ms), new Date(nowMs));
}

/** Parses "2026-12-02" as a local date (not UTC), so day maths match the person's calendar. */
export function parseDay(s: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s ?? '');
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function formatDay(s: string | null): string {
  const d = parseDay(s);
  if (!d) return '';
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

function host(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  }
}

/** The connectedStatus strings that mean the saved sign-in no longer works. */
const AUTH_HINTS = /auth|token|grant|session|login|password|expired|revoked|unauthori[sz]ed|namedorgnotfound|nouser/i;
/** And the ones that mean the org or the network can't be reached right now. */
const DOWN_HINTS = /down|maintenance|bad response|enotfound|econnrefused|etimedout|eai_again|econnreset|socket|network|503|502|unavailable/i;

/** Maps sf's connectedStatus to a status key and, where useful, a more exact label. */
export function connectionStatus(raw: string | null | undefined): { status: StatusKey; label?: string } {
  const s = (raw ?? '').trim();
  if (!s || /^unknown$/i.test(s)) return { status: 'unknown' };
  if (/^connected$/i.test(s)) return { status: 'connected' };
  if (/maintenance/i.test(s)) return { status: 'down', label: 'Down for maintenance' };
  if (DOWN_HINTS.test(s)) return { status: 'down' };
  if (AUTH_HINTS.test(s)) return { status: 'relogin' };
  return { status: 'down', label: "Can't connect" };
}

export function detectKind(r: RawOrg, isScratch: boolean, categories: Settings['categories']): { kind: Kind; detected: Kind } {
  if (isScratch || r.isScratch) return { kind: 'scratch', detected: 'scratch' };
  const h = host(String(r.instanceUrl ?? ''));
  if (r.isSandbox || h.includes('.sandbox.') || /--[a-z0-9]+\./.test(h)) return { kind: 'sandbox', detected: 'sandbox' };
  const detected: Kind = /\.(develop|trailblaze)\./.test(h) ? 'dev' : 'prod';
  const over = categories[String(r.username ?? '')];
  return { kind: over === 'dev' || over === 'prod' ? over : detected, detected };
}

/** The raw fields sfDesk reads from one org in `sf org list --json`. */
export interface RawOrg {
  username?: string;
  alias?: string | null;
  aliases?: string[] | null;
  orgId?: string;
  instanceUrl?: string;
  loginUrl?: string;
  connectedStatus?: string;
  lastUsed?: string;
  isDefaultUsername?: boolean;
  isDefaultDevHubUsername?: boolean;
  isDevHub?: boolean;
  isSandbox?: boolean;
  isScratch?: boolean;
  isExpired?: boolean;
  status?: string;
  expirationDate?: string;
  devHubUsername?: string;
  usesJwt?: boolean;
  tracksSource?: boolean;
  [key: string]: unknown;
}

export interface RawOrgList {
  nonScratchOrgs?: RawOrg[];
  scratchOrgs?: RawOrg[];
  other?: RawOrg[];
  sandboxes?: RawOrg[];
  devHubs?: RawOrg[];
}

export function normalizeOne(r: RawOrg, isScratch: boolean, settings: Pick<Settings, 'categories' | 'lastUsed'>, nowMs: number): Org | null {
  const username = String(r.username ?? '').trim();
  if (!username) return null;
  const alias = (r.alias || (Array.isArray(r.aliases) ? r.aliases[0] : null) || null) as string | null;
  const { kind, detected } = detectKind(r, isScratch, settings.categories);
  const instanceUrl = String(r.instanceUrl ?? r.loginUrl ?? '');
  const instanceHost = host(instanceUrl);

  const sfUsed = r.lastUsed ? Date.parse(r.lastUsed) : NaN;
  const ours = settings.lastUsed[username];
  const lastUsedMs = Math.max(Number.isFinite(sfUsed) ? sfUsed : 0, ours ?? 0) || null;

  let { status, label } = connectionStatus(r.connectedStatus);
  let sub = instanceHost;
  let auth = r.usesJwt ? 'JWT certificate' : 'Browser sign-in';
  const expirationDate = r.expirationDate ? String(r.expirationDate).slice(0, 10) : null;

  if (kind === 'scratch') {
    auth = r.devHubUsername ? 'Created by a Dev Hub' : auth;
    const exp = parseDay(expirationDate);
    const daysLeft = exp ? Math.round((exp.getTime() - startOfDay(nowMs)) / DAY) : null;
    const gone = r.isExpired === true || /expired|deleted/i.test(String(r.status ?? '')) || (daysLeft !== null && daysLeft < 0);
    if (gone) {
      status = 'expired';
      label = undefined;
      sub = exp ? `Expired ${MONTHS[exp.getMonth()]} ${exp.getDate()}` : 'Expired';
    } else {
      if (exp) sub = `Expires ${MONTHS[exp.getMonth()]} ${exp.getDate()}`;
      if (daysLeft !== null && daysLeft <= EXPIRING_DAYS && status !== 'relogin' && status !== 'down') {
        status = 'expiring';
        label = daysLeft === 0 ? 'Expires today' : daysLeft === 1 ? 'Expires tomorrow' : `Expires in ${daysLeft} days`;
      } else if (status === 'unknown') {
        // Scratch orgs have no separate connection check in the fast list; Active means usable.
        if (/active/i.test(String(r.status ?? ''))) status = 'connected';
      }
    }
  } else {
    const sandboxName = /^([a-z0-9-]+?)--([a-z0-9]+)\./.exec(instanceHost);
    if (kind === 'sandbox' && sandboxName) sub = `${sandboxName[1]} · ${sandboxName[2]}`;
    else if (r.isDevHub) sub = 'Dev Hub enabled';
    else if (kind === 'dev') sub = instanceHost.includes('.trailblaze.') ? 'Trailhead Playground' : 'Developer Edition';
  }

  const signedIn = status === 'connected';
  if ((status === 'connected' || status === 'unknown') && lastUsedMs !== null) {
    const idle = Math.floor((nowMs - lastUsedMs) / DAY);
    if (idle >= STALE_DAYS) {
      status = 'stale';
      label = `Unused ${idle} days`;
    }
  }

  return {
    username,
    alias,
    name: alias || username,
    target: alias && targetFits(alias) ? alias : username,
    orgId: String(r.orgId ?? ''),
    instanceUrl,
    instanceHost,
    kind,
    detectedKind: detected,
    sub,
    status,
    statusLabel: label ?? STATUS[status].label,
    signedIn,
    lastUsedMs,
    isDefault: r.isDefaultUsername === true,
    isDevHubDefault: r.isDefaultDevHubUsername === true,
    isDevHub: r.isDevHub === true,
    auth,
    expirationDate,
    devHubUsername: r.devHubUsername ? String(r.devHubUsername) : null,
    tracksSource: typeof r.tracksSource === 'boolean' ? r.tracksSource : kind === 'scratch',
  };
}

/**
 * The list sfDesk shows. Uses nonScratchOrgs + scratchOrgs only: the other
 * buckets (sandboxes, devHubs, other) repeat the same orgs.
 */
export function normalizeOrgs(result: unknown, settings: Pick<Settings, 'categories' | 'lastUsed'>, nowMs: number): Org[] {
  const r = (result ?? {}) as RawOrgList;
  const out: Org[] = [];
  const seen = new Set<string>();
  const add = (list: RawOrg[] | undefined, scratch: boolean) => {
    for (const raw of list ?? []) {
      const o = normalizeOne(raw, scratch, settings, nowMs);
      if (o && !seen.has(o.username)) {
        seen.add(o.username);
        out.push(o);
      }
    }
  };
  add(r.nonScratchOrgs, false);
  add(r.scratchOrgs, true);
  // Older CLI versions put some orgs only in "other".
  add(r.other, false);
  return out;
}

export type SortKey = 'name' | 'type' | 'status' | 'used';
export type SortDir = 'asc' | 'desc';
export interface Sort {
  key: SortKey;
  dir: SortDir;
}
export const DEFAULT_SORT: Sort = { key: 'name', dir: 'asc' };
/** The direction a column sorts in when first clicked: newest first for dates, A to Z otherwise. */
export const FIRST_DIR: Record<SortKey, SortDir> = { name: 'asc', type: 'asc', status: 'asc', used: 'desc' };

const KIND_RANK: Record<Kind, number> = { prod: 0, dev: 1, sandbox: 2, scratch: 3 };
/** Ascending status order puts the orgs that need attention first. */
const STATUS_RANK: Record<StatusKey, number> = { relogin: 0, expired: 1, down: 2, expiring: 3, stale: 4, unknown: 5, checking: 5, signing: 5, connected: 6 };
const byName = (a: Org, b: Org) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

/** A sorted copy. Ties fall back to the name, A to Z, so the order never jumps around. */
export function sortOrgs(orgs: Org[], sort: Sort): Org[] {
  const flip = sort.dir === 'asc' ? 1 : -1;
  const cmp: Record<SortKey, (a: Org, b: Org) => number> = {
    name: byName,
    type: (a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.sub.localeCompare(b.sub),
    status: (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status],
    used: (a, b) => (a.lastUsedMs ?? 0) - (b.lastUsedMs ?? 0),
  };
  return [...orgs].sort((a, b) => flip * cmp[sort.key](a, b) || byName(a, b));
}

/** "a", "a and b", "a, b and c", or "a, b, c and 2 more" for messages. */
export function nameList(names: string[], max = 3): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= max) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

/** A scratch org that is still there to delete. One that expired is gone already: only its connection is left. */
export const isLiveScratch = (o: Pick<Org, 'kind' | 'status'>): boolean => o.kind === 'scratch' && o.status !== 'expired';

/**
 * Why a scratch org can't be deleted from here now, or null when it can. Salesforce deletes
 * it through its Dev Hub, so that has to be a connection that is signed in.
 */
export function scratchDeleteBlock(o: Pick<Org, 'devHubUsername'>, orgs: readonly Pick<Org, 'username' | 'name' | 'status'>[]): string | null {
  const user = o.devHubUsername;
  if (!user) return 'sf doesn’t know which Dev Hub made it.';
  const hub = orgs.find((x) => x.username.toLowerCase() === user.toLowerCase());
  if (!hub) return `Its Dev Hub, ${user}, isn’t one of your connections. Add it first.`;
  return hub.status === 'relogin' ? `Sign in to its Dev Hub, ${hub.name}, again first.` : null;
}

/** True when signing in again could help: not for scratch orgs, and not for orgs that are signed in. */
export function canSignInAgain(o: Pick<Org, 'kind' | 'status' | 'signedIn'>): boolean {
  return o.kind !== 'scratch' && o.status !== 'expired' && !o.signedIn;
}

/** Keeps the status sfDesk already knew when a quick list (without checks) comes back. */
export function mergeKnownStatus(fresh: Org[], known: Org[]): Org[] {
  const byUser = new Map(known.map((o) => [o.username, o]));
  return fresh.map((o) => {
    const k = byUser.get(o.username);
    if (o.status === 'unknown' && k && k.status !== 'unknown' && k.status !== 'checking' && k.status !== 'signing') {
      return { ...o, status: k.status, statusLabel: k.statusLabel, signedIn: k.signedIn };
    }
    return o;
  });
}

/** Status for `sf org display` results, which name the problem in connectedStatus too. */
export function statusFromDisplay(result: unknown): { status: StatusKey; label?: string } {
  const r = (result ?? {}) as { connectedStatus?: string; status?: string };
  if (/expired|deleted/i.test(String(r.status ?? ''))) return { status: 'expired' };
  return connectionStatus(r.connectedStatus ?? (r.status && /active/i.test(r.status) ? 'Connected' : r.status));
}

/** How many recent connections the picker starts with. */
const RECENT_SHOWN = 3;
/** With fewer connections than this the whole list shows at once, so it needs no shortcut to the recent ones. */
const RECENT_FROM = 6;
/** How many are remembered: more than show, as some may be signed out or expired by then. */
const RECENT_KEPT = 12;

/** A connection in the picker, with the letters of its name that matched. */
export interface PickerRow {
  org: Org;
  hits: number[];
}

/**
 * The connections that match what was typed in the connection picker, best first,
 * with the letters of the name that matched. It matches like ⌘K: the name, or
 * its letters in order ("apt" finds "ApexphiTest"), or the username, type and
 * status as whole words. Nothing typed keeps every connection in its order, with
 * the `recent` ones (usernames, newest first) before the rest, in a group of their own.
 */
export function pickerGroups(orgs: readonly Org[], query: string, recent: readonly string[] = []): { title: string; rows: PickerRow[] }[] {
  const entries = orgs.map((org) => ({
    id: org.username,
    group: 'Other connections',
    title: org.name,
    subtitle: org.alias ? org.username : undefined,
    keywords: `${KINDS[org.kind].label} ${org.statusLabel} ${org.sub}`,
    org,
  }));
  return groupEntries(rankEntries(entries, query), [], query, recent, RECENT_SHOWN).map((g) => ({
    title: g.group,
    rows: g.items.map((r) => ({ org: r.entry.org, hits: r.hits })),
  }));
}

/**
 * The remembered recent connections after `username` becomes the active one. The one
 * it replaces comes right behind it, also the first time, when nothing is remembered.
 */
export function recentAfterSwitch(recent: readonly string[], from: string | null, username: string): string[] {
  return recentAfterUse(from ? recentAfterUse(recent, from) : recent, username);
}

/** The remembered recent connections after `username` was opened. */
export function recentAfterUse(recent: readonly string[], username: string): string[] {
  return pushRecent(recent, username, RECENT_KEPT);
}

/**
 * The connections to go back to, newest first: the last ones made active or opened in
 * the browser, then the last ones sfDesk used in any other way. The active connection
 * isn't one of them, and neither is an expired scratch org, which can't be picked.
 */
export function recentOrgs(orgs: readonly Org[], settings: Pick<Settings, 'activeUsername' | 'lastUsed' | 'recentConnections'>): string[] {
  if (orgs.length < RECENT_FROM) return [];
  const usable = new Set(orgs.filter((o) => o.status !== 'expired' && o.username !== settings.activeUsername).map((o) => o.username));
  const used = Object.keys(settings.lastUsed).sort((a, b) => settings.lastUsed[b] - settings.lastUsed[a]);
  return [...new Set([...settings.recentConnections, ...used])].filter((u) => usable.has(u)).slice(0, RECENT_SHOWN);
}

/** Pages `sf org open` goes to for a connection. */
export type OpenPage = 'landing' | 'home' | 'setup' | 'health' | 'deploys' | 'sandboxes';

/**
 * The `--path` for each page, the same as `open_path` in the Rust core. "landing"
 * sends none, so Salesforce opens the org's own landing page (the default app the
 * user picked). "home" names the Lightning home page.
 */
export const OPEN_PATH: Record<OpenPage, string | null> = {
  landing: null,
  home: 'lightning/page/home',
  setup: 'lightning/setup/SetupOneHome/home',
  health: 'lightning/setup/HealthCheck/home',
  deploys: 'lightning/setup/DeployStatus/home',
  sandboxes: 'lightning/setup/DataManagementCreateTestInstance/home',
};

/**
 * The page "Open in browser" goes to. Scratch orgs ask for the Lightning home
 * page, because left to Salesforce they usually open in Setup. Every other org
 * opens on its own landing page.
 */
export function startPage(o: Pick<Org, 'kind'>): OpenPage {
  return o.kind === 'scratch' ? 'home' : 'landing';
}

/** The `sf org open` command shown for opening a connection's page. */
export function openCommand(target: string, page: OpenPage = 'landing', priv = false): string {
  const path = OPEN_PATH[page];
  return `sf org open --target-org ${shellArg(target)}${path ? ` --path ${path}` : ''}${priv ? ' --private' : ''}`;
}

/** The command shown for copying a connection's login link: the same page, without opening it. */
export function linkCommand(target: string, page: OpenPage = 'landing'): string {
  return `${openCommand(target, page)} --url-only`;
}
