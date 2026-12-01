// Query results as JSON, and which results can be deleted. No network here;
// everything is pure.

import { cellText, isApiName, oneLine, type Cell } from './soql';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A subquery's results inside a record: `{ totalSize, done, records }`. */
function isChildResult(v: Record<string, unknown>): v is { records: unknown[] } {
  return Array.isArray(v.records) && (typeof v.totalSize === 'number' || typeof v.done === 'boolean');
}

/** One value of a record, made plain: no `attributes`, subqueries as arrays of records. */
function plainValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (Array.isArray(v)) return v.map(plainValue);
  if (!isPlainObject(v)) return v;
  if (isChildResult(v)) return v.records.map(plainValue);
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    // Salesforce marks each record with { type, url }. Other objects keep a key named attributes.
    if (k === 'attributes' && isPlainObject(x)) continue;
    out[k] = plainValue(x);
  }
  return out;
}

/**
 * Query records as plain JSON values, in the order the query selected the fields:
 * related records nested (`{"Owner": {"Name": "Ana"}}`), subqueries as arrays of
 * their records, Salesforce's `attributes` left out, and numbers, booleans and
 * nulls kept as they are.
 */
export function recordsJson(records: readonly unknown[]): unknown[] {
  return records.map(plainValue);
}

/**
 * Table rows as JSON records, for results kept only as a table. Dotted columns
 * become nested objects: `Owner.Name` → `{"Owner": {"Name": …}}`.
 */
export function rowsJson(columns: readonly string[], rows: readonly Cell[][]): Record<string, unknown>[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    columns.forEach((col, ci) => {
      const value = row[ci] ?? null;
      const parts = col.split('.');
      let at = out;
      for (let i = 0; i < parts.length - 1; i++) {
        const next = at[parts[i]];
        if (next === undefined || next === null) {
          const made: Record<string, unknown> = {};
          at[parts[i]] = made;
          at = made;
        } else if (isPlainObject(next)) {
          at = next;
        } else {
          // A value already sits where an object would go: keep the rest of the name as one key.
          at[parts.slice(i).join('.')] = value;
          return;
        }
      }
      const last = parts[parts.length - 1];
      // An empty related record (Owner: null) next to Owner.Name keeps the fields it has.
      if (!(last in at) || !isPlainObject(at[last])) at[last] = value;
    });
    return out;
  });
}

/** JSON text as people read it: two-space indents and a final line break. */
export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** A Salesforce record id: 15 or 18 letters and digits. Matches the Rust check. */
export function isRecordId(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(v) && !v.startsWith('000');
}

/** Most records one delete takes. Matches the Rust core. */
export const MAX_DELETE = 10_000;

export type Deletable =
  | { ok: true; object: string; idCol: number }
  /** `hint` says how to make the result deletable, when the person can do something about it. */
  | { ok: false; hint: string | null };

const typeOf = (r: unknown): string | null => {
  const a = isPlainObject(r) ? r.attributes : null;
  return isPlainObject(a) && typeof a.type === 'string' ? a.type : null;
};

/**
 * Whether the records in a result can be deleted: they must be Data API records of
 * one object, with that object's Id among the columns. Aggregate results (COUNT,
 * GROUP BY) are not records. Tooling API results are metadata, which the Query page
 * doesn't delete.
 */
export function deletable(r: { columns: readonly string[]; rows: readonly Cell[][]; records: readonly unknown[]; tooling: boolean; query: string; object: string | null }): Deletable {
  if (!r.rows.length || !r.columns.length) return { ok: false, hint: null };
  if (r.tooling) return { ok: false, hint: 'Tooling API results can’t be deleted here' };
  const types = new Set(r.records.map(typeOf));
  const line = oneLine(r.query);
  if (types.has('AggregateResult') || /\bgroup\s+by\b/i.test(line) || /^select\s+count\(\s*\)/i.test(line)) return { ok: false, hint: null };
  const typed = [...types].filter((x): x is string => x !== null);
  if (typed.length > 1) return { ok: false, hint: null };
  const object = typed[0] ?? r.object;
  if (!object || !isApiName(object)) return { ok: false, hint: null };
  if (/__(mdt|b|e)$/i.test(object)) return { ok: false, hint: `${object} records can’t be deleted here` };
  const idCol = r.columns.findIndex((c) => c.toLowerCase() === 'id');
  if (idCol < 0) return { ok: false, hint: 'Add Id to the query to delete records' };
  if (!r.rows.some((row) => isRecordId(row[idCol]))) return { ok: false, hint: null };
  return { ok: true, object, idCol };
}

