// The Debug Logs page's logic: the log list, what each operation is, what a
// log says (queries, DML, limits, exceptions, slow code), and its categories.

import type { LogEntry } from './apex';

export interface LogRow {
  id: string;
  userId: string;
  user: string;
  /** What ran: "/aura", "Api", "BatchApexHandler"… */
  operation: string;
  /** "Api" or "Application". */
  request: string;
  application: string;
  /** "Success", or the error that ended the transaction. */
  status: string;
  durationMs: number;
  size: number;
  /** ISO time. */
  start: string;
  location: string;
}

export interface LogList {
  logs: LogRow[];
  /** All logs in the org, and their total size, when Salesforce said. */
  total: number | null;
  bytes: number | null;
}

/** Salesforce keeps up to 1,000 MB of debug logs per org. */
export const ORG_LOG_BYTES = 1000 * 1024 * 1024;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function normalizeLogs(result: unknown): LogList {
  const r = (result ?? {}) as { logs?: unknown; total?: unknown; bytes?: unknown };
  const logs = Array.isArray(r.logs)
    ? r.logs
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string')
        .map((x) => ({
          id: str(x.id),
          userId: str(x.userId),
          user: str(x.user) || 'Unknown user',
          operation: str(x.operation),
          request: str(x.request),
          application: str(x.application),
          status: str(x.status) || 'Success',
          durationMs: num(x.durationMs),
          size: num(x.size),
          start: str(x.start),
          location: str(x.location),
        }))
    : [];
  return { logs, total: numOrNull(r.total), bytes: numOrNull(r.bytes) };
}

export const failed = (l: LogRow) => l.status.toLowerCase() !== 'success';

/** "812 B", "84 KB", "3.4 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 100 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** Heap and other governor limits, in the decimal units Salesforce quotes: "192 KB", "6 MB". */
export function limitBytes(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)} MB`;
  return `${Math.round(n / 1000)} KB`;
}

/** "0.04 s", "1.42 s", "12.3 s", "2 min 5 s", "3 h 10 min". */
export function formatSeconds(ms: number): string {
  if (ms < 9_995) return `${(ms / 1000).toFixed(2)} s`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  const secs = Math.round(ms / 1000);
  if (secs < 3600) return secs % 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs / 60} min`;
  const mins = Math.round(ms / 60_000);
  return mins % 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins / 60} h`;
}

export type OpKind = 'anonymous' | 'lightning' | 'api' | 'async' | 'test' | 'visualforce' | 'automation' | 'other';

export const OP_KINDS: { key: OpKind; label: string }[] = [
  { key: 'lightning', label: 'Lightning' },
  { key: 'api', label: 'API' },
  { key: 'anonymous', label: 'Anonymous Apex' },
  { key: 'async', label: 'Async Apex' },
  { key: 'test', label: 'Tests' },
  { key: 'visualforce', label: 'Visualforce' },
  { key: 'automation', label: 'Flows and events' },
  { key: 'other', label: 'Other' },
];

/** What kind of work an operation is, and a name people recognise. */
export function operation(op: string): { kind: OpKind; label: string } {
  const o = op.trim();
  const l = o.toLowerCase();
  if (l.includes('executeanonymous')) return { kind: 'anonymous', label: 'Anonymous Apex' };
  if (l === '/aura' || l.startsWith('/aura') || l.includes('lightning') || l === '/ui-') return { kind: 'lightning', label: 'Lightning page' };
  if (l.includes('apextesthandler') || l.includes('runtests')) return { kind: 'test', label: 'Apex tests' };
  if (l.includes('batchapex') || l === 'batch apex') return { kind: 'async', label: 'Batch Apex' };
  if (l.includes('future')) return { kind: 'async', label: 'Future method' };
  if (l.includes('queueable')) return { kind: 'async', label: 'Queueable' };
  if (l.includes('schedul')) return { kind: 'async', label: 'Scheduled Apex' };
  if (l.includes('apexremote') || l.startsWith('/apex/') || l.startsWith('/visualforce')) return { kind: 'visualforce', label: l.startsWith('/apex/') ? `Visualforce ${o.slice(6)}` : 'Visualforce' };
  if (l.includes('flow') || l.includes('event') || l.includes('workflow') || l.includes('process')) return { kind: 'automation', label: o };
  if (l === 'api' || l.startsWith('/services/') || l.includes('soap') || l.includes('rest')) {
    const m = /\/services\/data\/v[\d.]+\/(?:tooling\/)?([a-z]+)(?:\/([A-Za-z0-9_]+))?/i.exec(o);
    if (m) return { kind: 'api', label: `REST ${m[1]}${m[2] && m[1] === 'sobjects' ? ` ${m[2]}` : ''}` };
    return { kind: 'api', label: l === 'api' ? 'SOAP API' : o };
  }
  return { kind: 'other', label: o || 'Unknown' };
}

export type Since = 'hour' | 'today' | 'week' | 'all';

/** Logs started after the chosen time. */
export function since(l: LogRow, when: Since, now = Date.now()): boolean {
  if (when === 'all') return true;
  const at = Date.parse(l.start);
  if (!Number.isFinite(at)) return true;
  if (when === 'hour') return now - at <= 3_600_000;
  if (when === 'week') return now - at <= 7 * 86_400_000;
  const d = new Date(now);
  return at >= new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export interface LogFilter {
  search: string;
  user: string;
  kind: OpKind | 'all';
  status: 'all' | 'ok' | 'failed';
  since: Since;
}

export function filterLogs(logs: LogRow[], f: LogFilter, now = Date.now()): LogRow[] {
  const q = f.search.trim().toLowerCase();
  return logs.filter(
    (l) =>
      (f.user === 'all' || l.userId === f.user) &&
      (f.kind === 'all' || operation(l.operation).kind === f.kind) &&
      (f.status === 'all' || (f.status === 'failed') === failed(l)) &&
      since(l, f.since, now) &&
      (!q || `${l.operation} ${operation(l.operation).label} ${l.user} ${l.status} ${l.request} ${l.location}`.toLowerCase().includes(q)),
  );
}

/** "Debug log 2026-12-01 14.05 Ahmad Ezzat": a file name for a downloaded log. */
export function logFileName(l: LogRow): string {
  const d = new Date(l.start);
  const p = (n: number) => String(n).padStart(2, '0');
  const when = Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}` : l.id;
  return `Debug log ${when} ${l.user}`.slice(0, 80);
}

