// The Import & Export page: which fields a file's columns can go to, matching
// columns to fields by name, what stops a load, the plan the core checks the rows
// against, and the query an export runs. No network here; the core reads the file
// and runs sf (src-tauri/src/dataio.rs).

import type { FieldInfo, ObjectInfo } from './soql';

export type Operation = 'insert' | 'update' | 'upsert' | 'delete';

export const OPERATIONS: { key: Operation; label: string; does: string }[] = [
  { key: 'insert', label: 'Insert', does: 'Adds a new record for each row.' },
  { key: 'update', label: 'Update', does: 'Changes the records the Id column names.' },
  { key: 'upsert', label: 'Upsert', does: 'Changes the records it finds by an external ID or Id, and adds the rest.' },
  { key: 'delete', label: 'Delete', does: 'Deletes the records the Id column names. They go to the Recycle Bin.' },
];

/** A file the core opened: its columns, a few values from each, and the first rows. */
export interface FileInfo {
  name: string;
  path: string;
  excel: boolean;
  sheets: string[];
  sheet: string | null;
  columns: string[];
  rows: number;
  examples: string[][];
  preview: string[][];
  notes: string[];
}

/** Where one column goes: a field, and for a lookup found by an external ID, that field on the related object. */
export interface ColumnMap {
  field: string | null;
  via: string | null;
}

/** One column as the core checks it (dataio.rs `Target`). */
export interface PlanTarget {
  column: number;
  name: string;
  label: string;
  type: string;
  length: number;
  precision: number;
  scale: number;
  required: boolean;
  nillable: boolean;
  values: string[] | null;
  key: boolean;
}

export type DateOrder = 'auto' | 'mdy' | 'dmy';

export interface Plan {
  object: string;
  operation: Operation | 'hardDelete';
  externalId: string | null;
  fields: PlanTarget[];
  clearBlanks: boolean;
  dates: DateOrder;
  dayFirst: boolean;
  /** The computer writes one and a half as 1,5: the decimal point for columns whose values don't show theirs. */
  decimalComma: boolean;
}

export interface Problem {
  field: string;
  message: string;
  count: number;
  /** Row numbers in the file: lines of a CSV file, rows of a sheet. */
  rows: number[];
}

export interface CheckResult {
  /** Names this check's upload: a load or a save of its set-aside rows asks for exactly this one. */
  id: number;
  rows: number;
  ready: number;
  setAside: number;
  problems: Problem[];
}

export type JobState = 'Open' | 'UploadComplete' | 'InProgress' | 'JobComplete' | 'Failed' | 'Aborted';

export interface JobInfo {
  id: string;
  state: JobState;
  operation?: string;
  object?: string;
  processed: number;
  failed: number;
  errorMessage?: string | null;
}

export interface ImportResults {
  processed: number;
  successful: number;
  failed: number;
  unprocessed: number;
  errors: { message: string; count: number }[];
  failures: { columns: string[]; rows: string[][]; total: number };
  hasSuccess: boolean;
}

export type ExportFormat = 'csv' | 'xlsx' | 'json';

export interface ExportInput {
  target: string;
  query: string;
  format: ExportFormat;
  allRows: boolean;
  name: string;
  numbers: string[];
  booleans: string[];
}

export interface ExportSaved {
  file: string | null;
  records: number;
  csvInstead?: boolean;
}

export type SaveWhich = 'setAside' | 'failed' | 'success' | 'unprocessed';

export const jobDone = (state: string) => state === 'JobComplete' || state === 'Failed' || state === 'Aborted';

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

/** Types the Bulk API can't load or export: compound fields and files. */
const NO_BULK = new Set(['address', 'location', 'base64', 'complexvalue', 'anyType', 'json']);

const isId = (f: FieldInfo) => f.name === 'Id';

/** The fields a column can go to for this operation. */
export function targetFields(info: ObjectInfo, op: Operation): FieldInfo[] {
  return info.fields.filter((f) => {
    if (NO_BULK.has(f.type)) return false;
    if (op === 'delete') return isId(f);
    if (isId(f)) return op !== 'insert';
    if (op === 'insert') return !!f.createable;
    if (op === 'update') return !!f.updateable;
    return !!(f.createable || f.updateable);
  });
}