/** The record id in one row, or null. */
export const rowId = (row: readonly Cell[], idCol: number): string | null => {
  const v = row[idCol];
  return isRecordId(v) ? v : null;
};

/** The picked ids that are still in the result, in the result's order, without repeats. */
export function pickedIds(rows: readonly Cell[][], idCol: number, picked: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = rowId(row, idCol);
    if (id && picked.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** The keys from `from` to `to` (either order) of the drawn rows, for Shift-click. Rows without a key are skipped. */
export function keyRange(drawn: readonly (string | null)[], from: number, to: number): string[] {
  const [a, b] = from <= to ? [from, to] : [to, from];
  return drawn.slice(Math.max(0, a), b + 1).filter((x): x is string => x !== null);
}

/**
 * A short name for a record in the confirm dialog: the first text column that looks
 * like a name, else the id.
 */
export function labelColumn(columns: readonly string[]): number {
  const names = ['Name', 'Subject', 'CaseNumber', 'Title', 'DeveloperName', 'MasterLabel', 'Email', 'Username'];
  for (const n of names) {
    const i = columns.findIndex((c) => c.toLowerCase() === n.toLowerCase());
    if (i >= 0) return i;
  }
  return -1;
}

export function recordLabel(row: readonly Cell[], idCol: number, nameCol: number): string {
  const name = nameCol >= 0 ? cellText(row[nameCol] ?? null).trim() : '';
  return name || cellText(row[idCol] ?? null);
}

/** Removes the rows (and their raw records) whose id is in `gone`. Rows and records line up one to one. */
export function withoutIds<R>(rows: readonly Cell[][], records: readonly R[], idCol: number, gone: ReadonlySet<string>): { rows: Cell[][]; records: R[] } {
  const keepRows: Cell[][] = [];
  const keepRecords: R[] = [];
  rows.forEach((row, i) => {
    const id = rowId(row, idCol);
    if (id && gone.has(id)) return;
    keepRows.push(row);
    if (i < records.length) keepRecords.push(records[i]);
  });
  return { rows: keepRows, records: keepRecords };
}

export interface DeleteOutcome {
  deleted: string[];
  failed: { id: string; message: string }[];
  stopped: boolean;
  /** Ids not sent because the delete was stopped. */
  skipped: number;
}

/** Reads what the core returned, whatever its shape. */
export function deleteOutcome(result: unknown): DeleteOutcome {
  const r = isPlainObject(result) ? result : {};
  const deleted = Array.isArray(r.deleted) ? r.deleted.filter((x): x is string => typeof x === 'string') : [];
  const failed = Array.isArray(r.failed)
    ? r.failed.filter(isPlainObject).map((f) => ({ id: typeof f.id === 'string' ? f.id : '', message: typeof f.message === 'string' && f.message ? f.message : 'Salesforce didn’t delete this record.' }))
    : [];
  return { deleted, failed, stopped: r.stopped === true, skipped: typeof r.skipped === 'number' ? r.skipped : 0 };
}

/** Failure messages grouped, most common first, so 200 locked records read as one line. */
export function groupFailures(failed: readonly { id: string; message: string }[]): { message: string; ids: string[] }[] {
  const by = new Map<string, string[]>();
  for (const f of failed) by.set(f.message, [...(by.get(f.message) ?? []), f.id]);
  return [...by].map(([message, ids]) => ({ message, ids })).sort((a, b) => b.ids.length - a.ids.length);
}