// ---------------------------------------------------------------------------
// Trace flags
// ---------------------------------------------------------------------------

export type LevelKey = 'standard' | 'debug' | 'finest';

export const LEVELS: { key: LevelKey; label: string; hint: string }[] = [
  { key: 'standard', label: 'Apex and database', hint: 'Every Apex line, query and DML. Right for most problems.' },
  { key: 'debug', label: 'Debug lines only', hint: 'Just System.debug output. Small logs that are quick to read.' },
  { key: 'finest', label: 'Everything', hint: 'All categories at the finest level, flows and callouts too. Logs get large.' },
];

export const DURATIONS = [
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 240, label: '4 hours' },
  { minutes: 480, label: '8 hours' },
  { minutes: 1440, label: '24 hours' },
];

/** What a trace flag is on. Users make logs; classes and triggers only change
 *  how much detail logs record inside that code. */
export type TraceKind = 'user' | 'automatedProcess' | 'platformIntegration' | 'class' | 'trigger';

export const TRACE_KINDS: { key: TraceKind; label: string }[] = [
  { key: 'user', label: 'User' },
  { key: 'automatedProcess', label: 'Automated Process' },
  { key: 'platformIntegration', label: 'Platform Integration' },
  { key: 'class', label: 'Apex class' },
  { key: 'trigger', label: 'Apex trigger' },
];

export const makesLogs = (k: TraceKind) => k !== 'class' && k !== 'trigger';

export interface TraceFlag {
  id: string;
  entityId: string;
  kind: TraceKind;
  /** The user's, class's or trigger's name. */
  name: string;
  /** Username, the class's namespace or the trigger's object. */
  detail: string;
  start: string;
  expires: string;
  level: string;
}

