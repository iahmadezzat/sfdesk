// The Sandboxes page's logic: a production org's sandboxes (SandboxInfo) and
// the copies Salesforce made or is making of them (SandboxProcess), where each
// copy is, which connection is the sandbox, and the rules for names and
// refreshes. Pure functions only, so they are easy to test.
//
// A sandbox gets a new copy each time it's created or refreshed. While a refresh
// runs, the copy before it keeps working, so the page shows both: the new copy's
// progress and the org people use now.

import { myDomainOf, orgId15 } from './families';
import { DAY, slug } from './orgs';
import { shellArg } from './shell';
import type { Org } from './types';

export type TypeKey = 'DEVELOPER' | 'DEVELOPER_PRO' | 'PARTIAL' | 'FULL';

export interface TypeInfo {
  key: TypeKey;
  label: string;
  /** What `sf org create sandbox --license-type` takes. */
  flag: 'Developer' | 'Developer_Pro' | 'Partial' | 'Full';
  /** Days Salesforce makes you wait between refreshes. */
  refreshDays: number;
  /** What gets copied. */
  copies: string;
  /** How much it holds. */
  storage: string;
}

/** The sandbox types sfDesk can create, smallest first. */
export const TYPES: TypeInfo[] = [
  { key: 'DEVELOPER', label: 'Developer', flag: 'Developer', refreshDays: 1, copies: 'Metadata only', storage: '200 MB of data and 200 MB of files' },
  { key: 'DEVELOPER_PRO', label: 'Developer Pro', flag: 'Developer_Pro', refreshDays: 1, copies: 'Metadata only', storage: '1 GB of data and 1 GB of files' },
  { key: 'PARTIAL', label: 'Partial Copy', flag: 'Partial', refreshDays: 5, copies: 'Metadata and a sample of records', storage: '5 GB of data' },
  { key: 'FULL', label: 'Full', flag: 'Full', refreshDays: 29, copies: 'Metadata and all records', storage: 'As much as production' },
];

/** Types Salesforce sells that sf can't create, by the name Salesforce gives them. */
const OTHER_TYPES: Record<string, { label: string; refreshDays: number }> = {
  COURTESY_FULL: { label: 'Full', refreshDays: 29 },
  ADVANCED_DEV: { label: 'Lightning Developer Pro', refreshDays: 1 },
  ADVANCED_FULL: { label: 'Lightning Full', refreshDays: 29 },
  FULL_PLUS: { label: 'Scale', refreshDays: 29 },
};

