// Restore: putting records from a backup back into an org. The core compares
// the backup with the org first (restore_compare, only reads), then writes what
// the person picks (restore_apply). These helpers shape what the page shows.

import { formatBytes } from './logs';
import { recordsText } from './backup';

/** What a backup holds for a restore (restore_source). */
export interface RestoreSource {
  /** The backups read, oldest first: a full one, then backups of changes. */
  chain: { name: string; kind: 'full' | 'changes'; started: string }[];
  /** Whether a full backup starts the chain. */
  whole: boolean;
  /** Objects, with the full backup's record count (null when it had no full copy). */
  objects: { name: string; records: number | null }[];
  orgId: string | null;
  username: string | null;
}

export interface FieldCount {
  name: string;
  label: string;
  count: number;
}

export type RestoreObjectState = 'waiting' | 'comparing' | 'compared' | 'failed' | 'queued' | 'applying' | 'restored' | 'skipped' | 'left';

export interface RestoreObject {
  name: string;
  label: string;
  state: RestoreObjectState;
  message: string | null;
  inBackup: number;
  /** Gone for good, in the Recycle Bin, changed since, the same. */
  gone: number;
  bin: number;
  changed: number;
  same: number;
  /** Records in the org now that the backup didn't have. */
  added: number;
  fields: FieldCount[];
  whole: boolean;
  /** Salesforce wouldn't list deleted records, so ones in the Recycle Bin count as gone. */
  binUnknown?: boolean;
  canInsert: boolean;
  canUndelete: boolean;
  canUpdate: boolean;
  /** Records inserted again keep the backup's Created By and Created Date (the user may set audit fields). */
  keepsCreated?: boolean;
  putBack: boolean;
  rollBack: boolean;
  undeleted: number;
  inserted: number;
  updated: number;
  failed: number;
  problems: { id: string; message: string }[];
}

export type RestoreState = 'comparing' | 'compared' | 'applying' | 'done' | 'stopped' | 'failed';
export type RestorePhase = 'compare' | 'undelete' | 'insert' | 'links' | 'update' | 'summary';

/** A restore comparing or applying, or the last one (restore_status). */
export interface RestoreStatus {
  id: number;
  target: string;
  targetName: string;
  backup: string;
  backupName: string;
  backupStarted: string;
  chain: string[];
  whole: boolean;
  /** The backup's org ID, when the target is another org. */
  otherOrg: string | null;
  state: RestoreState;
  phase: RestorePhase;
  started: string;
  finished: string | null;
  error: string | null;
  signIn: boolean;
  objects: RestoreObject[];
  files: { total: number; done: number; failed: number; bytes: number };
  linked: number;
  log: string | null;
}

/** What to do with one object (restore_apply). */
export interface RestoreChoice {
  object: string;
  putBack: boolean;
  rollBack: boolean;
  /** Fields to roll back; null for every field that differs. */
  fields: string[] | null;
}

export type Choices = Record<string, { putBack: boolean; rollBack: boolean; fields: string[] | null }>;

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** restore_source's answer, with every field usable. */
export function normalizeSource(raw: unknown): RestoreSource {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const chain = Array.isArray(r.chain)
    ? r.chain
        .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
        .map((c) => ({ name: str(c.name) ?? '', kind: c.kind === 'changes' ? ('changes' as const) : ('full' as const), started: str(c.started) ?? '' }))
    : [];
  const objects = Array.isArray(r.objects)
    ? r.objects.filter((o): o is Record<string, unknown> => !!o && typeof o === 'object' && typeof (o as { name?: unknown }).name === 'string').map((o) => ({ name: o.name as string, records: num(o.records) }))
    : [];
  return { chain, whole: r.whole === true, objects, orgId: str(r.orgId), username: str(r.username) };
}

export const restoreBusy = (s: RestoreStatus | null): boolean => !!s && (s.state === 'comparing' || s.state === 'applying');

/** Records no longer in the org: gone for good, or in the Recycle Bin. */
export const deletedOf = (o: RestoreObject) => o.gone + o.bin;

/** Whether an object's deleted records can be put back at all. */
export const canPutBack = (o: RestoreObject) => deletedOf(o) > 0 && (o.canInsert || (o.canUndelete && o.gone === 0));

