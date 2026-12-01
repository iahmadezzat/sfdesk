// The Schema page: which objects to list, how to show a field's type, its badges and
// relationships, and the query "Query this object" writes. No network here.

import type { ToneKey } from './orgs';
import type { ChildRelationship, FieldInfo, ObjectInfo } from './soql';

const lower = (s: string) => s.toLowerCase();

// ---------------------------------------------------------------------------
// The object list
// ---------------------------------------------------------------------------

export type ObjectKind = 'standard' | 'custom' | 'metadata' | 'event' | 'external' | 'big';

/** What an object is, from its name alone: sf lists names only. */
export function objectKind(name: string): ObjectKind {
  if (!name.includes('__')) return 'standard';
  if (/__mdt$/i.test(name)) return 'metadata';
  if (/__e$/i.test(name)) return 'event';
  if (/__x$/i.test(name)) return 'external';
  if (/__b$/i.test(name)) return 'big';
  return 'custom';
}

/** The short note beside a name in the list. Standard objects have none. */
export const KIND_NOTE: Record<ObjectKind, string> = {
  standard: '',
  custom: 'custom',
  metadata: 'metadata',
  event: 'event',
  external: 'external',
  big: 'big object',
};

/** Suffixes of the objects Salesforce makes for other objects, longest first. */
const COMPANIONS = ['ChangeEvent', 'History', 'Share', 'Feed'];

/**
 * The object another one was made for: field history (AccountHistory, Invoice__History),
 * sharing (AccountShare), Chatter feeds (AccountFeed) and change events
 * (AccountChangeEvent). Null when it isn't one, or the object it belongs to isn't in
 * `names`, so LoginHistory or NewsFeed stay ordinary objects.
 */
export function companionOf(name: string, names: ReadonlySet<string>): string | null {
  for (const suffix of COMPANIONS) {
    const custom = name.endsWith(`__${suffix}`);
    if (!custom && (!name.endsWith(suffix) || name.length === suffix.length)) continue;
    const parent = custom ? `${name.slice(0, -suffix.length - 2)}__c` : name.slice(0, -suffix.length);
    if (names.has(lower(parent))) return parent;
  }
  return null;
}

/** The companion objects in a list, lower-cased. */
export function companions(names: readonly string[]): Set<string> {
  const all = new Set(names.map(lower));
  return new Set(names.filter((n) => companionOf(n, all) !== null).map(lower));
}

export type ObjectFilter = 'all' | 'standard' | 'custom';

/**
 * The objects to list. Without a search, companion objects stay out unless
 * `withCompanions`; a search always finds them, after the other matches. The exact
 * name comes first, then names that start with the search, then names that contain
 * it; underscores and spaces don't count, so "invoice line" finds Invoice_Line__c.
 */