/** "DEVELOPER PRO", "Developer_Pro" and "DEVELOPER_PRO" are the same type. */
export function typeKey(raw: string | null | undefined): string {
  return (raw ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');
}

export function typeInfo(raw: string | null | undefined): TypeInfo | null {
  const k = typeKey(raw);
  return TYPES.find((t) => t.key === k) ?? null;
}

export function typeLabel(raw: string | null | undefined): string {
  const k = typeKey(raw);
  return typeInfo(k)?.label ?? OTHER_TYPES[k]?.label ?? (raw ? raw.charAt(0) + raw.slice(1).toLowerCase().replace(/_/g, ' ') : 'Sandbox');
}

export function refreshDays(raw: string | null | undefined): number | null {
  const k = typeKey(raw);
  return typeInfo(k)?.refreshDays ?? OTHER_TYPES[k]?.refreshDays ?? null;
}

// ---------------------------------------------------------------------------
// Reading what the core returns
// ---------------------------------------------------------------------------

/** One copy of a sandbox (SandboxProcess): its creation or a refresh. */
export interface Copy {
  id: string;
  /** The sandbox it copies into (SandboxInfo). */
  sandboxId: string | null;
  name: string;
  type: string | null;
  status: string;
  /** 0 to 100. Salesforce gives none for sandboxes copied with a template. */
  progress: number | null;
  /** The org this copy made, once it has one. */
  orgId: string | null;
  started: string | null;
  ended: string | null;
  activated: string | null;
  created: string | null;
  sourceId: string | null;
}

/** A sandbox (SandboxInfo) and its copies. */
export interface Sandbox {
  id: string;
  name: string;
  type: string;
  description: string | null;
  autoActivate: boolean | null;
  apexClassId: string | null;
  /** The sandbox it was cloned from, by SandboxInfo id. */
  sourceId: string | null;
  sourceName: string | null;
  historyDays: number | null;
  copyChatter: boolean | null;
  created: string | null;
  /** The sandbox template it copies with (Partial Copy and Full only). */
  templateId: string | null;
  /** Newest first. */
  copies: Copy[];
  /** The newest copy: the one to show progress for. */
  latest: Copy | null;
  /** The newest finished copy: the org people use now. Null until the first copy is done. */
  current: Copy | null;
  phase: Phase;
  /** The latest copy replaces an earlier one (a refresh), rather than making the sandbox. */
  refresh: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

export function normalizeCopy(raw: unknown): Copy {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    id: str(r.id) ?? '',
    sandboxId: str(r.sandboxId),
    name: str(r.name) ?? '',
    type: str(r.type),
    status: str(r.status) ?? '',
    progress: num(r.progress),
    orgId: str(r.orgId),
    started: str(r.started),
    ended: str(r.ended),
    activated: str(r.activated),
    created: str(r.created),
    sourceId: str(r.sourceId),
  };
}

/** Where a copy is, from SandboxProcess.Status. */
export type Phase = 'ready' | 'queued' | 'copying' | 'activate' | 'activating' | 'discarding' | 'stopped' | 'deleting' | 'unknown';

export function phaseOf(status: string | null | undefined): Phase {
  const s = (status ?? '').trim().toLowerCase();
  if (s === 'completed') return 'ready';
  if (s === 'pending') return 'queued';
  if (['processing', 'sampling', 'locking', 'locked'].includes(s)) return 'copying';
  if (s === 'pending activation') return 'activate';
  if (s === 'activating' || s.startsWith('activation')) return 'activating';
  if (s === 'discarding' || s.startsWith('deactivation')) return 'discarding';
  if (s === 'stopped' || s === 'suspended') return 'stopped';
  if (s.startsWith('delet')) return 'deleting';
  return 'unknown';
}

/** Phases where Salesforce is working and the page keeps checking. */
export function working(p: Phase): boolean {
  return p === 'queued' || p === 'copying' || p === 'activating' || p === 'discarding' || p === 'deleting';
}

const time = (iso: string | null | undefined): number => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? t : 0;
};
const copyTime = (c: Copy) => time(c.created) || time(c.started) || time(c.ended);

/**
 * Reads `{sandboxes, copies}` from the core into one row per sandbox, the way
 * Setup lists them: a sandbox is there while its settings (SandboxInfo) are.
 * Copies of deleted sandboxes are left out, even ones still marked Deleting:
 * Salesforce can leave those for good.
 */
export function normalizeSandboxes(result: unknown): Sandbox[] {
  const r = (result ?? {}) as { sandboxes?: unknown; copies?: unknown };
  const copies = (Array.isArray(r.copies) ? r.copies : []).map(normalizeCopy).filter((c) => c.id);
  copies.sort((a, b) => copyTime(b) - copyTime(a));
  const bySandbox = new Map<string, Copy[]>();
  for (const c of copies) {
    const key = c.sandboxId ?? '';
    if (key) bySandbox.set(key, [...(bySandbox.get(key) ?? []), c]);
  }
  const infos = (Array.isArray(r.sandboxes) ? r.sandboxes : []) as Record<string, unknown>[];
  const nameOf = new Map(infos.map((i) => [str(i.id) ?? '', str(i.name) ?? '']));
  const rows: Sandbox[] = [];
  for (const i of infos) {
    const id = str(i.id);
    const name = str(i.name);
    if (!id || !name) continue;
    const own = bySandbox.get(id) ?? [];
    const sourceId = str(i.sourceId);
    rows.push(
      withCopies(
        {
          id,
          name,
          type: typeKey(str(i.type) ?? own[0]?.type),
          description: str(i.description),
          autoActivate: bool(i.autoActivate),
          apexClassId: str(i.apexClassId),
          sourceId,
          sourceName: sourceId ? nameOf.get(sourceId) || null : null,
          historyDays: num(i.historyDays),
          copyChatter: bool(i.copyChatter),
          created: str(i.created),
          templateId: str(i.templateId),
        },
        own,
      ),
    );
  }
  return sortSandboxes(rows);
}

