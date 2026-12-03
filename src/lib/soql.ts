// Reading and writing SOQL for the Query page, and turning `sf data query`
// results into table rows and CSV. No network here; everything is pure.

/** One field of an object, from `sf sobject describe` (trimmed by the Rust core). */
export interface FieldInfo {
  name: string;
  label: string;
  type: string;
  relationshipName?: string | null;
  referenceTo?: string[];
  custom?: boolean;
  /** Active picklist values. */
  picklistValues?: string[];
  /** Picklist labels, only where a label differs from its value. */
  picklistLabels?: Record<string, string>;
  // The rest come from the describe as Salesforce sends it. A missing flag means false.
  length?: number;
  precision?: number;
  scale?: number;
  nillable?: boolean;
  createable?: boolean;
  updateable?: boolean;
  unique?: boolean;
  externalId?: boolean;
  /** A formula or roll-up summary field. */
  calculated?: boolean;
  calculatedFormula?: string;
  /** The field that names a record (Name, Subject, CaseNumber…). */
  nameField?: boolean;
  defaultedOnCreate?: boolean;
  inlineHelpText?: string;
  restrictedPicklist?: boolean;
  dependentPicklist?: boolean;
  /** Deleting the parent deletes this record (master-detail). */
  cascadeDelete?: boolean;
  /** 0 or 1 on master-detail fields. */
  relationshipOrder?: number;
  /** An Auto Number field (type string). */
  autoNumber?: boolean;
  /** Finer type: richtextarea, plaintextarea, personname, imageurl… */
  extraTypeInfo?: string;
  /** The field a dependent picklist depends on. */
  controllerName?: string;
  /** Digits of an integer field. */
  digits?: number;
  /** A plain default, like true for a checkbox that starts checked. */
  defaultValue?: string | number | boolean;
  defaultValueFormula?: string;
  /** The picklist value a new record starts with. */
  picklistDefault?: string;
}

/** A record type, other than the Master one every object has. */
export interface RecordTypeInfo {
  name: string;
  developerName: string;
  recordTypeId?: string;
  active?: boolean;
  /** The default for the person signed in. */
  defaultRecordTypeMapping?: boolean;
}

export interface ChildRelationship {
  relationshipName: string;
  childSObject: string;
  field?: string;
  cascadeDelete?: boolean;
  restrictedDelete?: boolean;
}

export interface ObjectInfo {
  name: string;
  label?: string;
  labelPlural?: string;
  queryable?: boolean;
  custom?: boolean;
  /** The first three characters of its record ids, like 001 for Account. */
  keyPrefix?: string;
  createable?: boolean;
  updateable?: boolean;
  deletable?: boolean;
  fields: FieldInfo[];
  childRelationships?: ChildRelationship[];
  customSetting?: boolean;
  recordTypeInfos?: RecordTypeInfo[];
}

/** What `sf data query --json` returns. */
export interface QueryResult {
  records: Record<string, unknown>[];
  totalSize: number;
  done: boolean;
}

export type Cell = string | number | boolean | null;

/** Common Tooling API objects. sf can't list them, so the Query page offers these and lets people type others. */
export const TOOLING_OBJECTS: readonly string[] = [
  'ApexClass',
  'ApexCodeCoverage',
  'ApexCodeCoverageAggregate',
  'ApexComponent',
  'ApexLog',
  'ApexOrgWideCoverage',
  'ApexPage',
  'ApexTestQueueItem',
  'ApexTestResult',
  'ApexTestRunResult',
  'ApexTestSuite',
  'ApexTrigger',
  'AuraDefinition',
  'AuraDefinitionBundle',
  'BusinessProcess',
  'CompactLayout',
  'CustomApplication',
  'CustomField',
  'CustomObject',
  'CustomPermission',
  'CustomTab',
  'DebugLevel',
  'EmailTemplate',
  'EntityDefinition',
  'EntityParticle',
  'ExternalString',
  'FieldDefinition',
  'FieldSet',
  'FlexiPage',
  'Flow',
  'FlowDefinition',
  'GlobalValueSet',
  'InstalledSubscriberPackage',
  'Layout',
  'LightningComponentBundle',
  'LightningComponentResource',
  'Package2',
  'Package2Version',
  'PermissionSet',
  'Profile',
  'QuickActionDefinition',
  'RecordType',
  'RemoteProxy',
  'SourceMember',
  'StandardValueSet',
  'StaticResource',
  'TraceFlag',
  'User',
  'ValidationRule',
  'WebLink',
  'WorkflowAlert',
  'WorkflowFieldUpdate',
  'WorkflowRule',
];