export function filterObjects(names: readonly string[], opts: { search: string; filter: ObjectFilter; withCompanions: boolean; hidden: ReadonlySet<string> }): string[] {
  const squash = (s: string) => lower(s).replace(/[\s_]+/g, '');
  const q = squash(opts.search);
  const kindOk = (n: string) => opts.filter === 'all' || (opts.filter === 'standard') === (objectKind(n) === 'standard');
  if (!q) return names.filter((n) => kindOk(n) && (opts.withCompanions || !opts.hidden.has(lower(n))));
  // Exact, starts with, contains; then the same for companions.
  const groups: string[][] = [[], [], [], [], [], []];
  for (const n of names) {
    if (!kindOk(n)) continue;
    const s = squash(n);
    const rank = s === q ? 0 : s.startsWith(q) ? 1 : s.includes(q) ? 2 : -1;
    if (rank >= 0) groups[rank + (opts.hidden.has(lower(n)) ? 3 : 0)].push(n);
  }
  return groups.flat();
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

/** Type names as Setup shows them. */
const TYPE_NAMES: Record<string, string> = {
  id: 'ID',
  string: 'Text',
  textarea: 'Text Area',
  boolean: 'Checkbox',
  currency: 'Currency',
  double: 'Number',
  int: 'Number',
  long: 'Number',
  percent: 'Percent',
  date: 'Date',
  datetime: 'Date/Time',
  time: 'Time',
  email: 'Email',
  phone: 'Phone',
  url: 'URL',
  picklist: 'Picklist',
  multipicklist: 'Picklist (Multi-Select)',
  combobox: 'Combobox',
  reference: 'Lookup',
  base64: 'File',
  address: 'Address',
  location: 'Geolocation',
  encryptedstring: 'Text (Encrypted)',
  anyType: 'Any type',
  complexvalue: 'Structured value',
  json: 'JSON',
};

/** A type name without sizes, like Text or Date/Time. */
export function typeName(type: string): string {
  return TYPE_NAMES[type] ?? (type ? type[0].toUpperCase() + type.slice(1) : 'Unknown');
}

/** Setup's way of writing digits: Number(16, 2) for 18 digits with 2 after the point. */
function digitsText(f: FieldInfo): string {
  if (f.type === 'int') return f.digits ? `(${f.digits}, 0)` : '';
  if (!f.precision) return '';
  const scale = f.scale ?? 0;
  return `(${f.precision - scale}, ${scale})`;
}

export function isMasterDetail(f: FieldInfo): boolean {
  return f.type === 'reference' && (f.cascadeDelete === true || typeof f.relationshipOrder === 'number');
}

/** A formula field: calculated, with its formula. */
export function isFormula(f: FieldInfo): boolean {
  return !!f.calculated && !!f.calculatedFormula;
}

/** A custom field that is calculated without a formula is a roll-up summary. */
export function isRollUp(f: FieldInfo): boolean {
  return !!f.calculated && !f.calculatedFormula && !!f.custom;
}

/** The objects a lookup points to, shortened when it can point to many (WhatId). */
export function targetsText(targets: readonly string[], max = 3): string {
  if (targets.length <= max) return targets.join(', ');
  return `${targets.slice(0, max).join(', ')} +${targets.length - max}`;
}

/**
 * A field's type as Setup shows it: Text(80), Number(16, 2), Lookup(Account),
 * Master-Detail(Account), Formula (Checkbox), Roll-Up Summary, Auto Number…
 * `object` is the field's own object, for User's hierarchy fields.
 */
export function fieldType(f: FieldInfo, object?: string): string {
  const base = typeName(f.type);
  if (f.autoNumber) return 'Auto Number';
  if (isFormula(f)) return `Formula (${base})`;
  if (isRollUp(f)) return `Roll-Up Summary (${base})`;
  switch (f.type) {
    case 'string':
    case 'encryptedstring':
      return f.length ? `${base}(${f.length})` : base;
    case 'textarea': {
      const kind = f.extraTypeInfo === 'richtextarea' ? 'Rich Text Area' : (f.length ?? 0) > 255 ? 'Long Text Area' : 'Text Area';
      return f.length ? `${kind}(${f.length})` : kind;
    }
    case 'currency':
    case 'double':
    case 'int':
    case 'percent':
      return `${base}${digitsText(f)}`;
    case 'reference': {
      const to = f.referenceTo ?? [];
      if (isMasterDetail(f)) return `Master-Detail(${targetsText(to)})`;
      if (object === 'User' && f.custom && to.length === 1 && to[0] === 'User') return 'Hierarchy';
      if (to.length === 1 && /__x$/.test(to[0])) return `External Lookup(${to[0]})`;
      return to.length ? `Lookup(${targetsText(to)})` : 'Lookup';
    }
    default:
      return base;
  }
}

/** A field a new record must have: Setup's "Required". Checkboxes always have a value. */
export function isRequired(f: FieldInfo): boolean {
  return !f.nillable && !!f.createable && !f.defaultedOnCreate && f.type !== 'boolean';
}

export function isReadOnly(f: FieldInfo): boolean {
  return !f.createable && !f.updateable;
}

export type FieldBadge = 'required' | 'unique' | 'externalId' | 'nameField' | 'custom' | 'readOnly';

export const BADGES: Record<FieldBadge, { label: string; tone: ToneKey; title: string }> = {
  required: { label: 'Required', tone: 'orange', title: 'A new record must have a value here' },
  unique: { label: 'Unique', tone: 'amber', title: 'No two records can have the same value' },
  externalId: { label: 'External ID', tone: 'green', title: 'An ID from another system. Upserts can match records on it.' },
  nameField: { label: 'Name', tone: 'slate', title: 'The field that names each record' },
  custom: { label: 'Custom', tone: 'slate', title: 'A custom field' },
  readOnly: { label: 'Read only', tone: 'gray', title: 'Salesforce sets this field. Nobody can edit it.' },
};

export function fieldBadges(f: FieldInfo): FieldBadge[] {
  const out: FieldBadge[] = [];
  if (isRequired(f)) out.push('required');
  if (f.unique) out.push('unique');
  if (f.externalId) out.push('externalId');
  if (f.nameField) out.push('nameField');
  if (f.custom) out.push('custom');
  if (isReadOnly(f)) out.push('readOnly');
  return out;
}

export type FieldFilter = 'all' | 'custom' | 'standard' | 'required' | 'lookups' | 'calculated' | 'picklists';

export const FIELD_FILTERS: { value: FieldFilter; label: string }[] = [
  { value: 'all', label: 'All fields' },
  { value: 'custom', label: 'Custom fields' },
  { value: 'standard', label: 'Standard fields' },
  { value: 'required', label: 'Required' },
  { value: 'lookups', label: 'Lookups' },
  { value: 'calculated', label: 'Formulas and roll-ups' },
  { value: 'picklists', label: 'Picklists' },
];

function filterOk(f: FieldInfo, filter: FieldFilter): boolean {
  switch (filter) {
    case 'custom':
      return !!f.custom;
    case 'standard':
      return !f.custom;
    case 'required':
      return isRequired(f);
    case 'lookups':
      return f.type === 'reference';
    case 'calculated':
      return !!f.calculated;
    case 'picklists':
      return f.type === 'picklist' || f.type === 'multipicklist' || f.type === 'combobox';
    default:
      return true;
  }
}

export type FieldSortKey = 'label' | 'name' | 'type';
export type FieldSort = { key: FieldSortKey; dir: 'asc' | 'desc' };

let order: Intl.Collator | null = null;

/**
 * The fields the table shows: those that pass the filter and hold every word of the
 * search in their label, API name or type, sorted.
 */
export function shownFields(fields: readonly FieldInfo[], opts: { search: string; filter: FieldFilter; sort: FieldSort; object?: string }): FieldInfo[] {
  const words = lower(opts.search).split(/\s+/).filter(Boolean);
  const kept = fields.filter((f) => {
    if (!filterOk(f, opts.filter)) return false;
    if (!words.length) return true;
    const hay = lower(`${f.label} ${f.name} ${fieldType(f, opts.object)}`);
    return words.every((w) => hay.includes(w));
  });
  const coll = (order ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }));
  const key = (f: FieldInfo) => (opts.sort.key === 'label' ? f.label || f.name : opts.sort.key === 'name' ? f.name : fieldType(f, opts.object));
  const sign = opts.sort.dir === 'asc' ? 1 : -1;
  return kept.sort((a, b) => coll.compare(key(a), key(b)) * sign || coll.compare(a.name, b.name));
}

