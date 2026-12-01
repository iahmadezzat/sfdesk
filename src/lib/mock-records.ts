// Deleting, reading and editing records in the browser preview. The pretend org
// remembers what was deleted and what was changed, so running the query again
// leaves deleted records out, and the record viewer shows saved changes.

import { mockDescribe, mockIndex, mockPrefixes, mockValue, sfId } from './mock-query';
import { isRecordId } from './records';
import { isApiName, type ObjectInfo, type QueryResult } from './soql';
import type { SfError } from './types';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fail(message: string, name: string, kind: SfError['kind'] = 'command'): never {
  const e: SfError = { kind, message, name };
  throw e;
}

/** Saved changes, by object and record. */
export type MockEdits = Map<string, Record<string, unknown>>;
const editKey = (object: string, id: string) => `${object.toLowerCase()}:${id.slice(0, 15)}`;

/** The object a pretend id belongs to, or an error like Salesforce's when it doesn't name a record of it. */
function recordOf(object: string, id: string, tooling: boolean, gone: ReadonlySet<string>): { info: ObjectInfo; n: number } {
  let info: ObjectInfo;
  try {
    info = mockDescribe(object, tooling);
  } catch {
    fail(`sObject type '${object}' is not supported.`, 'INVALID_TYPE');
  }
  const n = mockIndex(id);
  if (n === null || sfId(info.name, n).slice(0, 15) !== id.slice(0, 15)) fail('The requested resource does not exist', 'NOT_FOUND');
  if ([...gone].some((g) => g.slice(0, 15) === id.slice(0, 15))) fail('entity is deleted', 'ENTITY_IS_DELETED');
  return { info, n };
}

/** One record with every field, as `sf data get record` returns it, with any saved changes. */
export function mockGetRecord(object: string, id: string, tooling: boolean, gone: ReadonlySet<string>, edits: MockEdits): Record<string, unknown> {
  const { info, n } = recordOf(object, id, tooling, gone);
  const full = sfId(info.name, n);
  const rec: Record<string, unknown> = { attributes: { type: info.name, url: `/services/data/v60.0/${tooling ? 'tooling/' : ''}sobjects/${info.name}/${full}` } };
  for (const f of info.fields) rec[f.name] = mockValue(info.name, f, n);
  if (!tooling) Object.assign(rec, edits.get(editKey(info.name, full)));
  return rec;
}

/** Query results with the changes saved in this preview. */
export function withEdits(result: QueryResult, edits: MockEdits): QueryResult {
  if (!edits.size) return result;
  const records = result.records.map((r) => {
    const type = (r.attributes as { type?: unknown } | undefined)?.type;
    const id = idOf(r);
    const saved = typeof type === 'string' && id ? edits.get(editKey(type, id)) : undefined;
    if (!saved) return r;
    const out = { ...r };
    for (const k of Object.keys(saved)) if (k in out) out[k] = saved[k];
    return out;
  });
  return { ...result, records };
}

type SaveError = { message: string; code: string; fields: string[] };

/**
 * Saves changed fields like a PATCH to the record does. Checks what the core checks,
 * then what Salesforce would: the field exists and can be changed, required fields,
 * lookups of the right object, and a validation rule or two (a negative Amount).
 */