/** A valid object API name, matching the Rust check. */
export function isApiName(n: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(n);
}

/**
 * Where the // comments are, outside quoted values: from the two slashes to the
 * end of the line. Salesforce has no comments in SOQL, so sfDesk takes them out
 * before a query runs (here and in the Rust core's check_soql).
 */
export function soqlComments(q: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < q.length; i++) {
    const c = q[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === "'") quoted = false;
    } else if (c === "'") quoted = true;
    else if (c === '/' && q[i + 1] === '/') {
      const eol = q.indexOf('\n', i);
      const to = eol < 0 ? q.length : eol;
      out.push({ from: i, to });
      i = to;
    }
  }
  return out;
}

/** The query with its // comments turned into spaces, so every other character keeps its place. */
export function blankComments(q: string, comments = soqlComments(q)): string {
  let out = '';
  let pos = 0;
  for (const c of comments) {
    out += q.slice(pos, c.from) + ' '.repeat(c.to - c.from);
    pos = c.to;
  }
  return out + q.slice(pos);
}

/**
 * The query on one line, as the Rust core sends it: // comments go, and line
 * breaks and runs of spaces outside quoted values become one space.
 */
export function oneLine(q: string): string {
  let out = '';
  let quoted = false;
  let escaped = false;
  let space = false;
  for (const c of blankComments(q.trim())) {
    const control = /[\u0000-\u001f\u007f-\u009f]/.test(c);
    if (quoted) {
      out += control ? ' ' : c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === "'") quoted = false;
    } else if (/\s/.test(c) || control) {
      space = true;
    } else {
      if (space && out) out += ' ';
      space = false;
      if (c === "'") quoted = true;
      out += c;
    }
  }
  return out;
}

/** Why a query can't run, or null. Matches the Rust check. */
export function soqlProblem(q: string): string | null {
  const line = oneLine(q);
  if (!line) return 'Type a query first.';
  if (line.length > 100_000) return 'That query is too long. Salesforce allows up to 100,000 characters.';
  if (!/^select /i.test(line)) return 'Start the query with SELECT. The Query page only reads data.';
  return null;
}

/** Splits on commas that are not inside parentheses or quotes. */
export function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let cur = '';
  for (const c of s) {
    if (quoted) {
      cur += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === "'") quoted = false;
      continue;
    }
    if (c === "'") quoted = true;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export interface ParsedSelect {
  /** The SELECT list, split at top-level commas. */
  fields: string[];
  /** The object after the top-level FROM. */
  object: string;
  /** Everything after the object name (WHERE, ORDER BY, LIMIT…), including its leading space. */
  rest: string;
  /** The space or line break before FROM, kept when the field list is rewritten. */
  gap: string;
  /** // comments in the SELECT list, like a field commented out. They stay when the list is rewritten. */
  comments: string[];
  /** Comment lines before SELECT, with a line break after them, or ''. */
  before: string;
}

