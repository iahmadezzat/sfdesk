// Copying records between orgs of one family: production and its sandboxes, in
// either direction. The core reads both orgs first (copy_check, only reads) and
// then writes what the person picks (copy_start). These helpers work out which
// connections and related objects to offer, and shape what the page shows.

import { objectsText, recordsText } from './backup';
import { familyKeys, orgId15, type FamilyChoices, type SandboxLinks } from './families';
import { companions, objectKind } from './schema';
import type { ObjectInfo } from './soql';
import type { Org } from './types';

/** One object of a copy: the main one, or the records whose `field` points to the records of the object at `parent`. */
export interface CopyNode {
  object: string;
  field?: string;
  parent?: number;
}

/** copy_check's input. */
export interface CopyInput {
  from: string;
  fromName: string;
  to: string;
  toName: string;
  nodes: CopyNode[];
  /** A SOQL condition on the main object. */
  condition: string;
  /** The most records of the main object, newest first. */
  limit: number | null;
  /** Bring the records that the copied ones point to. */
  parents: boolean;
  /** Put ".invalid" after email addresses. Only a sandbox's: elsewhere they have to work. */
  emailsOff: boolean;
}

export type CopyObjectState = 'reading' | 'ready' | 'failed' | 'queued' | 'copying' | 'done' | 'skipped' | 'left';

/** Lookups of new records that end up empty. */
export interface BlankLookup {
  field: string;
  label: string;
  objects: string[];
  count: number;
}

export interface CopyObject {
  name: string;
  label: string;
  /** The person picked it; otherwise others that point to it bring it along. */
  picked: boolean;
  state: CopyObjectState;
  message: string | null;
  records: number;
  /** New to the target; made by Salesforce with another record; there and the same; there with other values. */
  fresh: number;
  made: number;
  same: number;
  differs: number;
  /** How the ones already there were found. */
  byId: number;
  byCopy: number;
  byField: number;
  fields: { name: string; label: string; count: number }[];
  /** Custom fields the target can't take. */
  missingFields: string[];
  blank: BlankLookup[];
  /** New records that can't go in, and why the first can't. */
  blocked: number;
  blockedWhy: string | null;
  canInsert: boolean;
  canUpdate: boolean;
  /** New records keep the source's Created By and Created Date. */
  keepsCreated: boolean;
  copy: boolean;
  update: boolean;
  inserted: number;
  updated: number;
  failed: number;
  /** Records that are in, but without something: a lookup to one that failed, or a status. */
  partly: number;
  problems: { id: string; message: string }[];
}

export type CopyState = 'checking' | 'checked' | 'copying' | 'done' | 'stopped' | 'failed';
export type CopyPhase = 'describe' | 'read' | 'parents' | 'compare' | 'insert' | 'links' | 'update' | 'summary';

/** The copy checking or copying, or the last one (copy_status). */
export interface CopyStatus {
  id: number;
  from: string;
  fromName: string;
  to: string;
  toName: string;
  state: CopyState;
  phase: CopyPhase;
  started: string;
  finished: string | null;
  error: string | null;
  /** The org to sign in to again. */
  signIn: 'from' | 'to' | null;
  objects: CopyObject[];
  /** Records read so far, while checking. */
  read: number;
  emailsOff: boolean;
  storage: { neededMb: number; freeMb: number } | null;
  /** Lookups set once the records they point to were in. */
  linked: number;
  log: string | null;
}

/** What to do with one object (copy_start). */
export interface CopyChoice {
  object: string;
  copy: boolean;
  update: boolean;
}

export type CopyChoices = Record<string, { copy: boolean; update: boolean }>;

// ---------------------------------------------------------------------------
// From and to
// ---------------------------------------------------------------------------

/** Connections a copy can go between: production, Developer Edition and sandboxes. */
const copies = (o: Org) => o.kind === 'prod' || o.kind === 'dev' || o.kind === 'sandbox';