const KINDS = new Set<string>(TRACE_KINDS.map((k) => k.key));
const kindOf = (kind: unknown, id: string): TraceKind => (typeof kind === 'string' && KINDS.has(kind) ? (kind as TraceKind) : id.startsWith('01p') ? 'class' : id.startsWith('01q') ? 'trigger' : 'user');

export function normalizeTraces(result: unknown): TraceFlag[] {
  return Array.isArray(result)
    ? result
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string')
        .map((x) => {
          const entityId = str(x.entityId);
          const kind = kindOf(x.kind, entityId);
          const fallback = kind === 'automatedProcess' ? 'Automated Process' : kind === 'platformIntegration' ? 'Platform Integration' : entityId;
          return { id: str(x.id), entityId, kind, name: str(x.name) || fallback, detail: str(x.detail), start: str(x.start), expires: str(x.expires), level: str(x.level) };
        })
    : [];
}

/** "Maya Chen", "Apex class AccountService", "Automated Process". */
export function traceTitle(f: Pick<TraceFlag, 'kind' | 'name'>): string {
  if (f.kind === 'class') return `Apex class ${f.name}`;
  if (f.kind === 'trigger') return `Apex trigger ${f.name}`;
  return f.name;
}

/** Minutes left before logging stops; 0 once it has. */
export function minutesLeft(f: TraceFlag, now = Date.now()): number {
  const end = Date.parse(f.expires);
  return Number.isFinite(end) ? Math.max(0, Math.ceil((end - now) / 60_000)) : 0;
}