/** A picklist's values with their labels, the default marked. */
export function picklistRows(f: FieldInfo): { value: string; label: string; isDefault: boolean }[] {
  return (f.picklistValues ?? []).map((value) => ({ value, label: f.picklistLabels?.[value] ?? value, isDefault: f.picklistDefault === value }));
}

/** What a new record starts with in this field, in words, or null when nothing. */
export function defaultText(f: FieldInfo): string | null {
  if (f.picklistDefault) {
    const label = f.picklistLabels?.[f.picklistDefault];
    return label ? `${label} (${f.picklistDefault})` : f.picklistDefault;
  }
  if (f.defaultValueFormula) return f.defaultValueFormula;
  if (f.type === 'boolean') return f.defaultValue === true || f.defaultValue === 'true' ? 'Checked' : 'Unchecked';
  if (f.defaultValue !== undefined && f.defaultValue !== '') return String(f.defaultValue);
  return null;
}

/** Size details for the field panel: "80 characters", "16 digits, 2 after the point". */
export function sizeText(f: FieldInfo): string | null {
  if (f.type === 'int' && f.digits) return `${f.digits} digits`;
  if (f.precision) {
    const scale = f.scale ?? 0;
    return scale ? `${f.precision - scale} digits, ${scale} after the point` : `${f.precision} digits`;
  }
  if (f.length && f.type !== 'reference' && f.type !== 'id') return `${f.length.toLocaleString()} characters`;
  return null;
}

/** When the person signed in can set the field. */
export function accessText(f: FieldInfo): string {
  if (f.createable && f.updateable) return 'On create and edit';
  if (f.createable) return 'On create only';
  if (f.updateable) return 'On edit only';
  return 'Never: read only';
}

// ---------------------------------------------------------------------------
// Relationships
// ---------------------------------------------------------------------------