/** The connections in `org`'s family, itself included, that a copy can go between. */
export function familyOf(org: Org, orgs: readonly Org[], choices: FamilyChoices, sandboxes: SandboxLinks): Org[] {
  if (!copies(org)) return [];
  const keys = familyKeys(orgs, choices, sandboxes);
  const mine = keys.get(org.username);
  const rank = (o: Org) => (o.kind === 'sandbox' ? 1 : 0);
  return orgs.filter((o) => copies(o) && keys.get(o.username) === mine).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

/** Two connections of one org: records can't be copied between them. */
export const isSameOrg = (a: Org, b: Org) => a.username === b.username || (!!a.orgId && !!b.orgId && orgId15(a.orgId) === orgId15(b.orgId));

/**
 * The pair the page starts with: into the active connection when it's a sandbox,
 * from it otherwise. Never into production, which the person has to choose.
 */
export function defaultPair(active: Org, family: readonly Org[]): { from: Org; to: Org } | null {
  const others = family.filter((o) => !isSameOrg(o, active));
  // Signed in, else not known to be signed out; the one used last among those.
  const rank = (o: Org) => (o.signedIn ? 0 : o.status === 'expired' ? 2 : 1);
  const best = (list: Org[]): Org | undefined => [...list].sort((a, b) => rank(a) - rank(b) || (b.lastUsedMs ?? 0) - (a.lastUsedMs ?? 0))[0];
  if (active.kind === 'sandbox') {
    const from = best(others.filter((o) => o.kind !== 'sandbox')) ?? best(others);
    return from ? { from, to: active } : null;
  }
  const to = best(others.filter((o) => o.kind === 'sandbox'));
  return to ? { from: active, to } : null;
}

// ---------------------------------------------------------------------------
// What to copy
// ---------------------------------------------------------------------------

/** Setup records and files: never copied (the core refuses them too). */
const NEVER = new Set(
  [
    ...['User', 'Group', 'RecordType', 'Profile', 'UserRole', 'BusinessHours', 'EmailTemplate', 'Folder', 'Network', 'PermissionSet', 'Organization'],
    ...['Attachment', 'ContentAsset', 'ContentDistribution', 'ContentDocument', 'ContentDocumentLink', 'ContentFolder', 'ContentNote', 'ContentVersion', 'ContentWorkspace', 'Document'],
  ].map((n) => n.toLowerCase()),
);

/** Lists and logs Salesforce keeps itself, which look like related records. */
const KEPT_BY_SALESFORCE =
  /^(ActivityHistory|OpenActivity|LookedUpFromActivity|AttachedContent\w+|CombinedAttachment|NoteAndAttachment|ProcessInstance\w*|ProcessException|EntitySubscription|Feed(Item|Comment)|NetworkActivityAudit|NetworkUserHistoryRecent|RecordAction\w*|DuplicateRecord(Item|Set)|UserRecordAccess|TopicAssignment|EventRelation|TaskRelation|EmailMessageRelation|FlowRecordRelation|FlowInterview\w*|FlowOrchestration\w*|ContentVersionMap|AIInsight\w*|AIRecordInsight|RecentlyViewed)$/i;

/** Whether an object's records can be copied, by its name. */
export function canCopyObject(name: string): boolean {
  const kind = objectKind(name);
  return (kind === 'standard' || kind === 'custom') && !NEVER.has(name.toLowerCase()) && !KEPT_BY_SALESFORCE.test(name) && !/(ChangeEvent|History|Share|Feed)$/.test(name);
}

/** Related objects people mostly want, first in the list. */
const COMMON = ['Contact', 'Opportunity', 'OpportunityLineItem', 'OpportunityContactRole', 'Quote', 'QuoteLineItem', 'Case', 'CaseComment', 'Contract', 'Order', 'OrderItem', 'Asset', 'Entitlement', 'Task', 'Event', 'Account', 'AccountContactRelation', 'CampaignMember', 'PricebookEntry', 'WorkOrder', 'WorkOrderLineItem'];

/** One kind of related record: the object, and its lookup to the parent. */
export interface Related {
  object: string;
  field: string;
  /** Deleting the parent deletes them: they're part of it. */
  owned: boolean;
  common: boolean;
}

/** The related records of an object that can be copied: the usual ones and the org's own objects first. `names` are the org's objects, once known. */
export function relatedOf(info: ObjectInfo, names: readonly string[]): Related[] {
  const known = new Set(names.map((n) => n.toLowerCase()));
  const hidden = companions(names);
  const seen = new Set<string>();
  const out: Related[] = [];
  for (const c of info.childRelationships ?? []) {
    if (!c.field || !canCopyObject(c.childSObject)) continue;
    const low = c.childSObject.toLowerCase();
    if (hidden.has(low) || (known.size && !known.has(low))) continue;
    const id = `${c.childSObject}.${c.field}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ object: c.childSObject, field: c.field, owned: c.cascadeDelete === true, common: COMMON.includes(c.childSObject) || objectKind(c.childSObject) === 'custom' });
  }
  const at = (r: Related) => {
    const i = COMMON.indexOf(r.object);
    return i < 0 ? COMMON.length : i;
  };
  return out.sort((a, b) => Number(b.common) - Number(a.common) || at(a) - at(b) || a.object.localeCompare(b.object) || a.field.localeCompare(b.field));
}

// Picked related records are kept as paths under the main object, such as
// "Opportunity.AccountId/OpportunityLineItem.OpportunityId".

export const childPath = (parent: string, r: { object: string; field: string }) => `${parent ? `${parent}/` : ''}${r.object}.${r.field}`;

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Picks a kind of related record along with the ones it's under, or drops it with everything under it. */
export function togglePath(picked: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(picked);
  if (picked.has(path)) {
    for (const p of picked) if (p === path || p.startsWith(`${path}/`)) next.delete(p);
  } else {
    for (let p = path; p; p = parentOf(p)) next.add(p);
  }
  return next;
}

/** The objects to send to the core: the main one, then the related ones, parents before children. */
export function copyNodes(object: string, picked: ReadonlySet<string>): CopyNode[] {
  const depth = (p: string) => p.split('/').length;
  const paths = [...picked].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  const at = new Map<string, number>([['', 0]]);
  const nodes: CopyNode[] = [{ object }];
  for (const p of paths) {
    const parent = at.get(parentOf(p));
    const [child, field] = p.slice(p.lastIndexOf('/') + 1).split('.');
    if (parent === undefined || !child || !field) continue;
    at.set(p, nodes.length);
    nodes.push({ object: child, field, parent });
  }
  return nodes;
}

// ---------------------------------------------------------------------------
// Checked: what copying would do
// ---------------------------------------------------------------------------

export const copyBusy = (s: CopyStatus | null): boolean => !!s && (s.state === 'checking' || s.state === 'copying');

/** New records that can go in. */
export const freshOf = (o: CopyObject) => Math.max(0, o.fresh - o.blocked);

export const canCopy = (o: CopyObject) => o.state === 'ready' && o.canInsert && freshOf(o) > 0;
export const canUpdate = (o: CopyObject) => o.state === 'ready' && o.canUpdate && o.differs > 0;

/** The choices a check starts with: copy what's new. Changing records that are there already is the person's call. */
export function defaultCopyChoices(s: CopyStatus): CopyChoices {
  return Object.fromEntries(s.objects.filter((o) => o.state === 'ready').map((o) => [o.name, { copy: canCopy(o), update: false }]));
}

/** The choices that do something, for copy_start. */
export function copyChoiceList(s: CopyStatus, choices: CopyChoices): CopyChoice[] {
  return s.objects
    .map((o) => ({ object: o.name, copy: !!choices[o.name]?.copy && canCopy(o), update: !!choices[o.name]?.update && canUpdate(o) }))
    .filter((c) => c.copy || c.update);
}

/** What the choices do, in numbers. */
export function copyTotals(s: CopyStatus, choices: CopyChoices): { insert: number; update: number; objects: number; keepCreated: number } {
  const list = copyChoiceList(s, choices);
  let [insert, update, keepCreated] = [0, 0, 0];
  for (const c of list) {
    const o = s.objects.find((x) => x.name === c.object);
    if (!o) continue;
    if (c.copy) {
      insert += freshOf(o);
      if (o.keepsCreated) keepCreated += freshOf(o);
    }
    if (c.update) update += o.differs;
  }
  return { insert, update, objects: list.length, keepCreated };
}

const listed = (parts: string[], most = 3) => (parts.length > most ? `${parts.slice(0, most).join(', ')} and ${(parts.length - most).toLocaleString()} more` : parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** Lookups Salesforce fills in itself, with the person copying, when the target doesn't have the user. */
const FILLED_IN = new Set(['OwnerId', 'CreatedById', 'LastModifiedById']);

/** Lookups of an object's new records that end up empty. */
export const lostLookups = (o: CopyObject) => o.blank.reduce((n, b) => n + (FILLED_IN.has(b.field) ? 0 : b.count), 0);

export interface CopyNote {
  tone: 'plain' | 'amber' | 'red';
  text: string;
}

/** What to know about an object before copying it, the worst first. */
export function copyNotes(o: CopyObject, into: string): CopyNote[] {
  const out: CopyNote[] = [];
  if (o.state === 'failed') return [{ tone: 'red', text: o.message ?? 'It couldn’t be checked.' }];
  if (o.blocked) out.push({ tone: 'amber', text: `${recordsText(o.blocked)} can’t go in. ${o.blockedWhy ?? ''}`.trim() });
  if (o.fresh > 0 && !o.canInsert) out.push({ tone: 'amber', text: `Salesforce doesn’t let you create these in ${into}.` });
  for (const b of o.blank) {
    const n = recordsText(b.count);
    if (b.field === 'OwnerId') out.push({ tone: 'plain', text: `You’ll own ${n}: ${b.count === 1 ? 'its owner has' : 'their owners have'} no active user in ${into}.` });
    else if (FILLED_IN.has(b.field)) out.push({ tone: 'plain', text: `${b.field === 'CreatedById' ? 'Created By' : 'Last Modified By'} shows you on ${n}: ${into} doesn’t have the user.` });
    else out.push({ tone: 'amber', text: `${b.label} stays blank on ${n}: ${into} doesn’t have the ${b.objects.length === 1 ? b.objects[0] : 'record'} it points to.` });
  }
  if (o.missingFields.length) out.push({ tone: 'amber', text: `${into} can’t take ${o.missingFields.length === 1 ? 'a field' : `${o.missingFields.length.toLocaleString()} fields`}: ${listed(o.missingFields)}.` });
  if (o.message) out.push({ tone: 'plain', text: o.message });
  if (!o.picked && (o.fresh || o.differs)) out.push({ tone: 'plain', text: 'Comes along: the others point to it.' });
  return out;
}

/** How the records that are there already were recognized, for a tooltip. */
export function matchedText(o: CopyObject): string {
  const parts = [o.byId ? `${o.byId.toLocaleString()} by record ID` : '', o.byCopy ? `${o.byCopy.toLocaleString()} from an earlier copy` : '', o.byField ? `${o.byField.toLocaleString()} by a unique value` : ''].filter(Boolean);
  return parts.length ? `Recognized ${listed(parts)}` : '';
}

/** What new records show as Created By and Created Date. */
export function copyCreatedText(t: { insert: number; keepCreated: number }): string {
  if (t.insert > 0 && t.keepCreated >= t.insert) return 'They keep their Created By and Created Date.';
  return t.keepCreated > 0 ? 'Some keep their Created By and Created Date; the others show you and today.' : 'Created By and Created Date show you and today.';
}

// ---------------------------------------------------------------------------
// While it works, and afterwards
// ---------------------------------------------------------------------------

/** How far along it is, 0 to 1. Checking goes by its steps, as nobody knows yet how many records there are. */
export function copyProgress(s: CopyStatus): number {
  if (s.state === 'checking') return { describe: 0.05, read: 0.2, parents: 0.45, compare: 0.75 }[s.phase as 'describe'] ?? 0;
  const picked = s.objects.filter((o) => o.copy || o.update);
  const planned = picked.reduce((n, o) => n + (o.copy ? o.fresh : 0) + (o.update ? o.differs : 0), 0);
  if (!planned) return s.state === 'copying' ? 0 : 1;
  return Math.min(1, picked.reduce((n, o) => n + o.inserted + o.updated + o.failed, 0) / planned);
}

/** The line under the title while it works. */
export function copyPhaseText(s: CopyStatus): string {
  const read = s.read ? `, ${recordsText(s.read)} so far` : '';
  const working = s.objects.find((o) => o.state === 'copying');
  const on = working ? ` (${working.label})` : '';
  switch (s.phase) {
    case 'describe':
      return 'Reading the objects and fields of both orgs…';
    case 'read':
      return `Reading records in ${s.fromName}${read}…`;
    case 'parents':
      return `Following their lookups${read}…`;
    case 'compare':
      return `Comparing with the records in ${s.toName}…`;
    case 'insert':
      return `Adding new records, parents first${on}…`;
    case 'links':
      return 'Setting lookups between records that point to each other…';
    case 'update':
      return `Updating records that are already there${on}…`;
    default:
      return 'Writing the log…';
  }
}

/** The finished copy in one sentence. */
export function copySummary(s: CopyStatus): string {
  const picked = s.objects.filter((o) => o.copy || o.update);
  const sum = (k: 'inserted' | 'updated' | 'failed' | 'partly') => picked.reduce((n, o) => n + o[k], 0);
  const [inserted, updated, failed, partly] = [sum('inserted'), sum('updated'), sum('failed'), sum('partly')];
  const objects = objectsText(picked.filter((o) => o.inserted + o.updated > 0).length);
  const parts = [inserted ? `added ${recordsText(inserted)}` : '', updated ? `updated ${updated.toLocaleString()}${inserted ? '' : updated === 1 ? ' record' : ' records'}` : ''].filter(Boolean);
  const body = parts.length ? `${parts.join(' and ')} in ${objects}` : 'nothing was written';
  const lead = s.state === 'stopped' ? 'Stopped: ' : s.state === 'failed' ? 'The copy ended early: ' : parts.length ? `Copied to ${s.toName}: ` : 'Done: ';
  return `${lead}${body}.${failed ? ` ${recordsText(failed)} failed.` : ''}${partly ? ` ${recordsText(partly)} ${partly === 1 ? 'is' : 'are'} missing something.` : ''}`;
}

export function copyTone(s: CopyStatus): 'green' | 'amber' | 'red' {
  if (s.state === 'failed') return 'red';
  return s.state === 'stopped' || s.objects.some((o) => o.failed > 0 || (o.problems.length > 0 && (o.copy || o.update))) ? 'amber' : 'green';
}