/** Why a field of the object can't take a column. */
export function whyNotTarget(f: FieldInfo, op: Operation, objectLabel: string): string {
  if (op === 'delete') return 'Deleting finds records by Id only.';
  if (isId(f)) return 'Inserting makes new records, and Salesforce gives them their Ids.';
  if (NO_BULK.has(f.type)) return f.type === 'address' ? 'Map its parts instead, like Billing Street and Billing City.' : 'The Bulk API can’t load this kind of field.';
  if (f.calculated) return 'It’s a formula or roll-up field, so Salesforce works it out.';
  if (f.autoNumber) return 'It’s an auto-number field, so Salesforce numbers it.';
  if (op === 'update' && f.createable) return `It can be set only when the ${objectLabel.toLowerCase()} is created.`;
  return 'Salesforce sets this field.';
}

/** Required when inserting: can't be empty, has no default, and isn't a checkbox (which is always set). */
export function requiredOnInsert(f: FieldInfo): boolean {
  return !!f.createable && !f.nillable && !f.defaultedOnCreate && f.type !== 'boolean' && !isId(f);
}

/** The fields an upsert can match records by: Id and the external ID fields. */
export function matchFields(info: ObjectInfo): FieldInfo[] {
  return info.fields.filter((f) => isId(f) || (f.externalId && !NO_BULK.has(f.type)));
}

/** External ID fields of a related object, which a lookup column can find records by. */
export function lookupKeys(related: ObjectInfo): FieldInfo[] {
  return related.fields.filter((f) => f.externalId && !NO_BULK.has(f.type));
}

/** The object a lookup field points to, when it points to just one. */
export function lookupTarget(f: FieldInfo): string | null {
  return f.type === 'reference' && f.relationshipName && f.referenceTo?.length === 1 ? f.referenceTo[0] : null;
}

/** A field as the menus show it: its label, with its API name when the two differ by more than spaces. */
export function fieldText(f: FieldInfo): string {
  if (!f.label) return f.name;
  return squash(f.label) !== squash(f.name) ? `${f.label} (${f.name})` : f.label;
}

// ---------------------------------------------------------------------------
// Matching columns to fields
// ---------------------------------------------------------------------------

/** For comparing names: lower case, letters and digits only, without __c. */
function squash(s: string): string {
  return s
    .toLowerCase()
    .replace(/__c$/, '')
    .replace(/[^a-z0-9]/g, '');
}

export interface AutoMap {
  map: ColumnMap[];
  /** Why a column was left out, for the ones that look like fields. */
  notes: (string | null)[];
}

/**
 * Matches each column to a field: the API name first, then the label, ignoring
 * case, spaces and underscores. A column like Account.ERP_Id__c goes to the
 * Account lookup, found by ERP_Id__c (checked once the related object is
 * described); Account.Id goes to the lookup itself. Each field takes one column.
 */
export function autoMap(columns: readonly string[], info: ObjectInfo, op: Operation): AutoMap {
  const targets = targetFields(info, op);
  const label = info.label ?? info.name;
  const used = new Set<string>();
  const map: ColumnMap[] = [];
  const notes: (string | null)[] = [];
  const lower = (s: string) => s.toLowerCase();
  for (const raw of columns) {
    const col = raw.trim();
    let found: ColumnMap = { field: null, via: null };
    let note: string | null = null;
    const dot = col.indexOf('.');
    if (dot > 0) {
      const rel = col.slice(0, dot);
      const key = col.slice(dot + 1);
      const lookup = info.fields.find((f) => f.relationshipName && lower(f.relationshipName) === lower(rel));
      if (!lookup) note = `${info.name} has no ${rel} relationship.`;
      else if (!targets.includes(lookup)) note = whyNotTarget(lookup, op, label);
      else if (!lookupTarget(lookup)) note = `${lookup.label} can point to more than one kind of record, so it needs record Ids.`;
      else if (lower(key) === 'id') found = { field: lookup.name, via: null };
      else found = { field: lookup.name, via: key };
    } else {
      const exact = info.fields.find((f) => lower(f.name) === lower(col));
      const named = exact ?? info.fields.find((f) => squash(f.name) === squash(col) || squash(f.label) === squash(col));
      if (named && targets.includes(named)) found = { field: named.name, via: null };
      else if (named) note = whyNotTarget(named, op, label);
    }
    if (found.field && used.has(found.field)) {
      note = 'Another column already goes to this field.';
      found = { field: null, via: null };
    }
    if (found.field) used.add(found.field);
    map.push(found);
    notes.push(found.field ? null : note);
  }
  return { map, notes };
}

