// The Backup page's logic: the org's objects and their record counts, which ones
// a backup takes, the connection's plan (folder, files, metadata, changes only,
// schedule, how many backups to keep), how a running backup is going, and the
// backups already in the folder. The core does the work (src-tauri/src/backup.rs,
// backup_plan.rs and backup_meta.rs).

import { formatBytes } from './logs';

/** An object a backup can copy. */
export interface BackupObject {
  name: string;
  label: string;
  custom: boolean;
}

/** An object on the page, with its records once counted: undefined while counting, null when it couldn't be. */
export interface BackupRow extends BackupObject {
  count: number | null | undefined;
  problem: string | null;
}

export type RowGroup = 'records' | 'empty' | 'problem';

export type ObjectState = 'waiting' | 'exporting' | 'done' | 'empty' | 'unchanged' | 'failed' | 'skipped';

export interface ObjectStatus {
  name: string;
  expected: number | null;
  state: ObjectState;
  records: number;
  bytes: number;
  message: string | null;
  /** Read with a plain query, because the Bulk API doesn't take the object. */
  rest: boolean;
  ms: number;
  /** Only records changed since then, in a backup of changes. */
  since: string | null;
}

export interface FileFailure {
  object: string;
  id: string;
  name: string;
  message: string;
}

export interface FilesStatus {
  total: number;
  done: number;
  failed: number;
  bytes: number;
  totalBytes: number;
  failures: FileFailure[];
}

export interface MetaStatus {
  state: 'waiting' | 'listing' | 'retrieving' | 'done' | 'failed';
  components: number;
  parts: number;
  partsDone: number;
  problems: string[];
  problemCount: number;
  message: string | null;
}

/** Packing the finished backup into one zip. */
export interface ZipStatus {
  /** skipped: the backup was stopped first; it stays a folder. */
  state: 'waiting' | 'zipping' | 'done' | 'failed' | 'skipped';
  /** Bytes packed so far, and in all. */
  done: number;
  total: number;
  /** The zip's size once made. */
  size: number;
  message: string | null;
}

export type BackupState = 'running' | 'stopping' | 'done' | 'stopped' | 'failed';
export type BackupPhase = 'objects' | 'fields' | 'records' | 'files' | 'metadata' | 'summary' | 'zip';

/** A backup that is running, or the last one (backup_status). */
export interface BackupStatus {
  id: number;
  username: string;
  orgName: string;
  /** The plan's folder, and the backup's own folder inside it (its zip, once zipped). */
  parent: string;
  folder: string;
  folderName: string;
  started: string;
  finished: string | null;
  state: BackupState;
  /** changes: some objects copied only what changed since the last backup. */
  kind: 'full' | 'changes';
  trigger: 'manual' | 'schedule';
  phase: BackupPhase;
  listed: number;
  counted: number;
  described: number;
  error: string | null;
  signIn: boolean;
  filesWanted: boolean;
  metadataWanted: boolean;
  zipWanted: boolean;
  objects: ObjectStatus[];
  uncounted: { name: string; message: string }[];
  files: FilesStatus;
  metadata: MetaStatus;
  zip: ZipStatus;
  /** Older backups deleted to keep only the newest ones. */
  removed: number;
}

export interface Schedule {
  every: 'off' | 'day' | 'week';
  /** "HH:MM" on this computer's clock. */
  at: string;
  /** 0 Sunday to 6 Saturday, for a weekly backup. */
  day: number;
}

/** What a connection's backups do (backup_plan_get / backup_plan_set). */
export interface BackupPlan {
  folder: string | null;
  /** Objects with records that backups skip. */
  leaveOut: string[];
  /** Objects Salesforce wouldn't count that backups try anyway. */
  alsoTry: string[];
  files: boolean;
  metadata: boolean;
  changes: boolean;
  /** Pack each finished backup into one .zip instead of a folder. */
  zip: boolean;
  schedule: Schedule;
  /** Backups of the connection to keep in the folder; 0 keeps all. */
  keep: number;
  name: string;
  orgId: string | null;
  lastAuto: string | null;
}