/** The field that names records of standard objects without a Name field. */
const NAME_FIELDS: Record<string, string> = {
  Case: 'CaseNumber',
  Task: 'Subject',
  Event: 'Subject',
  Contract: 'ContractNumber',
  Order: 'OrderNumber',
  Solution: 'SolutionName',
  Idea: 'Title',
  Note: 'Title',
  ContentDocument: 'Title',
  ContentVersion: 'Title',
};

/** How SOQL reads a parent's name through a lookup: Owner.Name, Case__r.CaseNumber. */
export function parentPath(relationshipName: string, targets: readonly string[]): string {
  const name = targets.length === 1 ? (NAME_FIELDS[targets[0]] ?? 'Name') : 'Name';
  return `${relationshipName}.${name}`;
}

/** A subquery for a child relationship, like (SELECT Id FROM Contacts). */
export function subquery(c: ChildRelationship): string {
  return `(SELECT Id FROM ${c.relationshipName})`;
}

/** What deleting a record does to its children in this relationship. */
export function onDeleteText(c: ChildRelationship): string {
  if (c.cascadeDelete) return 'Deleted too';
  if (c.restrictedDelete) return 'Blocks the delete';
  return 'Field cleared';
}

/** Lookup and master-detail fields, sorted by label. */
export function lookupFields(info: ObjectInfo): FieldInfo[] {
  const coll = (order ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }));
  return info.fields.filter((f) => f.type === 'reference' && (f.referenceTo?.length ?? 0) > 0).sort((a, b) => coll.compare(a.label || a.name, b.label || b.name));
}

/** Child relationships, sorted by child object then field. */
export function childRelationships(info: ObjectInfo): ChildRelationship[] {
  const coll = (order ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }));
  return [...(info.childRelationships ?? [])].sort((a, b) => coll.compare(a.childSObject, b.childSObject) || coll.compare(a.field ?? '', b.field ?? '') || coll.compare(a.relationshipName, b.relationshipName));
}

/** Whether a relationship row holds every word of the search. */
export function relationMatches(search: string, ...parts: (string | null | undefined)[]): boolean {
  const words = lower(search).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = lower(parts.filter(Boolean).join(' '));
  return words.every((w) => hay.includes(w));
}

// ---------------------------------------------------------------------------
// Query this object
// ---------------------------------------------------------------------------

/**
 * Characters of field names a query takes before sfDesk stops adding fields. sf sends
 * the query in the URL, and Salesforce turns away addresses over about 16 KB.
 */
export const FIELD_BUDGET = 10_000;

/** Types a SELECT of every field leaves out: files, compound fields (their parts are there) and Tooling metadata. */
const SKIP_TYPES = new Set(['base64', 'address', 'location', 'complexvalue']);

/** Field names wrapped into lines of about 80 characters, for a readable SELECT. */
function wrapped(names: readonly string[]): string {
  const lines: string[] = [];
  let cur = '';
  for (const n of names) {
    const next = cur ? `${cur}, ${n}` : n;
    if (cur && next.length > 76) {
      lines.push(`${cur},`);
      cur = n;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines.join('\n    ');
}

/**
 * The query "Query this object" puts in the Query page: the picked fields, or every
 * field that a plain SELECT can read, Id and the name field first. Picked fields get
 * Id too, so the results can be opened and deleted. Stops adding fields at
 * FIELD_BUDGET characters; `fields` and `total` say how many made it.
 */
export function objectQuery(info: ObjectInfo, picked: readonly string[], tooling: boolean): { text: string; fields: number; total: number } {
  const want = new Set(picked.map(lower));
  if (want.size) want.add('id');
  const usable = info.fields.filter((f) =>
    want.size ? want.has(lower(f.name)) : !SKIP_TYPES.has(f.type) && !(tooling && (f.name === 'Metadata' || f.name === 'FullName')),
  );
  const coll = (order ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }));
  const rank = (f: FieldInfo) => (f.name === 'Id' ? 0 : f.nameField ? 1 : 2);
  const sorted = [...usable].sort((a, b) => rank(a) - rank(b) || coll.compare(a.name, b.name));
  const names: string[] = [];
  let used = 0;
  for (const f of sorted) {
    used += f.name.length + 2;
    if (used > FIELD_BUDGET && names.length) break;
    names.push(f.name);
  }
  if (!names.length) names.push('Id');
  return { text: `SELECT ${wrapped(names)}\nFROM ${info.name}\nLIMIT 100`, fields: names.length, total: Math.max(sorted.length, names.length) };
}