/** The choices a compared restore starts with: put back what was deleted (unless the Recycle Bin couldn't be read, so putting back could make copies); rolling back changes is the person's call, since it undoes later edits. */
export function defaultChoices(s: RestoreStatus): Choices {
  const out: Choices = {};
  for (const o of s.objects) {
    if (o.state !== 'compared') continue;
    out[o.name] = { putBack: canPutBack(o) && !o.binUnknown, rollBack: false, fields: null };
  }
  return out;
}

/** The choices that do something, for restore_apply. */
export function choiceList(s: RestoreStatus, choices: Choices): RestoreChoice[] {
  return s.objects
    .filter((o) => o.state === 'compared' && choices[o.name])
    .map((o) => {
      const c = choices[o.name];
      return { object: o.name, putBack: c.putBack && canPutBack(o), rollBack: c.rollBack && o.changed > 0 && o.canUpdate, fields: c.fields };
    })
    .filter((c) => c.putBack || c.rollBack);
}

/** Changed records the picked fields touch. Without a field list, every changed one. */
export function rollBackCount(o: RestoreObject, fields: string[] | null): number {
  if (!fields) return o.changed;
  // A record can differ in several fields: the biggest field count is the least it touches, the changed count the most.
  const picked = o.fields.filter((f) => fields.includes(f.name));
  if (!picked.length) return 0;
  return Math.min(o.changed, Math.max(...picked.map((f) => f.count)));
}

/** What applying the choices does, in numbers. */
export function planTotals(
  s: RestoreStatus,
  choices: Choices,
): { undelete: number; insert: number; update: number; objects: number; files: number; keepCreated: number } {
  let undelete = 0;
  let insert = 0;
  let update = 0;
  let files = 0;
  let keepCreated = 0;
  const list = choiceList(s, choices);
  for (const c of list) {
    const o = s.objects.find((x) => x.name === c.object);
    if (!o) continue;
    if (c.putBack) {
      const bin = o.canUndelete ? o.bin : 0;
      const inserted = o.gone + (o.bin - bin);
      undelete += bin;
      insert += inserted;
      if (o.keepsCreated) keepCreated += inserted;
      if (o.name === 'Attachment' || o.name === 'ContentVersion' || o.name === 'Document') files += inserted;
    }
    if (c.rollBack) update += rollBackCount(o, c.fields);
  }
  return { undelete, insert, update, objects: list.length, files, keepCreated };
}

/** What records inserted again show as Created By and Created Date. */
export function createdText(t: { insert: number; keepCreated: number }): string {
  if (t.insert > 0 && t.keepCreated >= t.insert) return 'They keep their Created By and Created Date from the backup.';
  const how =
    'To keep the backup’s, turn on “Set Audit Fields upon Record Creation” in Setup › User Interface, give yourself that permission (and “Update Records with Inactive Owners” for records made by people no longer active), then compare again.';
  if (t.keepCreated > 0) return `Some keep their Created By and Created Date from the backup; the others will show you and today. ${how}`;
  return `Created By and Created Date will show you and today. ${how}`;
}

/** "the full backup of Thu, Dec 10 and 2 backups of changes after it" */
export function chainText(src: Pick<RestoreSource, 'chain' | 'whole'>): string {
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  if (!src.chain.length) return 'this backup';
  if (src.chain.length === 1) return src.chain[0].kind === 'full' ? 'this full backup' : 'this backup of changes';
  if (!src.whole) return `this backup and the ${src.chain.length - 1} backups of changes before it`;
  const changes = src.chain.length - 1;
  return `the full backup of ${day(src.chain[0].started)} and the ${changes === 1 ? 'backup' : `${changes} backups`} of changes after it`;
}

/** How far along it is, 0 to 1. */
export function restoreProgress(s: RestoreStatus): number {
  if (s.state === 'comparing') {
    const total = s.objects.length || 1;
    return s.objects.filter((o) => o.state === 'compared' || o.state === 'failed').length / total;
  }
  const picked = s.objects.filter((o) => o.putBack || o.rollBack);
  const planned = picked.reduce((n, o) => n + (o.putBack ? deletedOf(o) : 0) + (o.rollBack ? o.changed : 0), 0);
  if (!planned) return s.state === 'applying' ? 0 : 1;
  const done = picked.reduce((n, o) => n + o.undeleted + o.inserted + o.updated + o.failed, 0);
  return Math.min(1, done / planned);
}