/** A backup found in the folder (backup_history). */
export interface PastBackup {
  path: string;
  folderName: string;
  username: string;
  orgName: string;
  started: string;
  finished: string | null;
  state: string;
  kind: string;
  trigger: string;
  records: number;
  bytes: number;
  objects: number;
  failed: number;
  files: { total?: number; saved?: number; failed?: number; bytes?: number } | null;
  metadata: { state?: string; components?: number; problems?: number; problem?: string | null } | null;
  /** The zip's size, when the backup is one. */
  zipBytes: number | null;
}

/** An object to back up, with the count the page has. */
export interface BackupPick {
  name: string;
  count: number | null;
}

/** Objects counted in one request, and requests at a time. */
export const COUNT_BATCH = 25;
export const COUNTING_AT_ONCE = 3;

/** Objects whose records list the files a backup downloads. */
export const FILE_OBJECTS = ['Attachment', 'ContentVersion', 'Document'] as const;
export const isFileObject = (name: string) => (FILE_OBJECTS as readonly string[]).includes(name);

/** How many backups to keep, as the page offers it. */
export const KEEP_CHOICES = [0, 3, 7, 14, 30, 90] as const;

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(n)) : []);

export const DEFAULT_PLAN: BackupPlan = {
  folder: null,
  leaveOut: [],
  alsoTry: [],
  files: false,
  metadata: false,
  changes: false,
  zip: false,
  schedule: { every: 'off', at: '02:00', day: 0 },
  keep: 0,
  name: '',
  orgId: null,
  lastAuto: null,
};

/** "HH:MM", or null. */
export function parseAt(at: string): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(at.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? { h, m: mi } : null;
}

/** A plan from the core, or a damaged one, with every field usable. Files stay off unless turned on. */
export function normalizePlan(raw: unknown): BackupPlan {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const s = (r.schedule && typeof r.schedule === 'object' ? r.schedule : {}) as Record<string, unknown>;
  const every = s.every === 'day' || s.every === 'week' ? s.every : 'off';
  const at = typeof s.at === 'string' && parseAt(s.at) ? s.at : '02:00';
  const day = typeof s.day === 'number' && s.day >= 0 && s.day <= 6 ? Math.floor(s.day) : 0;
  return {
    folder: str(r.folder),
    leaveOut: names(r.leaveOut),
    alsoTry: names(r.alsoTry),
    files: r.files === true,
    metadata: r.metadata === true,
    changes: r.changes === true,
    zip: r.zip === true,
    schedule: { every, at, day },
    keep: typeof r.keep === 'number' && r.keep >= 0 ? Math.min(999, Math.floor(r.keep)) : 0,
    name: typeof r.name === 'string' ? r.name : '',
    orgId: str(r.orgId),
    lastAuto: str(r.lastAuto),
  };
}

/** backup_objects' result. */
export function normalizeObjects(result: unknown): BackupObject[] {
  const list = (result as { objects?: unknown } | null)?.objects;
  if (!Array.isArray(list)) return [];
  return list
    .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object' && typeof (o as { name?: unknown }).name === 'string')
    .map((o) => ({ name: o.name as string, label: str(o.label) ?? (o.name as string), custom: o.custom === true }));
}

/** backup_count's result: each object's count, or why it couldn't be counted. */
export function normalizeCounts(result: unknown): { name: string; count: number | null; problem: string | null }[] {
  const list = (result as { counts?: unknown } | null)?.counts;
  if (!Array.isArray(list)) return [];
  return list
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && typeof (c as { name?: unknown }).name === 'string')
    .map((c) => ({ name: c.name as string, count: typeof c.count === 'number' ? c.count : null, problem: str(c.problem) }));
}

/** `list` in groups of `size`. */
export function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Where a counted object goes on the page. Null while it's being counted. */
export function rowGroup(r: Pick<BackupRow, 'count' | 'problem'>): RowGroup | null {
  if (r.count === undefined) return null;
  if (r.count === null) return 'problem';
  return r.count > 0 ? 'records' : 'empty';
}

const has = (list: readonly string[], name: string) => list.some((n) => n.toLowerCase() === name.toLowerCase());