/** Reads the SELECT list and FROM object of a query, or null if it doesn't look like one. */
export function parseSelect(query: string): ParsedSelect | null {
  // Comments are read as spaces, so a field or FROM in one doesn't count.
  const marks = soqlComments(query);
  const q = blankComments(query, marks);
  const m = /^\s*select\s/i.exec(q);
  if (!m) return null;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = m[0].length; i < q.length; i++) {
    const c = q[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === "'") quoted = false;
      continue;
    }
    if (c === "'") quoted = true;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /\s/.test(q[i - 1] ?? '') && /^from\s/i.test(q.slice(i, i + 5))) {
      const list = q.slice(m[0].length, i);
      const after = /^from\s+([A-Za-z][A-Za-z0-9_]*)/i.exec(q.slice(i));
      if (!after) return null;
      const head = m[0].length - 'select '.length;
      const comments = marks.filter((c) => c.from > head && c.from < i).map((c) => query.slice(c.from, c.to));
      const gap = /\s*$/.exec(query.slice(m[0].length, i))?.[0] || ' ';
      return {
        fields: splitTopLevel(list),
        object: after[1],
        rest: query.slice(i + after[0].length),
        // After a comment, FROM must start a new line or the comment would hide it.
        gap: comments.length && !gap.includes('\n') ? '\n' : gap,
        comments,
        before: marks.some((c) => c.from < head) ? `${query.slice(0, head).trim()}\n` : '',
      };
    }
  }
  return null;
}

/** The query with a new SELECT list, keeping its FROM object and everything after it. */
export function withFields(q: string, fields: string[]): string {
  const p = parseSelect(q);
  if (!p || !fields.length) return q;
  return `${p.before}SELECT ${fields.join(', ')}${p.comments.map((c) => `\n${c}`).join('')}${p.gap}FROM ${p.object}${p.rest}`;
}

/** The plain field names in a query's SELECT list for this object, lower-cased. */
export function selectedFields(q: string, object: string): Set<string> {
  const p = parseSelect(q);
  if (!p || p.object.toLowerCase() !== object.toLowerCase()) return new Set();
  return new Set(p.fields.filter((f) => /^[A-Za-z][A-Za-z0-9_.]*$/.test(f)).map((f) => f.toLowerCase()));
}

/** Adds or removes one field from the SELECT list. Removing the last field leaves Id. */
export function toggleField(q: string, object: string, field: string): string {
  const p = parseSelect(q);
  if (!p || p.object.toLowerCase() !== object.toLowerCase()) return starterQuery(object, ['Id', field]);
  const has = p.fields.some((f) => f.toLowerCase() === field.toLowerCase());
  const next = has ? p.fields.filter((f) => f.toLowerCase() !== field.toLowerCase()) : [...p.fields, field];
  return withFields(q, next.length ? next : ['Id']);
}

/** Field names to start a new query with: Id plus the object's name field, if it has one. */
export function starterFields(info: ObjectInfo | null): string[] {
  const names = new Set(info?.fields.map((f) => f.name) ?? []);
  const nameField = ['Name', 'DeveloperName', 'MasterLabel', 'Subject', 'CaseNumber', 'Title'].find((n) => names.has(n));
  return nameField ? ['Id', nameField] : ['Id'];
}

export function starterQuery(object: string, fields: string[] = ['Id']): string {
  const list = [...new Set(fields)];
  return `SELECT ${list.join(', ')}\nFROM ${object}\nLIMIT 100`;
}

