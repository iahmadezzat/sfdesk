import { describe, expect, it } from 'vitest';
import { parseLog } from './apex';
import { categoryCounts, categoryOf, filterEntries, filterLogs, formatBytes, formatSeconds, keyLimits, leftText, levelLabel, limitBytes, logFileName, logInsights, makesLogs, minutesLeft, normalizeCode, normalizeLogs, normalizeSpecialUsers, normalizeTraces, operation, traceTitle, type LogCategory, type LogRow } from './logs';

const row = (over: Partial<LogRow>): LogRow => ({ id: '07L000000000001AAA', userId: '005A', user: 'Maya Chen', operation: '/aura', request: 'Application', application: 'Browser', status: 'Success', durationMs: 120, size: 2048, start: '2026-12-01T10:00:00.000Z', location: 'Monitoring', ...over });

describe('operation', () => {
  it('names the common kinds of work', () => {
    expect(operation('/apex/executeAnonymous/')).toEqual({ kind: 'anonymous', label: 'Anonymous Apex' });
    expect(operation('/aura')).toEqual({ kind: 'lightning', label: 'Lightning page' });
    expect(operation('BatchApexHandler').kind).toBe('async');
    expect(operation('ApexTestHandler')).toEqual({ kind: 'test', label: 'Apex tests' });
    expect(operation('/services/data/v60.0/sobjects/Account')).toEqual({ kind: 'api', label: 'REST sobjects Account' });
    expect(operation('/services/data/v60.0/query')).toEqual({ kind: 'api', label: 'REST query' });
    expect(operation('Api')).toEqual({ kind: 'api', label: 'SOAP API' });
    expect(operation('/apex/InvoicePage')).toEqual({ kind: 'visualforce', label: 'Visualforce InvoicePage' });
    expect(operation('')).toEqual({ kind: 'other', label: 'Unknown' });
  });
});

describe('filterLogs', () => {
  const now = Date.parse('2026-12-01T12:00:00.000Z');
  const logs = [
    row({ id: 'a', userId: '005A', operation: '/aura', start: '2026-12-01T11:30:00.000Z' }),
    row({ id: 'b', userId: '005B', user: 'Omar Haddad', operation: 'BatchApexHandler', status: 'System.LimitException: Too many SOQL queries: 101', start: '2026-11-28T09:00:00.000Z' }),
    row({ id: 'c', userId: '005A', operation: '/services/data/v60.0/query', start: '2026-10-01T09:00:00.000Z' }),
  ];
  const all = { search: '', user: 'all', kind: 'all' as const, status: 'all' as const, since: 'all' as const };
  it('filters by user, kind, status, time and text', () => {
    expect(filterLogs(logs, { ...all, user: '005A' }, now).map((l) => l.id)).toEqual(['a', 'c']);
    expect(filterLogs(logs, { ...all, kind: 'async' }, now).map((l) => l.id)).toEqual(['b']);
    expect(filterLogs(logs, { ...all, status: 'failed' }, now).map((l) => l.id)).toEqual(['b']);
    expect(filterLogs(logs, { ...all, status: 'ok' }, now).map((l) => l.id)).toEqual(['a', 'c']);
    expect(filterLogs(logs, { ...all, since: 'hour' }, now).map((l) => l.id)).toEqual(['a']);
    expect(filterLogs(logs, { ...all, since: 'week' }, now).map((l) => l.id)).toEqual(['a', 'b']);
    expect(filterLogs(logs, { ...all, search: 'too many soql' }, now).map((l) => l.id)).toEqual(['b']);
    expect(filterLogs(logs, { ...all, search: 'REST query' }, now).map((l) => l.id)).toEqual(['c']);
  });
});

describe('normalizeLogs', () => {
  it('keeps rows with an id and fills gaps', () => {
    const r = normalizeLogs({ logs: [{ id: 'x', durationMs: 5 }, { nope: 1 }, null], total: 12, bytes: 'many' });
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).toMatchObject({ id: 'x', user: 'Unknown user', status: 'Success', durationMs: 5, size: 0 });
    expect(r.total).toBe(12);
    expect(r.bytes).toBeNull();
    expect(normalizeLogs(null)).toEqual({ logs: [], total: null, bytes: null });
  });
});

