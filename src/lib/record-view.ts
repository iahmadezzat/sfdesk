// The record viewer's logic: which result columns hold record ids, which object
// an id belongs to, how fields are grouped and shown, and turning what is typed
// in Edit into values to save. No network here; everything is pure.

import { isRecordId } from './records';
import { isApiName, type Cell, type FieldInfo } from './soql';

const SUFFIX = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';

/** The three letters Salesforce adds to a 15-letter id: which of its letters are capitals. */
export function idSuffix(id15: string): string {
  let out = '';
  for (let chunk = 0; chunk < 3; chunk++) {
    let n = 0;
    for (let i = 0; i < 5; i++) {
      const c = id15.charCodeAt(chunk * 5 + i);
      if (c >= 65 && c <= 90) n |= 1 << i;
    }
    out += SUFFIX[n];
  }
  return out;
}

/** An 18-letter id whose last three letters match its first fifteen, as every id the API returns does. */
export function isCheckedId(v: string): boolean {
  return v.length === 18 && isRecordId(v) && idSuffix(v) === v.slice(15);
}

/** Two ids name the same record: ids are case-sensitive, and the 18-letter form only adds a suffix. */
export function sameRecord(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/** The id's key prefix, which names its object: 001 for Account. */
export const keyPrefix = (id: string) => id.slice(0, 3);

/** Names that say a column holds ids: Id, Owner.Id, AccountId, ParentId… */
const idName = (column: string) => /(^|\.)\w*Id$/.test(column);

/**
 * Which columns of a result hold record ids: every value in the first `sample`
 * rows is empty or an id, at least one isn't empty, and either the column is
 * named like an id (AccountId, Owner.Id) or every value is an 18-letter id with
 * a matching suffix, as lookups like Account__c are. Cells further down that
 * aren't ids just show as text.
 */
export function idColumns(columns: readonly string[], rows: readonly Cell[][], sample = 300): boolean[] {
  const head = rows.slice(0, sample);
  return columns.map((c, ci) => {
    let any = false;
    let checked = true;
    for (const r of head) {
      const v = r[ci];
      if (v === null || v === '') continue;
      if (typeof v !== 'string' || !isRecordId(v)) return false;
      any = true;
      if (!isCheckedId(v)) checked = false;
    }
    return any && (idName(c) || checked);
  });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The object of the record an Id column belongs to, from the query's own record:
 * `Id` is the row's object and `Owner.Id` the owner's. Null for lookups like
 * AccountId and for aggregate results, whose object comes from the id itself.
 */
export function objectAt(record: unknown, column: string): string | null {
  const parts = column.split('.');
  if (parts.pop() !== 'Id') return null;
  let at: unknown = record;
  for (const p of parts) at = isObj(at) ? at[p] : null;
  const type = isObj(at) && isObj(at.attributes) ? at.attributes.type : null;
  return typeof type === 'string' && type !== 'AggregateResult' && isApiName(type) ? type : null;
}

/** Fields Salesforce keeps up to date itself, shown last. */
export const SYSTEM_FIELDS: readonly string[] = ['CreatedById', 'CreatedDate', 'LastModifiedById', 'LastModifiedDate', 'SystemModstamp', 'LastActivityDate', 'LastViewedDate', 'LastReferencedDate', 'IsDeleted'];
/** Fields shown first, after the name field. */
const KEY_FIELDS: readonly string[] = ['Id', 'RecordTypeId', 'OwnerId'];
/** Fields that name a record when the describe doesn't mark one. */
const NAME_FIELDS: readonly string[] = ['Name', 'Subject', 'CaseNumber', 'DeveloperName', 'MasterLabel', 'Title', 'FullName'];

export interface FieldGroup {
  key: 'key' | 'fields' | 'system';
  label: string;
  fields: FieldInfo[];
}

/** The field that names this object's records, if it has one. */
export function nameFieldOf(fields: readonly FieldInfo[]): FieldInfo | null {
  return fields.find((f) => f.nameField) ?? NAME_FIELDS.map((n) => fields.find((f) => f.name === n)).find((f): f is FieldInfo => !!f) ?? null;
}

/** Fields in the order the viewer shows them: the name and key fields, the rest by label, then system fields. */
export function groupFields(fields: readonly FieldInfo[]): FieldGroup[] {
  const name = nameFieldOf(fields);
  const key = [name, ...KEY_FIELDS.map((n) => fields.find((f) => f.name === n))].filter((f, i, all): f is FieldInfo => !!f && all.indexOf(f) === i);
  const system = SYSTEM_FIELDS.map((n) => fields.find((f) => f.name === n)).filter((f): f is FieldInfo => !!f);
  const taken = new Set([...key, ...system]);
  const order = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const rest = fields.filter((f) => !taken.has(f)).sort((a, b) => order.compare(a.label || a.name, b.label || b.name) || order.compare(a.name, b.name));
  return [
    { key: 'key' as const, label: 'Key fields', fields: key },
    { key: 'fields' as const, label: 'Fields', fields: rest },
    { key: 'system' as const, label: 'System', fields: system },
  ].filter((g) => g.fields.length > 0);
}

/** What to call a record: its name, or its id. */
export function recordTitle(fields: readonly FieldInfo[], record: Record<string, unknown>, id: string): string {
  const f = nameFieldOf(fields);
  const v = f ? record[f.name] : null;
  return typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : id;
}

export const isEmpty = (v: unknown) => v === null || v === undefined || v === '';

/** Salesforce writes time zones as +0000, which some parsers don't read. */
const isoTime = (s: string) => s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');

function pad(n: number, w = 2) {
  return String(n).padStart(w, '0');
}

/** A value's text as the viewer shows it, and the raw value under it when they differ (a picklist label and its API value). */
export function shownValue(f: FieldInfo, v: unknown): { text: string; raw?: string } {
  if (isEmpty(v)) return { text: '' };
  if (typeof v === 'boolean') return { text: v ? 'True' : 'False' };
  if (typeof v === 'number') {
    if (f.type === 'percent') return { text: `${v}%` };
    if (f.type === 'currency') {
      const scale = Math.min(20, Math.max(0, f.scale ?? 2));
      return { text: v.toLocaleString(undefined, { minimumFractionDigits: scale, maximumFractionDigits: Math.max(scale, 20) }), raw: String(v) };
    }
    return { text: String(v) };
  }
  if (typeof v === 'string') {
    if (f.type === 'picklist') {
      const label = f.picklistLabels?.[v];
      return label && label !== v ? { text: label, raw: v } : { text: v };
    }
    if (f.type === 'multipicklist') {
      const parts = v.split(';');
      const labels = parts.map((p) => f.picklistLabels?.[p] ?? p);
      return labels.join(', ') !== parts.join(', ') ? { text: labels.join(', '), raw: v } : { text: parts.join(', ') };
    }
    if (f.type === 'datetime') {
      const d = new Date(isoTime(v));
      if (Number.isFinite(d.getTime())) return { text: d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }), raw: v };
    }
    return { text: v };
  }
  if (isObj(v) && (f.type === 'address' || 'street' in v || 'city' in v)) {
    const line2 = [v.city, v.state, v.postalCode].filter((x) => typeof x === 'string' && x).join(' ');
    return { text: [v.street, line2, v.country].filter((x) => typeof x === 'string' && x).join('\n') };
  }
  if (isObj(v) && typeof v.latitude === 'number' && typeof v.longitude === 'number') return { text: `${v.latitude}, ${v.longitude}` };
  return { text: JSON.stringify(v, null, 2) };
}