/** Fields in the order the field list shows them: Id first, then by API name. */
export function sortFields(fields: FieldInfo[]): FieldInfo[] {
  return [...fields].sort((a, b) => (a.name === 'Id' ? -1 : b.name === 'Id' ? 1 : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A subquery's results inside a record. */
function isChildResult(v: unknown): v is { totalSize?: number; records: unknown[] } {
  return isPlainObject(v) && Array.isArray(v.records);
}

/** A related record, such as Owner in Owner.Name. Salesforce marks these with `attributes`. */
function isRelated(v: unknown): v is Record<string, unknown> {
  return isPlainObject(v) && isPlainObject(v.attributes);
}

/**
 * Turns query records into table columns and rows. Related records become
 * dotted columns (Owner.Name), subqueries show how many child records they
 * returned, and other structured values (addresses, Tooling metadata) show as JSON.
 */
export function flattenRecords(records: Record<string, unknown>[]): { columns: string[]; rows: Cell[][] } {
  const columns: string[] = [];
  const known = new Set<string>();
  const addColumn = (name: string) => {
    if (known.has(name)) return;
    known.add(name);
    // Keep Owner.Name next to Owner.Email (and Owner.Manager.Name after them) even if a later record brings it in.
    for (let dot = name.lastIndexOf('.'); dot > 0; dot = name.lastIndexOf('.', dot - 1)) {
      const parent = name.slice(0, dot);
      let at = -1;
      columns.forEach((c, i) => {
        if (c === parent || c.startsWith(`${parent}.`)) at = i;
      });
      if (at >= 0) {
        columns.splice(at + 1, 0, name);
        return;
      }
    }
    columns.push(name);
  };

  const flat = records.map((rec) => {
    const out: Record<string, Cell> = {};
    const walk = (obj: Record<string, unknown>, prefix: string) => {
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'attributes') continue;
        const key = prefix + k;
        if (isChildResult(v)) {
          addColumn(key);
          const n = typeof v.totalSize === 'number' ? v.totalSize : v.records.length;
          out[key] = n === 1 ? '1 record' : `${n} records`;
        } else if (isRelated(v)) {
          walk(v, `${key}.`);
        } else if (v === null || v === undefined) {
          addColumn(key);
          out[key] = null;
        } else if (typeof v === 'object') {
          addColumn(key);
          out[key] = JSON.stringify(v);
        } else {
          addColumn(key);
          out[key] = v as Cell;
        }
      }
    };
    walk(rec, '');
    return out;
  });

  // A related record that is empty in some rows gives a bare "Owner" column next to "Owner.Name". Drop it.
  const keep = columns.filter((c) => !(columns.some((o) => o.startsWith(`${c}.`)) && flat.every((r) => r[c] === null || r[c] === undefined)));
  return { columns: keep, rows: flat.map((r) => keep.map((c) => (r[c] === undefined ? null : r[c]))) };
}

export function cellText(v: Cell): string {
  if (v === null) return '';
  return String(v);
}

/** One collator for every sort: the same order as localeCompare with these options, about 20 times faster on big results. */
let textOrder: Intl.Collator | null = null;

/** Sorts rows by one column: numbers as numbers, text ignoring case, empty cells last. */
export function sortRows(rows: Cell[][], col: number, dir: 'asc' | 'desc'): Cell[][] {
  const sign = dir === 'asc' ? 1 : -1;
  const order = (textOrder ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }));
  return [...rows].sort((ra, rb) => {
    const a = ra[col];
    const b = rb[col];
    if (a === null || a === '') return b === null || b === '' ? 0 : 1;
    if (b === null || b === '') return -1;
    if (typeof a === 'number' && typeof b === 'number') return (a - b) * sign;
    return order.compare(String(a), String(b)) * sign;
  });
}

function csvField(v: Cell): string {
  const s = cellText(v);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV with a header row and CRLF line ends, as spreadsheets expect. */
export function toCsv(columns: string[], rows: Cell[][]): string {
  return [columns.map(csvField).join(','), ...rows.map((r) => r.map(csvField).join(','))].join('\r\n') + '\r\n';
}

/** A field for tab-separated text, quoted the way Excel quotes when it holds a tab, a line break or a quote. */
function tsvField(v: Cell): string {
  const s = cellText(v);
  return /[\t\r\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Tab-separated rows with a header: what Excel itself puts on the clipboard, so a paste fills cells. */
export function toTsv(columns: string[], rows: Cell[][]): string {
  return [columns.map(tsvField).join('\t'), ...rows.map((r) => r.map(tsvField).join('\t'))].join('\r\n') + '\r\n';
}

/** One entry in the recent queries list. */
export interface RecentQuery {
  query: string;
  tooling: boolean;
  allRows: boolean;
  at: number;
  rows: number | null;
}

/** Puts a query at the top of the recent list, without duplicates, keeping 20. */
export function addRecent(list: RecentQuery[], entry: RecentQuery): RecentQuery[] {
  const key = (r: RecentQuery) => `${r.tooling ? 't' : 'd'}:${oneLine(r.query)}`;
  return [entry, ...list.filter((r) => key(r) !== key(entry))].slice(0, 20);
}

/** A file name for saved results: the object and the time, like "Account 2026-11-30 14.05". */
export function resultName(object: string | null, at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${object ?? 'query'} ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}.${p(at.getMinutes())}`;
}