describe('formatting', () => {
  it('writes sizes and times', () => {
    expect(formatBytes(812)).toBe('812 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(84 * 1024)).toBe('84 KB');
    expect(formatBytes(3.4 * 1024 * 1024)).toBe('3.4 MB');
    expect(limitBytes(6_000_000)).toBe('6 MB');
    expect(limitBytes(192_000)).toBe('192 KB');
    expect(formatSeconds(40)).toBe('0.04 s');
    expect(formatSeconds(12_345)).toBe('12.3 s');
    expect(formatSeconds(125_000)).toBe('2 min 5 s');
    expect(formatSeconds(59_960)).toBe('1 min');
    expect(formatSeconds(3_599_700)).toBe('1 h');
    expect(formatSeconds(1919 * 60_000 + 45_000)).toBe('32 h');
    expect(formatSeconds(3 * 3_600_000 + 10 * 60_000)).toBe('3 h 10 min');
  });
  it('names a downloaded log by time and user', () => {
    const d = new Date(2026, 11, 1, 14, 5, 32);
    expect(logFileName(row({ start: d.toISOString(), user: 'Maya Chen' }))).toBe('Debug log 2026-12-01 14.05.32 Maya Chen');
  });
});

describe('trace flags', () => {
  it('says how long logging has left', () => {
    const now = Date.parse('2026-12-01T12:00:00.000Z');
    const flag = { id: '7tf', entityId: '005A', kind: 'user' as const, name: 'Maya', detail: 'maya@acme.com', start: '', expires: '2026-12-01T12:41:30.000Z', level: 'sfDesk_Standard' };
    expect(minutesLeft(flag, now)).toBe(42);
    expect(minutesLeft({ ...flag, expires: '2026-12-01T11:00:00.000Z' }, now)).toBe(0);
    expect(leftText(42)).toBe('42 min left');
    expect(leftText(190)).toBe('3 h 10 min left');
    expect(leftText(120)).toBe('2 h left');
    expect(leftText(0)).toBe('Stopped');
    expect(levelLabel('sfDesk_DebugOnly')).toBe('Debug lines only');
    expect(levelLabel('SFDC_DevConsole')).toBe('SFDC_DevConsole');
  });

  it('reads flags on users, classes and triggers', () => {
    const flags = normalizeTraces([
      { id: '7tf1', entityId: '0055j00000AbCdEAAZ', kind: 'user', name: 'Maya Chen', detail: 'maya@acme.com', expires: '2026-12-01T12:41:30.000Z', level: 'sfDesk_Standard' },
      { id: '7tf2', entityId: '0055j00000AutoPAAZ', kind: 'automatedProcess', name: '', detail: '' },
      { id: '7tf3', entityId: '01p5j00000AbCdEAAZ', name: 'AccountService' },
      { id: '7tf4', entityId: '01q5j00000AbCdEAAZ', kind: 'trigger', name: 'AccountTrigger', detail: 'Account' },
      { entityId: 'no id' },
    ]);
    expect(flags.map((f) => f.kind)).toEqual(['user', 'automatedProcess', 'class', 'trigger']);
    expect(flags[1].name).toBe('Automated Process');
    expect(flags.map(traceTitle)).toEqual(['Maya Chen', 'Automated Process', 'Apex class AccountService', 'Apex trigger AccountTrigger']);
    expect(flags.map((f) => makesLogs(f.kind))).toEqual([true, true, false, false]);
  });

  it('reads the special users and code search results', () => {
    expect(normalizeSpecialUsers([{ id: '005A', kind: 'automatedProcess', name: 'Automated Process', username: 'autoproc@00d' }, { id: '005B', kind: 'user' }])).toEqual([{ id: '005A', kind: 'automatedProcess', name: 'Automated Process', username: 'autoproc@00d' }]);
    expect(normalizeCode([{ id: '01qA', name: 'T', namespace: '', object: '01I5j000000AbCd' }, { id: '01qB', name: 'U', object: 'Account' }]).map((c) => c.object)).toEqual(['', 'Account']);
  });
});

const LOG = [
  '60.0 APEX_CODE,FINEST;APEX_PROFILING,INFO',
  '14:05:32.001 (1000000)|EXECUTION_STARTED',
  '14:05:32.002 (2000000)|CODE_UNIT_STARTED|[EXTERNAL]|execute_anonymous_apex',
  '14:05:32.003 (3000000)|USER_DEBUG|[3]|DEBUG|hello',
  '14:05:32.004 (4000000)|SOQL_EXECUTE_BEGIN|[5]|Aggregations:0|SELECT Id FROM Account',
  '14:05:32.005 (5000000)|SOQL_EXECUTE_END|[5]|Rows:3',
  '14:05:32.006 (6000000)|SOQL_EXECUTE_BEGIN|[5]|Aggregations:0|SELECT Id FROM Account',
  '14:05:32.007 (7000000)|SOQL_EXECUTE_END|[5]|Rows:2',
  '14:05:32.008 (8000000)|DML_BEGIN|[9]|Op:Update|Type:Account|Rows:5',
  '14:05:32.009 (9000000)|DML_END|[9]',
  '14:05:32.010 (10000000)|CALLOUT_REQUEST|[11]|System.HttpRequest[Endpoint=https://example.com]',
  '14:05:32.011 (11000000)|EXCEPTION_THROWN|[12]|System.NullPointerException: Attempt to de-reference a null object',
  '14:05:32.012 (12000000)|FATAL_ERROR|System.NullPointerException: Attempt to de-reference a null object',
  '14:05:32.013 (13000000)|LIMIT_USAGE_FOR_NS|(default)|',
  '  Number of SOQL queries: 2 out of 100',
  '  Number of query rows: 5 out of 50000',
  '  Maximum CPU time: 80 out of 10000',
  '14:05:32.052 (52000000)|CODE_UNIT_FINISHED|execute_anonymous_apex',
  '14:05:32.053 (53000000)|EXECUTION_FINISHED',
].join('\n');

describe('logInsights', () => {
  const entries = parseLog(LOG);
  const x = logInsights(entries);
  it('counts queries, DML, callouts and debug lines', () => {
    expect(x.soql).toBe(2);
    expect(x.soqlRows).toBe(5);
    expect(x.queries).toEqual([{ text: 'SELECT Id FROM Account', count: 2, rows: 5, lines: [5] }]);
    expect(x.dml).toBe(1);
    expect(x.dmlRows).toBe(5);
    expect(x.dmlOps).toEqual([{ text: 'Update Account', count: 1, rows: 5 }]);
    expect(x.callouts).toBe(1);
    expect(x.debugLines).toBe(1);
  });
  it('folds a fatal error into the exception it repeats', () => {
    expect(x.exceptions).toHaveLength(1);
    expect(x.exceptions[0]).toMatchObject({ text: 'System.NullPointerException: Attempt to de-reference a null object', line: 12, fatal: true });
  });
  it('reads limits, code units and the total time', () => {
    expect(x.limits).toContainEqual({ name: 'Number of SOQL queries', used: 2, max: 100, namespace: '(default)' });
    expect(keyLimits(x.limits).map((l) => l.name)).toEqual(['Number of SOQL queries', 'Number of query rows', 'Maximum CPU time']);
    expect(x.units).toEqual([{ name: 'execute_anonymous_apex', ms: 50, n: expect.any(Number) }]);
    expect(x.ms).toBe(52);
  });
  it('sorts entries into categories', () => {
    const counts = categoryCounts(entries);
    expect(counts.soql).toBe(4);
    expect(counts.dml).toBe(2);
    expect(counts.errors).toBe(2);
    expect(counts.debug).toBe(1);
    expect(counts.limits).toBe(1);
    expect(categoryOf(entries[0])).toBeNull();
    const only = filterEntries(entries, new Set<LogCategory>(['errors']), 'null');
    expect(only.map((e) => e.event)).toEqual(['EXCEPTION_THROWN', 'FATAL_ERROR']);
    expect(filterEntries(entries, new Set(), 'hello').map((e) => e.event)).toEqual(['USER_DEBUG']);
  });
});