/** The text a copy button puts on the clipboard: the value as Salesforce has it. */
export function copyText(v: unknown): string {
  if (isEmpty(v)) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v, null, 2);
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

export type EditKind = 'text' | 'textarea' | 'email' | 'url' | 'phone' | 'number' | 'checkbox' | 'date' | 'datetime' | 'time' | 'picklist' | 'multipicklist' | 'lookup';

const KINDS: Record<string, EditKind> = {
  string: 'text',
  encryptedstring: 'text',
  combobox: 'text',
  textarea: 'textarea',
  email: 'email',
  url: 'url',
  phone: 'phone',
  int: 'number',
  long: 'number',
  double: 'number',
  currency: 'number',
  percent: 'number',
  boolean: 'checkbox',
  date: 'date',
  datetime: 'datetime',
  time: 'time',
  picklist: 'picklist',
  multipicklist: 'multipicklist',
  reference: 'lookup',
};

/** How a field is edited, or null when the viewer can't change it (formulas, system fields, ids, addresses). */
export function editKind(f: FieldInfo): EditKind | null {
  if (!f.updateable || f.calculated) return null;
  return KINDS[f.type] ?? null;
}

/** What an edit box holds: text for most fields, true or false for checkboxes. */
export type Draft = string | boolean;

/** The value a field's edit box starts with. */
export function draftOf(f: FieldInfo, v: unknown): Draft {
  const kind = editKind(f);
  if (kind === 'checkbox') return v === true;
  if (isEmpty(v)) return '';
  if (kind === 'datetime' && typeof v === 'string') {
    const d = new Date(isoTime(v));
    if (!Number.isFinite(d.getTime())) return v;
    const secs = d.getSeconds() ? `:${pad(d.getSeconds())}` : '';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}${secs}`;
  }
  if (kind === 'time' && typeof v === 'string') return v.replace(/(\.\d+)?Z$/, '').replace(/:00$/, '');
  if (typeof v === 'number') return Number.isInteger(v) ? v.toFixed(0) : String(v);
  return String(v);
}

export type Scalar = string | number | boolean | null;
export type Parsed = { ok: true; value: Scalar } | { ok: false; error: string };

const bad = (error: string): Parsed => ({ ok: false, error });

/** Turns what is typed into the value to save, or says what's wrong. Checks types, lengths and decimal places. */
export function parseDraft(f: FieldInfo, draft: Draft): Parsed {
  const kind = editKind(f);
  if (kind === 'checkbox') return { ok: true, value: draft === true };
  const s = typeof draft === 'string' ? draft : String(draft);
  const single = kind !== 'textarea';
  const text = single ? s.trim() : s;
  if (!text.trim()) return f.nillable ? { ok: true, value: null } : bad('This field is required.');
  switch (kind) {
    case 'number': {
      const whole = f.type === 'int' || f.type === 'long';
      if (!(whole ? /^-?\d+$/ : /^-?(\d+\.?\d*|\.\d+)$/).test(text)) return bad(whole ? 'Enter a whole number.' : 'Enter a number, like 1250.50.');
      const [ints, decimals = ''] = text.replace(/^-/, '').split('.');
      const scale = whole ? 0 : (f.scale ?? 0);
      if (!whole && f.scale !== undefined && decimals.length > scale) return bad(scale ? `Use up to ${scale} decimal places.` : 'Use a whole number.');
      const room = (f.precision ?? 0) - scale;
      if (f.precision && room >= 0 && ints.replace(/^0+(?=\d)/, '').length > room) return bad(`Use up to ${room} digits before the decimal point.`);
      const n = Number(text);
      if (!Number.isFinite(n) || (whole && !Number.isSafeInteger(n))) return bad('That number is too big.');
      return { ok: true, value: n };
    }
    case 'date': {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
      const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
      if (!m || !d || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return bad('Enter a date.');
      return { ok: true, value: text };
    }
    case 'datetime': {
      const d = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text) ? new Date(text) : null;
      if (!d || !Number.isFinite(d.getTime())) return bad('Enter a date and time.');
      return { ok: true, value: d.toISOString() };
    }
    case 'time': {
      const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
      if (!m || +m[1] > 23 || +m[2] > 59 || +(m[3] ?? 0) > 59) return bad('Enter a time, like 13:30.');
      return { ok: true, value: `${m[1]}:${m[2]}:${m[3] ?? '00'}.000Z` };
    }
    case 'lookup':
      return isRecordId(text) ? { ok: true, value: text } : bad('Enter a record id: 15 or 18 letters and digits.');
    case 'email':
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return bad('Enter an email address.');
      break;
    case 'picklist':
      if (f.restrictedPicklist && f.picklistValues && !f.picklistValues.includes(text)) return bad('Pick one of the values.');
      break;
    default:
      break;
  }
  if (f.length && text.length > f.length) return bad(`Use up to ${f.length.toLocaleString()} characters. This has ${text.length.toLocaleString()}.`);
  return { ok: true, value: text };
}

/** Whether a new value is what the record already has. */
export function sameValue(f: FieldInfo, before: unknown, after: Scalar): boolean {
  if (isEmpty(before) || isEmpty(after)) return isEmpty(before) && isEmpty(after);
  if (f.type === 'datetime' && typeof before === 'string' && typeof after === 'string') return Date.parse(isoTime(before)) === Date.parse(after);
  if (f.type === 'time' && typeof before === 'string' && typeof after === 'string') return before.replace(/(\.\d+)?Z$/, '') === after.replace(/(\.\d+)?Z$/, '');
  if (f.type === 'reference' && typeof before === 'string' && typeof after === 'string') return sameRecord(before, after);
  if (f.type === 'multipicklist' && typeof before === 'string' && typeof after === 'string') return [...before.split(';')].sort().join(';') === [...after.split(';')].sort().join(';');
  if (typeof before === 'number' && typeof after === 'number') return before === after;
  return before === after;
}

export interface Change {
  field: FieldInfo;
  before: unknown;
  after: Scalar;
}

/** The fields whose edit boxes changed, with their new values, and what's wrong with any that can't be saved. */
export function changesOf(fields: readonly FieldInfo[], record: Record<string, unknown>, drafts: Readonly<Record<string, Draft>>): { changes: Change[]; problems: Record<string, string> } {
  const changes: Change[] = [];
  const problems: Record<string, string> = {};
  for (const f of fields) {
    if (!(f.name in drafts) || !editKind(f)) continue;
    const p = parseDraft(f, drafts[f.name]);
    if (!p.ok) problems[f.name] = p.error;
    else if (!sameValue(f, record[f.name], p.value)) changes.push({ field: f, before: record[f.name], after: p.value });
  }
  return { changes, problems };
}

/** What goes to the core for a save: field → value, and which of them are lookups (ids). */
export function saveRequest(changes: readonly Change[]): { values: Record<string, Scalar>; lookups: string[] } {
  const values: Record<string, Scalar> = {};
  for (const c of changes) values[c.field.name] = c.after;
  return { values, lookups: changes.filter((c) => c.field.type === 'reference').map((c) => c.field.name) };
}

export interface SaveError {
  message: string;
  code: string | null;
  fields: string[];
}

/** Reads what the core returned for a save, whatever its shape. */
export function saveOutcome(result: unknown): { saved: boolean; errors: SaveError[] } {
  const r = isObj(result) ? result : {};
  const errors = Array.isArray(r.errors)
    ? r.errors.filter(isObj).map((e) => ({
        message: typeof e.message === 'string' && e.message ? e.message : 'Salesforce didn’t save the record.',
        code: typeof e.code === 'string' ? e.code : null,
        fields: Array.isArray(e.fields) ? e.fields.filter((x): x is string => typeof x === 'string') : [],
      }))
    : [];
  return { saved: r.saved === true, errors };
}

/** Salesforce's errors placed by field (by API name, ignoring case), and the ones about the whole record. */
export function placeErrors(errors: readonly SaveError[], fields: readonly FieldInfo[]): { byField: Record<string, string[]>; general: string[] } {
  const byField: Record<string, string[]> = {};
  const general: string[] = [];
  for (const e of errors) {
    const names = e.fields.map((n) => fields.find((f) => f.name.toLowerCase() === n.toLowerCase())?.name).filter((n): n is string => !!n);
    if (!names.length) general.push(e.message);
    for (const n of names) byField[n] = [...(byField[n] ?? []), e.message];
  }
  return { byField, general };
}

/** Whether a field shows for the words typed in the filter: in its label, API name or value. */
export function fieldMatches(f: FieldInfo, shown: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return f.label.toLowerCase().includes(q) || f.name.toLowerCase().includes(q) || shown.toLowerCase().includes(q);
}

/** The prefix map from the core, made safe to read. */
export function prefixMap(result: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(result)) return out;
  for (const [k, v] of Object.entries(result)) if (/^[A-Za-z0-9]{3}$/.test(k) && typeof v === 'string' && isApiName(v)) out[k] = v;
  return out;
}