export function mockUpdateRecord(object: string, id: string, values: Record<string, unknown>, lookups: string[], gone: ReadonlySet<string>, edits: MockEdits): { saved: boolean; errors: SaveError[] } {
  // What the Rust core refuses before anything is sent.
  const names = Object.keys(values);
  if (!names.length) fail('Change a field first.', 'Invalid', 'invalid');
  for (const n of names) {
    if (!isApiName(n)) fail(`"${n}" isn't a field name.`, 'Invalid', 'invalid');
    if (n.toLowerCase() === 'id') fail('A record’s Id can’t be changed.', 'Invalid', 'invalid');
    const v = values[n];
    if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) fail(`${n} must be a single value.`, 'Invalid', 'invalid');
  }
  for (const n of lookups) {
    const v = values[n];
    if (v !== null && !isRecordId(v)) fail(`${n} needs a record id, 15 or 18 letters and digits.`, 'Invalid', 'invalid');
  }

  let found: { info: ObjectInfo; n: number };
  try {
    found = recordOf(object, id, false, gone);
  } catch (e) {
    const err = e as SfError;
    return { saved: false, errors: [{ message: err.message, code: err.name ?? 'NOT_FOUND', fields: [] }] };
  }
  const { info, n } = found;
  const full = sfId(info.name, n);
  const errors: SaveError[] = [];
  const current: Record<string, unknown> = { ...Object.fromEntries(info.fields.map((f) => [f.name, mockValue(info.name, f, n)])), ...edits.get(editKey(info.name, full)) };
  const prefixes = mockPrefixes(false);
  for (const name of names) {
    const f = info.fields.find((x) => x.name.toLowerCase() === name.toLowerCase());
    const v = values[name];
    if (!f) errors.push({ message: `No such column '${name}' on sobject of type ${info.name}`, code: 'INVALID_FIELD', fields: [] });
    else if (!f.updateable) errors.push({ message: `Unable to create/update fields: ${f.name}. Please check the security settings of this field and verify that it is read/write for your profile or permission set.`, code: 'INVALID_FIELD_FOR_INSERT_UPDATE', fields: [f.name] });
    else if ((v === null || v === '') && !f.nillable && f.type !== 'boolean') errors.push({ message: `Required fields are missing: [${f.name}]`, code: 'REQUIRED_FIELD_MISSING', fields: [f.name] });
    else if (f.type === 'reference' && typeof v === 'string' && f.referenceTo?.length && !f.referenceTo.includes(prefixes[v.slice(0, 3)] ?? ''))
      errors.push({ message: `${f.label}: id value of incorrect type: ${v}`, code: 'FIELD_INTEGRITY_EXCEPTION', fields: [f.name] });
  }
  const next = { ...current, ...values };
  // The org's validation rules.
  for (const amount of ['Amount', 'Amount__c', 'AnnualRevenue']) {
    if (amount in values && typeof next[amount] === 'number' && (next[amount] as number) < 0) errors.push({ message: `${amount.replace(/__c$/, '').replace(/([a-z])([A-Z])/g, '$1 $2')} can’t be negative.`, code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', fields: [amount] });
  }
  if (info.name === 'Opportunity' && next.StageName === 'Closed Won' && (next.Amount === null || next.Amount === undefined)) errors.push({ message: 'A won opportunity needs an amount.', code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', fields: [] });
  if (errors.length) return { saved: false, errors };
  const saved = { ...edits.get(editKey(info.name, full)) };
  for (const name of names) {
    const f = info.fields.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (f) saved[f.name] = values[name];
  }
  // Salesforce stamps the change.
  saved.LastModifiedDate = new Date().toISOString().replace('Z', '+0000');
  saved.SystemModstamp = saved.LastModifiedDate;
  edits.set(editKey(info.name, full), saved);
  return { saved: true, errors: [] };
}

/** A record's id: its Id field, or the end of its attributes url when Id wasn't selected. */
function idOf(rec: Record<string, unknown>): string | null {
  if (typeof rec.Id === 'string') return rec.Id;
  const url = (rec.attributes as { url?: unknown } | undefined)?.url;
  return typeof url === 'string' ? (url.split('/').pop() ?? null) : null;
}

/** A query result without the records deleted in this preview. */
export function withoutDeleted(result: QueryResult, gone: ReadonlySet<string>): QueryResult {
  if (!gone.size) return result;
  const records = result.records.filter((r) => {
    const id = idOf(r);
    return !id || !gone.has(id);
  });
  return { ...result, records, totalSize: Math.max(0, result.totalSize - (result.records.length - records.length)) };
}

/** Some accounts have open cases, like in a real org, so the preview shows what a failure looks like. */
function blocked(id: string): string | null {
  if (!id.startsWith('001')) return null;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  if (h % 9) return null;
  return `Your attempt to delete this account could not be completed because it is associated with the following cases.: ${String(1000 + (h % 400)).padStart(8, '0')}`;
}

/** Deletes in batches of 200 like the core does, reporting progress. */
export async function mockDeleteRecords(gone: Set<string>, ids: string[], onProgress: ((done: number, total: number) => void) | undefined, stopped: () => boolean) {
  const deleted: string[] = [];
  const failed: { id: string; message: string }[] = [];
  let wasStopped = false;
  for (let i = 0; i < ids.length; i += 200) {
    if (stopped()) {
      wasStopped = true;
      break;
    }
    await wait(450 + Math.min(200, ids.length - i) * 2);
    for (const id of ids.slice(i, i + 200)) {
      const why = gone.has(id) ? 'entity is deleted' : blocked(id);
      if (why) failed.push({ id, message: why });
      else {
        gone.add(id);
        deleted.push(id);
      }
    }
    onProgress?.(deleted.length + failed.length, ids.length);
  }
  return { deleted, failed, stopped: wasStopped, skipped: ids.length - deleted.length - failed.length };
}