/** After the related object is described: whether a lookup column's external ID is one, and if not, why. */
export function viaProblem(via: string, related: ObjectInfo): string | null {
  const f = related.fields.find((x) => x.name.toLowerCase() === via.toLowerCase());
  const label = related.label ?? related.name;
  if (!f) return `${label} has no ${via} field.`;
  if (!f.externalId) return `Salesforce finds the related ${label.toLowerCase()} by its Id or an external ID field, and ${f.label} isn’t one.`;
  return null;
}

/** Names in a sentence: "A", "A and B", "A, B and C". */
export function listText(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What stops the load before any row is checked. */
export function mapProblems(info: ObjectInfo, map: readonly ColumnMap[], op: Operation, matchBy: string | null): string[] {
  const out: string[] = [];
  const mapped = map.filter((m) => m.field);
  const has = (name: string) => mapped.some((m) => m.field === name && !m.via) || (name !== 'Id' && mapped.some((m) => m.field === name));
  const byName = (name: string) => info.fields.find((f) => f.name === name);
  const label = (name: string) => byName(name)?.label ?? name;
  if (!mapped.length) return ['Map at least one column to a field.'];
  const twice = [...new Set(mapped.map((m) => m.field as string))].filter((f) => mapped.filter((m) => m.field === f).length > 1);
  if (twice.length) out.push(`${listText(twice.map(label))} ${twice.length === 1 ? 'has' : 'have'} more than one column. Pick one for each.`);
  if ((op === 'update' || op === 'delete') && !has('Id')) out.push(`Map a column to Id: ${op === 'update' ? 'updating' : 'deleting'} finds each record by its Id.`);
  if (op === 'upsert' && matchBy && !has(matchBy)) out.push(`Map a column to ${label(matchBy)}: upsert matches records by it.`);
  if (op === 'insert') {
    const missing = targetFields(info, op).filter((f) => requiredOnInsert(f) && !has(f.name));
    if (missing.length) out.push(`${listText(missing.map((f) => f.label))} ${missing.length === 1 ? 'is' : 'are'} required. Map a column to ${missing.length === 1 ? 'it' : 'each'}.`);
  }
  return out;
}

/** The plan the core checks every row against. `related` holds the described objects lookups point to. */
export function buildPlan(opts: {
  info: ObjectInfo;
  map: readonly ColumnMap[];
  op: Operation;
  hardDelete: boolean;
  matchBy: string | null;
  related: (object: string) => ObjectInfo | null;
  clearBlanks: boolean;
  dates: DateOrder;
  dayFirst: boolean;
  decimalComma: boolean;
}): Plan {
  const { info, op } = opts;
  const fields: PlanTarget[] = [];
  opts.map.forEach((m, column) => {
    const f = m.field ? info.fields.find((x) => x.name === m.field) : undefined;
    if (!f) return;
    const target = m.via ? lookupTarget(f) : null;
    const key = m.via && target ? opts.related(target)?.fields.find((x) => x.name.toLowerCase() === m.via!.toLowerCase()) : undefined;
    fields.push({
      column,
      name: m.via ? `${f.relationshipName}.${key?.name ?? m.via}` : f.name,
      label: m.via ? `${f.label} (${key?.label ?? m.via})` : f.label,
      type: m.via ? 'string' : f.type,
      length: (m.via ? key?.length : f.length) ?? 0,
      precision: m.via ? 0 : (f.precision ?? 0),
      scale: m.via ? 0 : (f.scale ?? 0),
      required: op === 'insert' && requiredOnInsert(f),
      nillable: !!f.nillable,
      values: !m.via && f.restrictedPicklist && f.picklistValues?.length ? f.picklistValues : null,
      key: !m.via && (((op === 'update' || op === 'delete') && isId(f)) || (op === 'upsert' && f.name === opts.matchBy)),
    });
  });
  return {
    object: info.name,
    operation: op === 'delete' && opts.hardDelete ? 'hardDelete' : op,
    externalId: op === 'upsert' ? opts.matchBy : null,
    fields,
    clearBlanks: (op === 'update' || op === 'upsert') && opts.clearBlanks,
    dates: opts.dates,
    dayFirst: opts.dayFirst,
    decimalComma: opts.decimalComma,
  };
}

/** Whether this computer writes one and a half as 1,5, from its language settings. */
export function decimalCommaHere(locale?: string): boolean {
  try {
    return new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value === ',';
  } catch {
    return false;
  }
}

/** Whether this computer writes dates day first (30/11/2026), from its language settings. */
export function dayFirstHere(locale?: string): boolean {
  try {
    const parts = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date(2026, 10, 30));
    const kinds = parts.filter((p) => p.type === 'day' || p.type === 'month').map((p) => p.type);
    return kinds[0] === 'day';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const count = (n: number) => n.toLocaleString();

/** "1 Opportunity", "3 Opportunities", from the object's labels. */
export function recordsText(n: number, info: Pick<ObjectInfo, 'name' | 'label' | 'labelPlural'> | null): string {
  if (!info) return `${count(n)} ${n === 1 ? 'record' : 'records'}`;
  const one = info.label ?? info.name;
  const many = info.labelPlural ?? `${one} records`;
  return `${count(n)} ${n === 1 ? one : many}`;
}

/** "Amount isn't a number in row 4" or "… in 12 rows (4, 9, 12, 20, 31 …)". */
export function problemText(p: Problem, excel: boolean): string {
  const what = excel ? 'row' : 'line';
  if (p.count === 1) return `${p.field} ${p.message} on ${what} ${p.rows[0]}`;
  const listed = p.rows.map((r) => r.toLocaleString()).join(', ');
  return `${p.field} ${p.message} on ${count(p.count)} ${what}s (${listed}${p.count > p.rows.length ? ', …' : ''})`;
}

/** The button that starts a load. */
export function runText(op: Operation, n: number, info: ObjectInfo | null, hard: boolean): string {
  const verb = op === 'delete' && hard ? 'Delete for good' : OPERATIONS.find((o) => o.key === op)?.label ?? 'Load';
  return `${verb} ${recordsText(n, info)}`;
}

export function jobStateText(job: JobInfo): string {
  switch (job.state) {
    case 'Open':
    case 'UploadComplete':
      return 'Waiting for Salesforce to start…';
    case 'InProgress':
      return 'Salesforce is saving the records…';
    case 'JobComplete':
      return 'Done';
    case 'Failed':
      return 'Salesforce stopped the job';
    case 'Aborted':
      return 'Stopped';
    default:
      return job.state;
  }
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** Fields a Bulk API query can return. */
export function exportFields(info: ObjectInfo): FieldInfo[] {
  return info.fields.filter((f) => !NO_BULK.has(f.type));
}

const NUMBER_TYPES = new Set(['int', 'long', 'double', 'currency', 'percent']);

/** The query for the picked fields, in the object's order, with an optional filter. */
export function exportQuery(info: ObjectInfo, picked: ReadonlySet<string>, where: string): string {
  const names = exportFields(info)
    .filter((f) => picked.has(f.name))
    .map((f) => f.name);
  const filter = where.trim().replace(/^where\s+/i, '');
  return `SELECT ${names.join(', ')} FROM ${info.name}${filter ? ` WHERE ${filter}` : ''}`;
}

/** Columns a workbook writes as numbers and as TRUE/FALSE: the object's own fields of those types. */
export function exportTypes(info: ObjectInfo | null, columns: readonly string[]): { numbers: string[]; booleans: string[] } {
  const numbers: string[] = [];
  const booleans: string[] = [];
  for (const c of columns) {
    const f = info?.fields.find((x) => x.name.toLowerCase() === c.toLowerCase());
    if (!f) continue;
    if (NUMBER_TYPES.has(f.type)) numbers.push(c);
    else if (f.type === 'boolean') booleans.push(c);
  }
  return { numbers, booleans };
}

/** A file name for an export: the object and today's date. */
export function exportName(object: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${object} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** What the Bulk API can't run, said before it's sent. Null when the query looks fine. */
export function exportQueryProblem(query: string): string | null {
  const q = query.trim();
  if (!q) return 'Type a query first.';
  if (!/^select\s/i.test(q)) return 'Start the query with SELECT.';
  // Outside quoted text: subqueries, aggregates, OFFSET and TYPEOF aren't supported.
  const bare = q.replace(/'(?:[^'\\]|\\.)*'/g, "''");
  if (/\(\s*select\s/i.test(bare)) return 'The Bulk API can’t export related lists (a SELECT inside the query). Export each object on its own.';
  if (/\b(count|sum|avg|min|max|count_distinct)\s*\(/i.test(bare) || /\bgroup\s+by\b/i.test(bare)) return 'The Bulk API can’t export totals (COUNT, SUM, GROUP BY…). Run that on the Query page.';
  if (/\boffset\b/i.test(bare)) return 'The Bulk API doesn’t support OFFSET.';
  if (/\btypeof\b/i.test(bare)) return 'The Bulk API doesn’t support TYPEOF.';
  return null;
}
