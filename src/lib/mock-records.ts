// Deleting records in the browser preview. The pretend org remembers what was
// deleted, so running the query again leaves those records out.

import type { QueryResult } from './soql';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