function withCopies(base: Omit<Sandbox, 'copies' | 'latest' | 'current' | 'phase' | 'refresh'>, own: Copy[]): Sandbox {
  const live = own.filter((c) => !/^deleted$/i.test(c.status));
  const latest = live[0] ?? null;
  const current = live.find((c) => phaseOf(c.status) === 'ready') ?? null;
  const phase: Phase = latest ? phaseOf(latest.status) : 'unknown';
  // A refresh: the newest copy isn't the first one. Every refresh adds a copy.
  const refresh = !!latest && live.length > 1 && latest !== live[live.length - 1];
  return { ...base, copies: live, latest, current, phase, refresh };
}

/** The order the page lists sandboxes in: working ones, then ones waiting for the person, then the rest, by name. */
export function sortSandboxes(list: Sandbox[]): Sandbox[] {
  return [...list].sort((a, b) => section(a) - section(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

export type Section = 'working' | 'waiting' | 'rest';

export function sectionOf(sb: Sandbox): Section {
  if (working(sb.phase)) return 'working';
  if (sb.phase === 'activate' || sb.phase === 'stopped') return 'waiting';
  return 'rest';
}

const section = (sb: Sandbox) => ['working', 'waiting', 'rest'].indexOf(sectionOf(sb));

/** The columns people can sort the list by. */
export type SandboxSortKey = 'name' | 'type' | 'status' | 'copied' | 'connection';
export interface SandboxSort {
  key: SandboxSortKey;
  dir: 'asc' | 'desc';
}
export const SANDBOX_SORT_KEYS: SandboxSortKey[] = ['name', 'type', 'status', 'copied', 'connection'];
/** The direction a column sorts in when first clicked: newest first for the copy date, smallest or A to Z otherwise. */
export const SANDBOX_FIRST_DIR: Record<SandboxSortKey, 'asc' | 'desc'> = { name: 'asc', type: 'asc', status: 'asc', copied: 'desc', connection: 'asc' };

/** Types smallest first; the ones sf can't create sit next to their kin, and unknown ones come last. */
const TYPE_RANK: Record<string, number> = { DEVELOPER: 0, DEVELOPER_PRO: 1, ADVANCED_DEV: 2, PARTIAL: 3, FULL: 4, COURTESY_FULL: 4, ADVANCED_FULL: 5, FULL_PLUS: 6 };
/** Ascending status order puts sandboxes waiting for the person first, then copies under way, then ready ones. */
const PHASE_RANK: Record<Phase, number> = { stopped: 0, activate: 1, queued: 2, copying: 3, activating: 4, discarding: 5, deleting: 6, ready: 7, unknown: 8 };
const byName = (a: Sandbox, b: Sandbox) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

/**
 * The list sorted by a column, or as given (the page's usual order) with no sort.
 * Ties fall back to the name, A to Z. Sandboxes without a value (never copied, no
 * connection) go last whichever way the column sorts. `connection` names the
 * connection a sandbox is, for the Connection column.
 */
export function sortSandboxesBy(list: readonly Sandbox[], sort: SandboxSort | null, connection: (sb: Sandbox) => string | null = () => null): readonly Sandbox[] {
  if (!sort) return list;
  const flip = sort.dir === 'asc' ? 1 : -1;
  const value = (sb: Sandbox): string | number | null => {
    switch (sort.key) {
      case 'name':
        return sb.name;
      case 'type':
        return TYPE_RANK[typeKey(sb.type)] ?? 99;
      case 'status':
        // "Queued" and "Creating" before "Refresh queued" and "Refreshing", so each label stays together.
        return PHASE_RANK[sb.phase] * 2 + (sb.refresh && (sb.phase === 'queued' || sb.phase === 'copying') ? 1 : 0);
      case 'copied':
        return copiedAt(sb);
      case 'connection':
        return connection(sb);
    }
  };
  const keyed = list.map((sb) => ({ sb, v: value(sb) }));
  keyed.sort((a, b) => {
    if (a.v === null || b.v === null) return a.v === b.v ? byName(a.sb, b.sb) : a.v === null ? 1 : -1;
    const d = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v), undefined, { sensitivity: 'base', numeric: true });
    return flip * d || byName(a.sb, b.sb);
  });
  return keyed.map((k) => k.sb);
}

// ---------------------------------------------------------------------------
// What to show
// ---------------------------------------------------------------------------

export type Tone = 'green' | 'amber' | 'orange' | 'red' | 'slate' | 'gray';

/** The status a sandbox shows: a short label and its color. */
export function statusLabel(sb: Sandbox): { label: string; tone: Tone } {
  switch (sb.phase) {
    case 'ready':
      return { label: 'Ready', tone: 'green' };
    case 'queued':
      return { label: sb.refresh ? 'Refresh queued' : 'Queued', tone: 'slate' };
    case 'copying':
      return { label: sb.refresh ? 'Refreshing' : 'Creating', tone: 'amber' };
    case 'activate':
      return { label: 'Ready to activate', tone: 'orange' };
    case 'activating':
      return { label: 'Activating', tone: 'amber' };
    case 'discarding':
      return { label: 'Discarding copy', tone: 'slate' };
    case 'stopped':
      return { label: 'Stopped', tone: 'red' };
    case 'deleting':
      return { label: 'Deleting', tone: 'slate' };
    default:
      return { label: sb.latest?.status || 'Unknown', tone: 'gray' };
  }
}

/** The copy's progress as 0 to 1, or null when Salesforce gives none. */
export function progressOf(sb: Sandbox): number | null {
  if (!sb.latest) return null;
  if (sb.phase === 'queued') return 0;
  if (sb.phase !== 'copying') return null;
  const p = sb.latest.progress;
  return p === null ? null : Math.max(0, Math.min(100, p)) / 100;
}

/** "1 h 25 min", "3 days 4 h", "12 min". */
export function duration(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} ${d === 1 ? 'day' : 'days'} ${h % 24} h` : `${d} ${d === 1 ? 'day' : 'days'}`;
}

/** How long a copy has run, or took. */
export function copyLength(c: Copy, now: number): number | null {
  const from = time(c.started) || time(c.created);
  if (!from) return null;
  const to = time(c.ended) || now;
  return Math.max(0, to - from);
}

/** When the sandbox's current org was copied: the end of its newest finished copy. */
export function copiedAt(sb: Sandbox): number | null {
  const c = sb.current ?? (sb.phase === 'ready' ? sb.latest : null);
  if (!c) return null;
  return time(c.activated) || time(c.ended) || time(c.started) || time(c.created) || null;
}

/**
 * When Salesforce lets the sandbox be refreshed again: its type's interval after
 * the current copy. Null when it can be now, or when sfDesk can't tell. Salesforce
 * decides; the page only warns.
 */
export function refreshWait(sb: Sandbox, now: number): number | null {
  const days = refreshDays(sb.type);
  const at = copiedAt(sb);
  if (days === null || at === null) return null;
  const next = at + days * DAY;
  return next > now ? next : null;
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

/** The username sf gives the production user's copy in a sandbox. */
export function sandboxUsername(prod: Pick<Org, 'username'>, name: string): string {
  return `${prod.username}.${name.toLowerCase()}`;
}

export interface Linked {
  org: Org;
  /** The connection is to a copy from before the latest refresh, so it signs in to nothing now. */
  outdated: boolean;
}

/**
 * The connection that is this sandbox, if any: by the org ID of its current copy,
 * then by the production user's sandbox username, then by an earlier copy's org
 * ID (it was refreshed since), then by its My Domain.
 */
export function connectionOf(sb: Sandbox, prod: Org, orgs: readonly Org[]): Linked | null {
  const sandboxes = orgs.filter((o) => o.kind === 'sandbox' || o.detectedKind === 'sandbox');
  const idOf = (o: Org) => (o.orgId ? orgId15(o.orgId) : '');
  const currentId = sb.current?.orgId ? orgId15(sb.current.orgId) : sb.phase === 'ready' && sb.latest?.orgId ? orgId15(sb.latest.orgId) : null;
  const olderIds = new Set(sb.copies.map((c) => (c.orgId ? orgId15(c.orgId) : '')).filter((id) => id && id !== currentId));
  if (currentId) {
    const o = sandboxes.find((x) => idOf(x) === currentId);
    if (o) return { org: o, outdated: false };
  }
  const user = sandboxUsername(prod, sb.name).toLowerCase();
  const byUser = sandboxes.find((x) => x.username.toLowerCase() === user);
  if (byUser) return { org: byUser, outdated: !!currentId && olderIds.has(idOf(byUser)) };
  const older = sandboxes.find((x) => olderIds.has(idOf(x)));
  if (older) return { org: older, outdated: !!currentId };
  const pd = myDomainOf(prod.instanceHost);
  if (pd && !pd.sandbox) {
    const byDomain = sandboxes.find((x) => {
      const d = myDomainOf(x.instanceHost);
      return d?.name === pd.name && d.sandbox === sb.name.toLowerCase();
    });
    if (byDomain) return { org: byDomain, outdated: false };
  }
  return null;
}

/** Orgs that can have sandboxes: production orgs (and ones the person filed as developer orgs). */
export function productionOrgs(orgs: readonly Org[]): Org[] {
  return orgs.filter((o) => o.kind === 'prod' || (o.detectedKind === 'prod' && o.kind !== 'sandbox' && o.kind !== 'scratch'));
}

/** The production org a sandbox connection belongs to, by its sandbox username or My Domain. */
export function productionOf(o: Org, prods: readonly Org[]): Org | null {
  if (o.kind !== 'sandbox') return null;
  const dot = o.username.lastIndexOf('.');
  if (dot > o.username.indexOf('@')) {
    const base = o.username.slice(0, dot).toLowerCase();
    const p = prods.find((x) => x.username.toLowerCase() === base);
    if (p) return p;
  }
  const d = myDomainOf(o.instanceHost);
  if (d?.sandbox) return prods.find((x) => myDomainOf(x.instanceHost)?.name === d.name && !myDomainOf(x.instanceHost)?.sandbox) ?? null;
  return null;
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

/** Why a new sandbox can't have this name, or null when it can. */
export function nameProblem(name: string, taken: readonly Pick<Sandbox, 'name'>[]): string | null {
  const n = name.trim();
  if (!n) return 'Give the sandbox a name.';
  if (!/^[A-Za-z]/.test(n)) return 'Start the name with a letter.';
  if (!/^[A-Za-z0-9]+$/.test(n)) return 'Use only letters and numbers, with no spaces.';
  if (n.length > 10) return 'Use 10 characters or fewer.';
  if (taken.some((s) => s.name.toLowerCase() === n.toLowerCase())) return `There’s already a sandbox called ${taken.find((s) => s.name.toLowerCase() === n.toLowerCase())?.name}.`;
  return null;
}

/** Why an Apex class name won't do, or null. Empty is fine: the class is optional. */
export function classProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return null;
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(n) || n.includes('__') || n.endsWith('_') || n.length > 40) return 'Use the class name, like PrepareSandbox.';
  return null;
}

/** A connection name for a new sandbox: the production org's name and the sandbox's, not taken yet. */
export function suggestAlias(prod: Pick<Org, 'alias' | 'username'>, name: string, orgs: readonly Pick<Org, 'alias'>[]): string {
  const n = name.trim().toLowerCase();
  if (!n) return '';
  const base = prod.alias ? prod.alias.replace(/-(prod|production)$/i, '') : prod.username.split('@')[1]?.split('.')[0] || 'sandbox';
  const want = slug(`${base}-${n}`);
  const taken = new Set(orgs.map((o) => (o.alias ?? '').toLowerCase()).filter(Boolean));
  if (!taken.has(want.toLowerCase())) return want;
  for (let i = 2; i < 100; i++) if (!taken.has(`${want}-${i}`.toLowerCase())) return `${want}-${i}`;
  return want;
}

/** Why a connection name won't do, or null. Empty is fine: sf names it by its username. */
export function aliasProblem(alias: string, orgs: readonly Pick<Org, 'alias'>[]): string | null {
  const a = alias.trim();
  if (!a) return null;
  if (a.startsWith('-') || !/^[A-Za-z0-9._-]{1,80}$/.test(a)) return 'Use only letters, numbers, dots, dashes and underscores.';
  if (orgs.some((o) => (o.alias ?? '').toLowerCase() === a.toLowerCase())) return 'Another connection already has this name.';
  return null;
}

/** "Refresh once a day", "Refresh every 5 days". */
export function refreshEvery(days: number): string {
  return days === 1 ? 'Refresh once a day' : `Refresh every ${days} days`;
}

/** Field history choices for a Full sandbox. */
export const HISTORY: { days: number; label: string }[] = [
  { days: 0, label: 'None' },
  { days: 10, label: '10 days' },
  { days: 20, label: '20 days' },
  { days: 30, label: '30 days' },
  { days: 60, label: '60 days' },
  { days: 90, label: '90 days' },
  { days: 120, label: '120 days' },
  { days: 150, label: '150 days' },
  { days: 180, label: '180 days' },
  { days: -1, label: 'All of it' },
];

/** What the Sandboxes page can't do with an org, from Salesforce's error, or null for any other error. */
export function cantHaveSandboxes(message: string): boolean {
  return /(sandboxinfo|sandboxprocess)/i.test(message) && /not supported/i.test(message);
}

// ---------------------------------------------------------------------------
// Sandbox templates
// ---------------------------------------------------------------------------

/** A sandbox template: it picks which objects' records a Partial Copy or Full sandbox gets. */
export interface Template {
  id: string;
  /** Null when Salesforce didn't list templates and this one is known only from a sandbox that uses it. */
  name: string | null;
  description: string | null;
  /** The sandboxes made with it. */
  usedBy: string[];
}

// An 18-character ID starts with its case-sensitive 15-character one.
const id15 = (id: string) => id.slice(0, 15);

/**
 * The templates to offer from the core's `{listed, templates}`. When Salesforce
 * won't list them, the ones the org's sandboxes were made with are still known by ID.
 */
export function templateChoices(result: unknown, sandboxes: readonly Sandbox[]): { listed: boolean; templates: Template[] } {
  const r = (result ?? {}) as { listed?: unknown; templates?: unknown };
  const out = new Map<string, Template>();
  for (const raw of Array.isArray(r.templates) ? r.templates : []) {
    const x = (raw ?? {}) as Record<string, unknown>;
    const id = str(x.id);
    if (id) out.set(id15(id), { id, name: str(x.name), description: str(x.description), usedBy: [] });
  }
  for (const sb of sandboxes) {
    if (!sb.templateId) continue;
    const known = out.get(id15(sb.templateId));
    if (known) known.usedBy.push(sb.name);
    else out.set(id15(sb.templateId), { id: sb.templateId, name: null, description: null, usedBy: [sb.name] });
  }
  const unnamed = (x: Template) => (x.name === null ? 1 : 0);
  const templates = [...out.values()].sort((a, b) => unnamed(a) - unnamed(b) || templateLabel(a).localeCompare(templateLabel(b), undefined, { sensitivity: 'base', numeric: true }));
  return { listed: r.listed === true, templates };
}

/** How a template shows in the list. */
export function templateLabel(x: Template): string {
  if (x.name) return x.name;
  const by = x.usedBy.length > 2 ? `${x.usedBy.slice(0, 2).join(', ')} and others use` : `${x.usedBy.join(' and ')} ${x.usedBy.length === 1 ? 'uses' : 'use'}`;
  return `The template ${by}`;
}

/** Why a pasted template ID won't do, or null. */
export function templateIdProblem(id: string): string | null {
  const v = id.trim();
  if (!v) return null;
  return /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(v) ? null : 'A template ID is 15 or 18 letters and numbers, like 1ps5j000000AbCd.';
}

// ---------------------------------------------------------------------------
// Following copies
// ---------------------------------------------------------------------------

export type Outcome = 'ready' | 'activate' | 'stopped' | 'deleted';

/**
 * The copies that ended between two reads of the same production org: what was
 * working before and isn't now. A sandbox that's gone was deleted.
 */
export function endedCopies(before: readonly Sandbox[], after: readonly Sandbox[]): { sandbox: Sandbox; outcome: Outcome }[] {
  const out: { sandbox: Sandbox; outcome: Outcome }[] = [];
  for (const b of before) {
    if (!working(b.phase)) continue;
    const a = after.find((x) => x.id === b.id) ?? after.find((x) => x.name.toLowerCase() === b.name.toLowerCase());
    if (!a) {
      if (b.phase === 'deleting') out.push({ sandbox: b, outcome: 'deleted' });
      continue;
    }
    if (working(a.phase)) continue;
    if (a.phase === 'ready') out.push({ sandbox: a, outcome: 'ready' });
    else if (a.phase === 'activate') out.push({ sandbox: a, outcome: 'activate' });
    else if (a.phase === 'stopped') out.push({ sandbox: a, outcome: 'stopped' });
  }
  return out;
}

/** The copy sfDesk just started, merged into the list until the next read shows it. */
export function withStarted(list: readonly Sandbox[], started: Copy, info: Partial<Sandbox> & { name: string; type: string }): Sandbox[] {
  const at = list.findIndex((x) => x.name.toLowerCase() === info.name.toLowerCase());
  if (at >= 0) {
    const old = list[at];
    const copies = [started, ...old.copies.filter((c) => c.id !== started.id)];
    const next = withCopies(old, copies);
    return sortSandboxes(list.map((x, i) => (i === at ? next : x)));
  }
  const row = withCopies(
    {
      id: started.sandboxId ?? `new:${info.name}`,
      name: info.name,
      type: typeKey(info.type),
      description: info.description ?? null,
      autoActivate: null,
      apexClassId: null,
      sourceId: info.sourceId ?? null,
      sourceName: info.sourceName ?? null,
      historyDays: null,
      copyChatter: null,
      created: started.created,
      templateId: info.templateId ?? null,
    },
    [started],
  );
  return sortSandboxes([...list, row]);
}

// ---------------------------------------------------------------------------
// The commands, as people would type them (for "Show sf commands")
// ---------------------------------------------------------------------------

export const sandboxCmd = {
  list: (prod: string) => `sf data query --query "SELECT Id, SandboxName, LicenseType, Description, … FROM SandboxInfo" --target-org ${shellArg(prod)} --use-tooling-api --json`,
  create: (prod: string, o: { name: string; type: string | null; source: string | null; alias: string | null; definition: boolean }) =>
    `sf org create sandbox --name ${o.name || '<name>'}${o.source ? ` --source-sandbox-name ${o.source}` : ` --license-type ${typeInfo(o.type)?.flag ?? 'Developer'}`}${o.definition ? ' --definition-file sandbox-def.json' : ''}${o.alias ? ` --alias ${o.alias}` : ''} --target-org ${shellArg(prod)} --async --no-prompt --json`,
  refresh: (prod: string, name: string, source: string | null, autoActivate: boolean) =>
    `sf org refresh sandbox --name ${name}${source ? ` --source-sandbox-name ${source}` : ''}${autoActivate ? '' : ' --no-auto-activate'} --target-org ${shellArg(prod)} --async --no-prompt --json`,
  signIn: (prod: string, name: string) => `sf org resume sandbox --name ${name} --target-org ${shellArg(prod)} --json`,
  activate: (prod: string, copyId: string, activate: boolean) =>
    `sf data update record --sobject SandboxProcess --record-id ${copyId} --values RefreshAction=${activate ? 'ACTIVATE' : 'DISCARD'} --use-tooling-api --target-org ${shellArg(prod)} --json`,
  templates: (prod: string) => `sf data query --query "SELECT Id, Name, Description FROM PartitionLevelScheme ORDER BY Name" --target-org ${shellArg(prod)} --use-tooling-api --json`,
  remove: (prod: string, id: string) => `sf data delete record --sobject SandboxInfo --record-id ${id} --use-tooling-api --target-org ${shellArg(prod)} --json`,
};