/** File objects are backed up whenever files are, since their records list the files. */
export const lockedByFiles = (r: Pick<BackupRow, 'name'>, plan: Pick<BackupPlan, 'files'>) => plan.files && isFileObject(r.name);

/**
 * Whether a backup takes the object: every object with records unless the plan
 * leaves it out, objects that couldn't be counted only when the plan tries them.
 */
export function isPicked(r: BackupRow, plan: Pick<BackupPlan, 'leaveOut' | 'alsoTry' | 'files'>): boolean {
  if (lockedByFiles(r, plan) && rowGroup(r) !== 'empty') return true;
  const g = rowGroup(r);
  if (g === 'records') return !has(plan.leaveOut, r.name);
  if (g === 'problem') return has(plan.alsoTry, r.name);
  return false;
}

/** The plan change that picks or leaves out `rows`. */
export function setPicked(plan: BackupPlan, rows: readonly BackupRow[], on: boolean): Pick<BackupPlan, 'leaveOut' | 'alsoTry'> {
  let leaveOut = [...plan.leaveOut];
  let alsoTry = [...plan.alsoTry];
  for (const r of rows) {
    if (lockedByFiles(r, plan)) continue;
    const g = rowGroup(r);
    const lower = r.name.toLowerCase();
    if (g === 'records') {
      leaveOut = leaveOut.filter((n) => n.toLowerCase() !== lower);
      if (!on) leaveOut.push(r.name);
    } else if (g === 'problem') {
      alsoTry = alsoTry.filter((n) => n.toLowerCase() !== lower);
      if (on) alsoTry.push(r.name);
    }
  }
  return { leaveOut, alsoTry };
}

/** The objects to send with "Back up now", with their counts. The core adds the file objects. */
export function startPicks(rows: readonly BackupRow[], plan: BackupPlan): BackupPick[] {
  return rows.filter((r) => isPicked(r, plan)).map((r) => ({ name: r.name, count: r.count ?? null }));
}

/** The rows of one group that match a search over labels and API names. */
export function filterRows(rows: readonly BackupRow[], group: RowGroup, search: string): BackupRow[] {
  const q = search.trim().toLowerCase().replace(/[\s_]+/g, '');
  return rows.filter((r) => rowGroup(r) === group && (!q || r.name.toLowerCase().replace(/_/g, '').includes(q) || r.label.toLowerCase().replace(/\s+/g, '').includes(q)));
}

/** How many objects of each group there are. */
export function groupCounts(rows: readonly BackupRow[]): Record<RowGroup, number> {
  const out: Record<RowGroup, number> = { records: 0, empty: 0, problem: 0 };
  for (const r of rows) {
    const g = rowGroup(r);
    if (g) out[g]++;
  }
  return out;
}

/** The picked objects, and their records. */
export function pickedTotals(rows: readonly BackupRow[], plan: BackupPlan): { objects: number; records: number } {
  let objects = 0;
  let records = 0;
  for (const r of rows) {
    if (!isPicked(r, plan)) continue;
    objects++;
    records += r.count ?? 0;
  }
  return { objects, records };
}

/** The most files a backup with files would download: attachments, documents and file versions (only the latest of each is kept). */
export function filesAtMost(rows: readonly BackupRow[]): number {
  return rows.filter((r) => isFileObject(r.name)).reduce((n, r) => n + (r.count ?? 0), 0);
}