/** "45 min left", "3 h 10 min left". */
export function leftText(minutes: number): string {
  if (minutes <= 0) return 'Stopped';
  if (minutes < 60) return `${minutes} min left`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h} h${m ? ` ${m} min` : ''} left`;
}

/** The debug level's name as sfDesk shows it. */
export function levelLabel(name: string): string {
  if (name === 'sfDesk_Standard') return 'Apex and database';
  if (name === 'sfDesk_DebugOnly') return 'Debug lines only';
  if (name === 'sfDesk_Everything') return 'Everything';
  return name || 'Custom level';
}

export interface UserRow {
  id: string;
  name: string;
  username: string;
  profile: string;
  lastLogin: string;
}

export function normalizeUsers(result: unknown): UserRow[] {
  return Array.isArray(result)
    ? result
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string')
        .map((x) => ({ id: str(x.id), name: str(x.name), username: str(x.username), profile: str(x.profile), lastLogin: str(x.lastLogin) }))
    : [];
}

export interface SpecialUser {
  id: string;
  kind: 'automatedProcess' | 'platformIntegration';
  name: string;
  username: string;
}

export function normalizeSpecialUsers(result: unknown): SpecialUser[] {
  return Array.isArray(result)
    ? result
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' && (x.kind === 'automatedProcess' || x.kind === 'platformIntegration'))
        .map((x) => ({ id: str(x.id), kind: x.kind as SpecialUser['kind'], name: str(x.name), username: str(x.username) }))
    : [];
}

export interface CodeRow {
  id: string;
  name: string;
  namespace: string;
  /** A trigger's object; empty when Salesforce gives an id instead of a name. */
  object: string;
}

export function normalizeCode(result: unknown): CodeRow[] {
  return Array.isArray(result)
    ? result
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string')
        .map((x) => {
          const object = str(x.object);
          return { id: str(x.id), name: str(x.name), namespace: str(x.namespace), object: /^01I[0-9A-Za-z]{12}([0-9A-Za-z]{3})?$/.test(object) ? '' : object };
        })
    : [];
}

// ---------------------------------------------------------------------------
// What a log says
// ---------------------------------------------------------------------------

export type LogCategory = 'debug' | 'soql' | 'dml' | 'errors' | 'callouts' | 'code' | 'limits' | 'automation';

export const CATEGORIES: { key: LogCategory; label: string }[] = [
  { key: 'debug', label: 'Debug' },
  { key: 'soql', label: 'SOQL' },
  { key: 'dml', label: 'DML' },
  { key: 'errors', label: 'Errors' },
  { key: 'callouts', label: 'Callouts' },
  { key: 'code', label: 'Code' },
  { key: 'automation', label: 'Flows and rules' },
  { key: 'limits', label: 'Limits' },
];

export function categoryOf(e: LogEntry): LogCategory | null {
  const ev = e.event;
  if (!ev) return null;
  if (ev === 'USER_DEBUG') return 'debug';
  if (ev.startsWith('SOQL') || ev.startsWith('SOSL') || ev.startsWith('QUERY_MORE')) return 'soql';
  if (ev.startsWith('DML')) return 'dml';
  if (ev === 'EXCEPTION_THROWN' || ev === 'FATAL_ERROR' || ev === 'VALIDATION_FAIL' || ev === 'FLOW_ELEMENT_ERROR') return 'errors';
  if (ev.startsWith('CALLOUT') || ev.startsWith('NAMED_CREDENTIAL')) return 'callouts';
  if (ev.startsWith('LIMIT_USAGE') || ev.startsWith('CUMULATIVE_')) return 'limits';
  if (ev.startsWith('FLOW_') || ev.startsWith('WF_') || ev.startsWith('VALIDATION_') || ev.startsWith('DUPLICATE_')) return 'automation';
  if (ev.startsWith('CODE_UNIT') || ev.startsWith('METHOD_') || ev.startsWith('CONSTRUCTOR_') || ev.startsWith('SYSTEM_METHOD') || ev === 'STATEMENT_EXECUTE' || ev.startsWith('VARIABLE_')) return 'code';
  return null;
}

/** Entries in any of the chosen categories (all of them when none are chosen) that contain the search text. */
export function filterEntries(entries: LogEntry[], cats: ReadonlySet<LogCategory>, search: string): LogEntry[] {
  const q = search.trim().toLowerCase();
  return entries.filter((e) => {
    if (cats.size) {
      const c = categoryOf(e);
      if (!c || !cats.has(c)) return false;
    }
    return !q || e.text.toLowerCase().includes(q) || (e.event ?? '').toLowerCase().includes(q);
  });
}

export function categoryCounts(entries: LogEntry[]): Record<LogCategory, number> {
  const out = Object.fromEntries(CATEGORIES.map((c) => [c.key, 0])) as Record<LogCategory, number>;
  for (const e of entries) {
    const c = categoryOf(e);
    if (c) out[c]++;
  }
  return out;
}

export interface Limit {
  name: string;
  used: number;
  max: number;
  namespace: string;
}

export interface QueryStat {
  text: string;
  count: number;
  rows: number;
  /** Lines it ran from. */
  lines: number[];
}

export interface LogInsights {
  soql: number;
  soqlRows: number;
  dml: number;
  dmlRows: number;
  callouts: number;
  debugLines: number;
  exceptions: { text: string; line: number | null; fatal: boolean; n: number }[];
  limits: Limit[];
  queries: QueryStat[];
  dmlOps: { text: string; count: number; rows: number }[];
  units: { name: string; ms: number; n: number }[];
  /** First to last time stamp. */
  ms: number | null;
}

const field = (text: string, key: string) => {
  const m = new RegExp(`(?:^|\\|)${key}:([^|]*)`).exec(text);
  return m ? m[1].trim() : null;
};

/** Reads a parsed log for the numbers people look for first. */
export function logInsights(entries: LogEntry[]): LogInsights {
  const out: LogInsights = { soql: 0, soqlRows: 0, dml: 0, dmlRows: 0, callouts: 0, debugLines: 0, exceptions: [], limits: [], queries: [], dmlOps: [], units: [], ms: null };
  const queries = new Map<string, QueryStat>();
  const dmlOps = new Map<string, { text: string; count: number; rows: number }>();
  const limits = new Map<string, Limit>();
  const open: { name: string; ns: number }[] = [];
  let lastQuery: QueryStat | null = null;
  let first: number | null = null;
  let last: number | null = null;
  for (const e of entries) {
    if (e.ns !== null) {
      first ??= e.ns;
      last = e.ns;
    }
    switch (e.event) {
      case 'SOQL_EXECUTE_BEGIN': {
        out.soql++;
        const parts = e.text.split('|');
        const text = parts.slice(2).join('|').trim() || parts[parts.length - 1].trim();
        const q = queries.get(text) ?? { text, count: 0, rows: 0, lines: [] };
        q.count++;
        if (e.line !== null && !q.lines.includes(e.line)) q.lines.push(e.line);
        queries.set(text, q);
        lastQuery = q;
        break;
      }
      case 'SOQL_EXECUTE_END': {
        const rows = Number(field(e.text, 'Rows') ?? 0) || 0;
        out.soqlRows += rows;
        if (lastQuery) lastQuery.rows += rows;
        lastQuery = null;
        break;
      }
      case 'DML_BEGIN': {
        out.dml++;
        const rows = Number(field(e.text, 'Rows') ?? 0) || 0;
        out.dmlRows += rows;
        const text = `${field(e.text, 'Op') ?? 'DML'} ${field(e.text, 'Type') ?? ''}`.trim();
        const d = dmlOps.get(text) ?? { text, count: 0, rows: 0 };
        d.count++;
        d.rows += rows;
        dmlOps.set(text, d);
        break;
      }
      case 'CALLOUT_REQUEST':
        out.callouts++;
        break;
      case 'USER_DEBUG':
        out.debugLines++;
        break;
      case 'EXCEPTION_THROWN':
      case 'FATAL_ERROR': {
        const text = (e.event === 'EXCEPTION_THROWN' ? e.text.replace(/^\[[^\]]*\]\|/, '') : e.text).trim();
        const fatal = e.event === 'FATAL_ERROR';
        const seen = out.exceptions.find((x) => x.text.split('\n')[0] === text.split('\n')[0]);
        if (seen) seen.fatal ||= fatal;
        else out.exceptions.push({ text, line: e.line, fatal, n: e.n });
        break;
      }
      case 'LIMIT_USAGE_FOR_NS': {
        const [head, ...rest] = e.text.split('\n');
        const namespace = head.replace(/\|$/, '').trim() || '(default)';
        for (const line of rest) {
          const m = /^\s*(.+?):\s*(\d+)\s+out of\s+(\d+)/.exec(line);
          if (!m) continue;
          const key = `${namespace}|${m[1]}`;
          const used = Number(m[2]);
          const prev = limits.get(key);
          if (!prev || used >= prev.used) limits.set(key, { name: m[1], used, max: Number(m[3]), namespace });
        }
        break;
      }
      case 'CODE_UNIT_STARTED': {
        const parts = e.text.split('|');
        open.push({ name: parts[parts.length - 1].trim(), ns: e.ns ?? 0 });
        break;
      }
      case 'CODE_UNIT_FINISHED': {
        const u = open.pop();
        if (u && e.ns !== null) out.units.push({ name: u.name, ms: (e.ns - u.ns) / 1e6, n: e.n });
        break;
      }
    }
  }
  out.queries = [...queries.values()].sort((a, b) => b.count - a.count || b.rows - a.rows);
  out.dmlOps = [...dmlOps.values()].sort((a, b) => b.count - a.count);
  out.limits = [...limits.values()].filter((l) => l.max > 0);
  out.units.sort((a, b) => b.ms - a.ms);
  if (first !== null && last !== null) out.ms = (last - first) / 1e6;
  return out;
}

/** Share of a limit used, 0 to 1. */
export const share = (l: Limit) => (l.max ? Math.min(1, l.used / l.max) : 0);

/** Limits worth showing: the default namespace's main ones, then any above half. */
export function keyLimits(limits: Limit[]): Limit[] {
  const main = ['Number of SOQL queries', 'Number of query rows', 'Number of DML statements', 'Number of DML rows', 'Maximum CPU time', 'Maximum heap size', 'Number of callouts', 'Number of future calls', 'Number of queueable jobs added to the queue'];
  const own = limits.filter((l) => l.namespace === '(default)');
  const picked = main.map((n) => own.find((l) => l.name === n)).filter((l): l is Limit => !!l);
  const extra = limits.filter((l) => !picked.includes(l) && share(l) >= 0.5);
  return [...picked, ...extra];
}