/** The line under the title while it works. */
export function restorePhaseText(s: RestoreStatus): string {
  if (s.state === 'comparing') {
    const done = s.objects.filter((o) => o.state === 'compared' || o.state === 'failed').length;
    const now = s.objects.filter((o) => o.state === 'comparing').map((o) => o.label);
    return `Comparing ${done.toLocaleString()} of ${s.objects.length.toLocaleString()} objects with ${s.targetName || s.target}${now.length ? `: reading ${now.join(', ')}` : '…'}`;
  }
  const working = s.objects.find((o) => o.state === 'applying');
  const on = working ? ` (${working.label})` : '';
  switch (s.phase) {
    case 'undelete':
      return `Undeleting records from the Recycle Bin${on}…`;
    case 'insert':
      return s.files.total ? `Inserting records and files again${on}: ${s.files.done.toLocaleString()} of ${s.files.total.toLocaleString()} files${s.files.bytes ? ` (${formatBytes(s.files.bytes)})` : ''}` : `Inserting deleted records again${on}…`;
    case 'links':
      return 'Pointing lookups at the records that came back…';
    case 'update':
      return `Rolling back changed records${on}…`;
    default:
      return 'Writing the log…';
  }
}

/** The finished restore in one sentence. */
export function restoreSummary(s: RestoreStatus): string {
  const picked = s.objects.filter((o) => o.putBack || o.rollBack);
  const sum = (k: 'undeleted' | 'inserted' | 'updated' | 'failed') => picked.reduce((n, o) => n + o[k], 0);
  const [undeleted, inserted, updated, failed] = [sum('undeleted'), sum('inserted'), sum('updated'), sum('failed')];
  const parts: string[] = [];
  if (undeleted + inserted) {
    const how = [undeleted ? `${undeleted.toLocaleString()} undeleted` : '', inserted ? `${inserted.toLocaleString()} inserted again` : ''].filter(Boolean).join(', ');
    parts.push(`put back ${recordsText(undeleted + inserted)} (${how})`);
  }
  if (updated) parts.push(`rolled back ${recordsText(updated)}`);
  const lead = s.state === 'stopped' ? 'Stopped after it' : s.state === 'failed' ? 'It' : 'Restored:';
  const body = parts.length ? parts.join(' and ') : 'put nothing back';
  const tail = failed ? ` ${recordsText(failed)} failed: the log says why.` : '';
  return `${lead === 'Restored:' ? `Restored: ${body}` : `${lead} ${body}`}.${tail}`;
}

/** The finished restore's tone. */
export function restoreTone(s: RestoreStatus): 'green' | 'amber' | 'red' {
  if (s.state === 'failed') return 'red';
  const failed = s.objects.reduce((n, o) => n + (o.putBack || o.rollBack ? o.failed : 0), 0);
  return s.state === 'stopped' || failed ? 'amber' : 'green';
}

/** One line about a restore, on the History tab while its page is closed. */
export function restoreLine(s: RestoreStatus): string {
  const into = s.targetName || s.target;
  const pct = `${Math.floor(restoreProgress(s) * 100)}%`;
  switch (s.state) {
    case 'comparing':
      return `Comparing a backup with ${into}: ${pct}`;
    case 'compared':
      return `A backup is compared with ${into}. Pick what to restore.`;
    case 'applying':
      return `Restoring into ${into}: ${pct}`;
    case 'done':
      return `The restore into ${into} finished.`;
    case 'stopped':
      return s.log ? `The restore into ${into} was stopped.` : `Comparing with ${into} was stopped.`;
    default:
      return s.log ? `The restore into ${into} failed.` : `Comparing with ${into} failed.`;
  }
}

/** Why an object's deleted records can't be put back, or null when they can. */
export function putBackBlock(o: RestoreObject): string | null {
  if (!deletedOf(o)) return 'None of its records were deleted since the backup.';
  if (canPutBack(o)) return null;
  if (!o.canInsert && !o.canUndelete) return 'Salesforce doesn’t let records of this object be created or undeleted.';
  return 'Salesforce doesn’t let records of this object be created, and some aren’t in the Recycle Bin any more.';
}

/** Why an object's changed records can't be rolled back, or null when they can. */
export function rollBackBlock(o: RestoreObject): string | null {
  if (!o.changed) return 'None of its records changed since the backup.';
  if (!o.canUpdate) return 'Salesforce doesn’t let records of this object be edited.';
  return null;
}