/** "1 record", "1,234 records". */
export const recordsText = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'record' : 'records'}`;
export const objectsText = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'object' : 'objects'}`;
export const filesText = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`;
export const componentsText = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'component' : 'components'}`;
export const backupsText = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'backup' : 'backups'}`;

export const running = (s: BackupStatus | null): boolean => !!s && (s.state === 'running' || s.state === 'stopping');

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

/** The next time the schedule starts a backup, after `now`. */
export function nextRun(s: Schedule, now: Date): Date | null {
  const at = parseAt(s.at);
  if (s.every === 'off' || !at) return null;
  for (let i = 0; i <= 7; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, at.h, at.m, 0, 0);
    if (d <= now) continue;
    if (s.every === 'week' && d.getDay() !== s.day) continue;
    return d;
  }
  return null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "Every day at 02:00", "Every Sunday at 02:00", or "Off". */
export function scheduleText(s: Schedule): string {
  if (s.every === 'off') return 'Off';
  return s.every === 'day' ? `Every day at ${s.at}` : `Every ${DAYS[s.day] ?? 'Sunday'} at ${s.at}`;
}

/** "today at 02:00", "tomorrow at 02:00", "on Sunday at 02:00". */
export function whenText(d: Date, now: Date): string {
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  if (days === 0) return `today at ${clock(d)}`;
  if (days === 1) return `tomorrow at ${clock(d)}`;
  return `on ${DAYS[d.getDay()]} at ${clock(d)}`;
}

/** The hours of the day as "00:00" to "23:30", every half hour, with `at` among them. */
export function timeChoices(at: string): string[] {
  const out: string[] = [];
  for (let h = 0; h < 24; h++) for (const m of [0, 30]) out.push(`${pad(h)}:${pad(m)}`);
  if (parseAt(at) && !out.includes(at)) out.push(at);
  return out.sort();
}

// ---------------------------------------------------------------------------
// A running backup
// ---------------------------------------------------------------------------

/** How far the objects have got. */
export function objectProgress(s: BackupStatus): { done: number; unchanged: number; failed: number; total: number; records: number; bytes: number; exporting: ObjectStatus[] } {
  let done = 0;
  let unchanged = 0;
  let failed = 0;
  let records = 0;
  let bytes = 0;
  const exporting: ObjectStatus[] = [];
  for (const o of s.objects) {
    if (o.state === 'done' || o.state === 'empty') done++;
    if (o.state === 'unchanged') unchanged++;
    if (o.state === 'failed') failed++;
    if (o.state === 'exporting') exporting.push(o);
    records += o.records;
    bytes += o.bytes;
  }
  return { done, unchanged, failed, total: s.objects.length, records, bytes, exporting };
}

/** How much of the whole backup is done, 0 to 1. Listing and fields are small first steps, then records, files and metadata, then zipping. */
export function overallProgress(s: BackupStatus): number {
  const zipping = s.zipWanted && s.zip.state !== 'skipped';
  if (s.phase === 'summary' && !zipping) return 1;
  const total = s.objects.length || 1;
  const p = objectProgress(s);
  const parts: [BackupPhase, number][] = [
    ['objects', s.listed || s.counted ? 0.05 : 0],
    ['fields', 0.05],
    ['records', 0.6],
    ['files', s.filesWanted ? 0.3 : 0],
    ['metadata', s.metadataWanted ? 0.2 : 0],
    ['summary', 0],
    ['zip', zipping ? 0.1 : 0],
  ];
  const sum = parts.reduce((n, [, w]) => n + w, 0);
  const within: Record<BackupPhase, number> = {
    objects: s.listed ? Math.min(1, s.counted / s.listed) : 0,
    fields: Math.min(1, s.described / total),
    records: (p.done + p.unchanged + p.failed) / total,
    files: s.files.totalBytes > 0 ? s.files.bytes / s.files.totalBytes : s.files.total > 0 ? (s.files.done + s.files.failed) / s.files.total : 0,
    metadata: s.metadata.parts ? s.metadata.partsDone / s.metadata.parts : 0,
    summary: 1,
    zip: s.zip.total ? Math.min(1, s.zip.done / s.zip.total) : 0,
  };
  let out = 0;
  for (const [phase, w] of parts) {
    if (phase === s.phase) return (out + w * within[phase]) / sum;
    out += w;
  }
  return out / sum;
}

/** The line under the title while a backup runs. */
export function phaseText(s: BackupStatus): string {
  if (s.state === 'stopping') return 'Stopping…';
  const p = objectProgress(s);
  if (s.phase === 'objects') return s.listed ? `Counting records: ${s.counted.toLocaleString()} of ${objectsText(s.listed)}` : 'Listing the org’s objects…';
  if (s.phase === 'fields') return `Reading each object’s fields… ${Math.min(s.described, p.total).toLocaleString()} of ${objectsText(p.total)}`;
  if (s.phase === 'records') {
    const unchanged = p.unchanged ? `, ${p.unchanged.toLocaleString()} unchanged` : '';
    return `Exporting records: ${(p.done + p.failed + p.unchanged).toLocaleString()} of ${objectsText(p.total)} done${unchanged}, ${recordsText(p.records)} so far`;
  }
  if (s.phase === 'files') {
    if (!s.files.total) return 'Finding the files…';
    const bytes = s.files.totalBytes ? ` (${formatBytes(s.files.bytes)} of ${formatBytes(s.files.totalBytes)})` : '';
    return `Downloading files: ${(s.files.done + s.files.failed).toLocaleString()} of ${filesText(s.files.total)}${bytes}`;
  }
  if (s.phase === 'metadata') {
    if (s.metadata.state === 'listing' || !s.metadata.parts) return 'Listing the org’s metadata… this can take a few minutes';
    return `Retrieving metadata: part ${Math.min(s.metadata.partsDone + 1, s.metadata.parts)} of ${s.metadata.parts} (${componentsText(s.metadata.components)})`;
  }
  if (s.phase === 'zip') return s.zip.total ? `Zipping the backup: ${formatBytes(s.zip.done)} of ${formatBytes(s.zip.total)}` : 'Zipping the backup…';
  return 'Writing the summary…';
}

/** Objects the backup didn't copy, with why: failed first, then the ones it didn't reach. */
export function notBackedUp(s: BackupStatus): ObjectStatus[] {
  const rank = (o: ObjectStatus) => (o.state === 'failed' ? 0 : 1);
  return s.objects.filter((o) => o.state === 'failed' || o.state === 'skipped').sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** "4 s", "12 min", "1 h 5 min": how long a backup ran. */
export function tookText(startIso: string, endIso: string | null, now = Date.now()): string {
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  const secs = Math.max(0, Math.round((end - start) / 1000));
  if (secs < 60) return `${secs} s`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** The finished backup in one sentence. */
export function summaryText(s: BackupStatus): string {
  const p = objectProgress(s);
  const copied = s.objects.filter((o) => o.state === 'done').length;
  const size = p.bytes ? ` (${formatBytes(p.bytes)})` : '';
  const changed = s.kind === 'changes' ? ' changed' : '';
  const lead = s.state === 'done' ? 'Backed up' : s.state === 'stopped' ? 'Stopped after backing up' : 'Backed up only';
  const extras: string[] = [];
  if (s.filesWanted) extras.push(s.files.total ? `${s.files.done.toLocaleString()} of ${filesText(s.files.total)}${s.files.bytes ? ` (${formatBytes(s.files.bytes)})` : ''}` : 'no files (none were found)');
  if (s.metadataWanted && s.metadata.state === 'done') extras.push(`${componentsText(s.metadata.components)} of metadata`);
  const tail = extras.length ? `, and ${extras.join(' and ')}` : '';
  return `${lead} ${recordsText(p.records).replace(/ records?$/, (w) => `${changed}${w}`)} from ${objectsText(copied)}${size}${tail}.`;
}

/** The tone of the finished backup's note. */
export function summaryTone(s: BackupStatus): 'green' | 'amber' | 'red' {
  if (s.state === 'failed') return 'red';
  if (s.state === 'stopped' || notBackedUp(s).length || s.files.failed || (s.metadataWanted && (s.metadata.state === 'failed' || s.metadata.problemCount > 0)) || (s.zipWanted && s.zip.state === 'failed')) return 'amber';
  return 'green';
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/** backup_history's result for one connection, newest first. */
export function normalizeHistory(list: unknown, username: string): PastBackup[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && typeof (p as { path?: unknown }).path === 'string')
    .map((p) => ({
      path: p.path as string,
      folderName: str(p.folderName) ?? '',
      username: str(p.username) ?? '',
      orgName: str(p.orgName) ?? '',
      started: str(p.started) ?? '',
      finished: str(p.finished),
      state: str(p.state) ?? '',
      kind: p.kind === 'changes' ? 'changes' : 'full',
      trigger: p.trigger === 'schedule' ? 'schedule' : 'manual',
      records: num(p.records),
      bytes: num(p.bytes),
      objects: num(p.objects),
      failed: num(p.failed),
      files: p.files && typeof p.files === 'object' ? (p.files as PastBackup['files']) : null,
      metadata: p.metadata && typeof p.metadata === 'object' ? (p.metadata as PastBackup['metadata']) : null,
      zipBytes: typeof p.zipBytes === 'number' && Number.isFinite(p.zipBytes) ? p.zipBytes : null,
    }))
    .filter((p) => p.username === username)
    .sort((a, b) => b.started.localeCompare(a.started));
}

/** What a past backup's state is called, and its tone. */
export function pastState(p: Pick<PastBackup, 'state' | 'failed'> & Partial<Pick<PastBackup, 'files' | 'metadata'>>): { label: string; tone: 'green' | 'amber' | 'red' | 'gray' } {
  if (p.state === 'done') {
    const problems = p.failed > 0 || (p.files?.failed ?? 0) > 0 || p.metadata?.state === 'failed';
    return problems ? { label: 'Done with problems', tone: 'amber' } : { label: 'Done', tone: 'green' };
  }
  if (p.state === 'stopped') return { label: 'Stopped', tone: 'amber' };
  if (p.state === 'failed') return { label: 'Failed', tone: 'red' };
  if (p.state === 'running' || p.state === 'stopping') return { label: 'Didn’t finish', tone: 'gray' };
  return { label: p.state || 'Unknown', tone: 'gray' };
}

/** One object in a backup's backup.json. */
export interface ManifestObject {
  name: string;
  state: string;
  records: number;
  bytes: number;
  changedSince: string | null;
  problem: string | null;
}

/** The objects a backup.json lists. */
export function manifestObjects(m: unknown): ManifestObject[] {
  const list = (m as { objects?: unknown } | null)?.objects;
  if (!Array.isArray(list)) return [];
  return list
    .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object' && typeof (o as { name?: unknown }).name === 'string')
    .map((o) => ({ name: o.name as string, state: str(o.state) ?? '', records: num(o.records), bytes: num(o.bytes), changedSince: str(o.changedSince), problem: str(o.problem) }))
    .sort((a, b) => b.records - a.records || a.name.localeCompare(b.name));
}

/** One object compared between two full backups. */
export interface ObjectChange {
  name: string;
  before: number | null;
  after: number | null;
  change: number;
}

/**
 * Record counts of two full backups, object by object, biggest change first:
 * objects that gained or lost records, appeared, or are no longer backed up.
 */
export function compareBackups(older: readonly ManifestObject[], newer: readonly ManifestObject[]): ObjectChange[] {
  const copied = (o: ManifestObject) => o.state === 'done' || o.state === 'empty';
  const before = new Map(older.filter(copied).map((o) => [o.name, o.records]));
  const after = new Map(newer.filter(copied).map((o) => [o.name, o.records]));
  const out: ObjectChange[] = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(name) ?? null;
    const a = after.get(name) ?? null;
    const change = (a ?? 0) - (b ?? 0);
    if (change !== 0 || b === null || a === null) out.push({ name, before: b, after: a, change });
  }
  return out.sort((x, y) => Math.abs(y.change) - Math.abs(x.change) || x.name.localeCompare(y.name));
}

/** "+1,204", "−36", "0". */
export function changeText(n: number): string {
  if (n > 0) return `+${n.toLocaleString()}`;
  if (n < 0) return `−${Math.abs(n).toLocaleString()}`;
  return '0';
}

/** What keeping `keep` backups means, for its menu. */
export function keepText(keep: number): string {
  return keep ? `Keep the newest ${keep}` : 'Keep all backups';
}

/** The page's own remembered choices; the plan itself lives in the core. */
export interface BackupPrefs {
  tab: 'backup' | 'history';
  group: RowGroup;
}

export function loadBackupPrefs(raw: unknown): BackupPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof BackupPrefs, unknown>>;
  return {
    tab: r.tab === 'history' ? 'history' : 'backup',
    group: r.group === 'empty' || r.group === 'problem' ? r.group : 'records',
  };
}
