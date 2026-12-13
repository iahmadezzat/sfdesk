import { describe, expect, it } from 'vitest';
import {
  changeText,
  chunks,
  compareBackups,
  DEFAULT_PLAN,
  filesAtMost,
  filterRows,
  groupCounts,
  isPicked,
  keepText,
  loadBackupPrefs,
  manifestObjects,
  nextRun,
  normalizeCounts,
  normalizeHistory,
  normalizeObjects,
  normalizePlan,
  notBackedUp,
  objectProgress,
  overallProgress,
  parseAt,
  pastState,
  phaseText,
  pickedTotals,
  rowGroup,
  running,
  scheduleText,
  setPicked,
  startPicks,
  summaryText,
  summaryTone,
  timeChoices,
  tookText,
  whenText,
  type BackupPlan,
  type BackupRow,
  type BackupStatus,
  type ObjectStatus,
} from './backup';

const row = (name: string, count: number | null | undefined, problem: string | null = null): BackupRow => ({ name, label: name, custom: name.endsWith('__c'), count, problem });
const plan = (p: Partial<BackupPlan> = {}): BackupPlan => ({ ...DEFAULT_PLAN, ...p });

const obj = (name: string, state: ObjectStatus['state'], records = 0, extra: Partial<ObjectStatus> = {}): ObjectStatus => ({ name, expected: records, state, records, bytes: records * 100, message: null, rest: false, ms: 0, since: null, ...extra });

function status(p: Partial<BackupStatus> = {}): BackupStatus {
  return {
    id: 1,
    username: 'admin@acme.example',
    orgName: 'acme-prod',
    parent: '/b',
    folder: '/b/acme-prod backup',
    folderName: 'acme-prod backup',
    started: '2026-12-13T00:00:00Z',
    finished: null,
    state: 'running',
    kind: 'full',
    trigger: 'manual',
    phase: 'records',
    listed: 0,
    counted: 0,
    described: 4,
    error: null,
    signIn: false,
    filesWanted: false,
    metadataWanted: false,
    zipWanted: false,
    objects: [],
    uncounted: [],
    files: { total: 0, done: 0, failed: 0, bytes: 0, totalBytes: 0, failures: [] },
    metadata: { state: 'waiting', components: 0, parts: 0, partsDone: 0, problems: [], problemCount: 0, message: null },
    zip: { state: 'waiting', done: 0, total: 0, size: 0, message: null },
    removed: 0,
    ...p,
  };
}

describe('backup plan', () => {
  it('reads a plan, keeping files off unless turned on', () => {
    expect(normalizePlan(null)).toEqual(DEFAULT_PLAN);
    expect(DEFAULT_PLAN.zip).toBe(false);
    expect(normalizePlan({ zip: true }).zip).toBe(true);
    expect(normalizePlan({ files: 'yes', schedule: { every: 'hourly', at: '25:00', day: 9 }, keep: -1, leaveOut: ['Account', 'bad name', 3] })).toEqual({ ...DEFAULT_PLAN, leaveOut: ['Account'] });
    const p = normalizePlan({ folder: '/b', files: true, metadata: true, changes: true, schedule: { every: 'week', at: '23:30', day: 6 }, keep: 7.8, name: 'acme', orgId: '00D', lastAuto: '2026-12-13T00:00:00Z' });
    expect(p).toMatchObject({ folder: '/b', files: true, metadata: true, changes: true, schedule: { every: 'week', at: '23:30', day: 6 }, keep: 7, name: 'acme', orgId: '00D' });
    expect(parseAt('7:05')).toEqual({ h: 7, m: 5 });
    expect(parseAt('24:00')).toBeNull();
    expect(parseAt('noon')).toBeNull();
  });

  it('reads objects and counts', () => {
    expect(normalizeObjects({ objects: [{ name: 'Account', label: 'Account' }, { name: 'Ship__c', label: '', custom: true }, { label: 'x' }] })).toEqual([
      { name: 'Account', label: 'Account', custom: false },
      { name: 'Ship__c', label: 'Ship__c', custom: true },
    ]);
    expect(normalizeObjects(null)).toEqual([]);
    expect(normalizeCounts({ counts: [{ name: 'Account', count: 3, problem: null }, { name: 'Vote', count: null, problem: 'Needs a filter' }] })).toEqual([
      { name: 'Account', count: 3, problem: null },
      { name: 'Vote', count: null, problem: 'Needs a filter' },
    ]);
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('groups objects and picks those with records', () => {
    const rows = [row('Account', 10), row('Contact', 0), row('Vote', null, 'Needs a filter'), row('Case', undefined), row('Attachment', 4), row('Lead', 6)];
    expect(rows.map(rowGroup)).toEqual(['records', 'empty', 'problem', null, 'records', 'records']);
    expect(groupCounts(rows)).toEqual({ records: 3, empty: 1, problem: 1 });
    const p = plan({ leaveOut: ['lead'] });
    expect(rows.filter((r) => isPicked(r, p)).map((r) => r.name)).toEqual(['Account', 'Attachment']);
    expect(pickedTotals(rows, p)).toEqual({ objects: 2, records: 14 });
    expect(filterRows(rows, 'records', 'acc').map((r) => r.name)).toEqual(['Account']);
    expect(filterRows(rows, 'records', '').length).toBe(3);
    expect(filesAtMost(rows)).toBe(4);
  });

  it('leaves out and tries objects', () => {
    const rows = [row('Account', 10), row('Vote', null, 'Needs a filter'), row('Attachment', 4)];
    let p = plan();
    p = { ...p, ...setPicked(p, [rows[0]], false) };
    expect(p.leaveOut).toEqual(['Account']);
    p = { ...p, ...setPicked(p, [rows[1]], true) };
    expect(p.alsoTry).toEqual(['Vote']);
    expect(startPicks(rows, p)).toEqual([
      { name: 'Vote', count: null },
      { name: 'Attachment', count: 4 },
    ]);
    p = { ...p, ...setPicked(p, rows, true) };
    expect(p.leaveOut).toEqual([]);
    // Files need their records: Attachment can't be left out while files are on.
    const withFiles = plan({ files: true });
    expect(setPicked(withFiles, [rows[2]], false).leaveOut).toEqual([]);
    expect(isPicked(rows[2], { ...withFiles, leaveOut: ['Attachment'] })).toBe(true);
    expect(isPicked(row('Document', 0), withFiles)).toBe(false);
  });
});

describe('backup schedule', () => {
  const now = new Date(2026, 11, 13, 1, 30); // Sunday, 01:30
  it('finds the next backup', () => {
    expect(nextRun({ every: 'off', at: '02:00', day: 0 }, now)).toBeNull();
    expect(nextRun({ every: 'day', at: '02:00', day: 0 }, now)).toEqual(new Date(2026, 11, 13, 2, 0));
    expect(nextRun({ every: 'day', at: '01:00', day: 0 }, now)).toEqual(new Date(2026, 11, 14, 1, 0));
    expect(nextRun({ every: 'week', at: '02:00', day: 3 }, now)).toEqual(new Date(2026, 11, 16, 2, 0));
    expect(nextRun({ every: 'week', at: '01:00', day: 0 }, now)).toEqual(new Date(2026, 11, 20, 1, 0));
  });

  it('says when', () => {
    expect(scheduleText({ every: 'day', at: '02:00', day: 0 })).toBe('Every day at 02:00');
    expect(scheduleText({ every: 'week', at: '23:30', day: 5 })).toBe('Every Friday at 23:30');
    expect(scheduleText({ every: 'off', at: '02:00', day: 0 })).toBe('Off');
    expect(whenText(new Date(2026, 11, 13, 2, 0), now)).toBe('today at 02:00');
    expect(whenText(new Date(2026, 11, 14, 2, 0), now)).toBe('tomorrow at 02:00');
    expect(whenText(new Date(2026, 11, 16, 2, 0), now)).toBe('on Wednesday at 02:00');
    expect(timeChoices('02:00')).toHaveLength(48);
    expect(timeChoices('02:15')).toContain('02:15');
    expect(keepText(0)).toBe('Keep all backups');
    expect(keepText(14)).toBe('Keep the newest 14');
  });
});

describe('a running backup', () => {
  it('follows the phases', () => {
    const s = status({ phase: 'objects', listed: 100, counted: 50 });
    expect(phaseText(s)).toBe('Counting records: 50 of 100 objects');
    expect(phaseText(status({ phase: 'objects' }))).toBe('Listing the org’s objects…');
    expect(phaseText(status({ phase: 'fields', described: 2, objects: [obj('A', 'waiting'), obj('B', 'waiting'), obj('C', 'waiting')] }))).toBe('Reading each object’s fields… 2 of 3 objects');
    const r = status({ objects: [obj('A', 'done', 10), obj('B', 'unchanged'), obj('C', 'exporting', 2), obj('D', 'failed')] });
    expect(phaseText(r)).toBe('Exporting records: 3 of 4 objects done, 1 unchanged, 12 records so far');
    expect(objectProgress(r)).toMatchObject({ done: 1, unchanged: 1, failed: 1, total: 4, records: 12, bytes: 1200 });
    expect(objectProgress(r).exporting.map((o) => o.name)).toEqual(['C']);
    expect(phaseText(status({ phase: 'files', filesWanted: true }))).toBe('Finding the files…');
    expect(phaseText(status({ phase: 'files', files: { total: 10, done: 3, failed: 1, bytes: 1024, totalBytes: 4096, failures: [] } }))).toBe('Downloading files: 4 of 10 files (1.0 KB of 4.0 KB)');
    expect(phaseText(status({ phase: 'metadata', metadata: { state: 'retrieving', components: 9000, parts: 2, partsDone: 1, problems: [], problemCount: 0, message: null } }))).toBe('Retrieving metadata: part 2 of 2 (9,000 components)');
    expect(phaseText(status({ state: 'stopping' }))).toBe('Stopping…');
    expect(phaseText(status({ phase: 'zip', zipWanted: true, zip: { state: 'zipping', done: 1024, total: 4096, size: 0, message: null } }))).toBe('Zipping the backup: 1.0 KB of 4.0 KB');
    expect(running(r)).toBe(true);
    expect(running(null)).toBe(false);
  });

  it('measures how far it got', () => {
    const objects = [obj('A', 'done', 10), obj('B', 'waiting')];
    const fields = overallProgress(status({ phase: 'fields', described: 1, objects }));
    const records = overallProgress(status({ phase: 'records', objects }));
    const files = overallProgress(status({ phase: 'files', filesWanted: true, objects: [obj('A', 'done', 1)], files: { total: 4, done: 2, failed: 0, bytes: 0, totalBytes: 0, failures: [] } }));
    expect(fields).toBeGreaterThan(0);
    expect(records).toBeGreaterThan(fields);
    expect(records).toBeLessThan(1);
    expect(files).toBeGreaterThan(0.5);
    expect(files).toBeLessThan(1);
    expect(overallProgress(status({ phase: 'summary' }))).toBe(1);
    // Zipping is the last step: the summary isn't the end yet.
    const zipping = { zipWanted: true, objects: [obj('A', 'done', 1)] };
    const summary = overallProgress(status({ ...zipping, phase: 'summary' }));
    const half = overallProgress(status({ ...zipping, phase: 'zip', zip: { state: 'zipping', done: 50, total: 100, size: 0, message: null } }));
    expect(summary).toBeLessThan(1);
    expect(half).toBeGreaterThan(summary);
    expect(half).toBeLessThan(1);
    expect(overallProgress(status({ ...zipping, phase: 'summary', zip: { state: 'skipped', done: 0, total: 0, size: 0, message: null } }))).toBe(1);
  });

  it('sums up a finished backup', () => {
    const done = status({ state: 'done', phase: 'summary', finished: '2026-12-13T00:12:00Z', objects: [obj('A', 'done', 1200), obj('B', 'empty')] });
    expect(summaryText(done)).toBe('Backed up 1,200 records from 1 object (117 KB).');
    expect(summaryTone(done)).toBe('green');
    const changes = status({ state: 'done', kind: 'changes', metadataWanted: true, metadata: { state: 'done', components: 40, parts: 1, partsDone: 1, problems: [], problemCount: 0, message: null }, objects: [obj('A', 'done', 3), obj('B', 'unchanged')] });
    expect(summaryText(changes)).toBe('Backed up 3 changed records from 1 object (300 B), and 40 components of metadata.');
    const partly = status({ state: 'stopped', filesWanted: true, objects: [obj('A', 'done', 1), obj('B', 'skipped'), obj('C', 'failed', 0, { message: 'No' })], files: { total: 3, done: 2, failed: 1, bytes: 2048, totalBytes: 0, failures: [] } });
    expect(summaryText(partly)).toBe('Stopped after backing up 1 record from 1 object (100 B), and 2 of 3 files (2.0 KB).');
    expect(summaryTone(partly)).toBe('amber');
    expect(notBackedUp(partly).map((o) => o.name)).toEqual(['C', 'B']);
    expect(summaryTone({ ...done, zipWanted: true, zip: { state: 'failed', done: 0, total: 9, size: 0, message: 'Disk full' } })).toBe('amber');
    expect(summaryTone(status({ state: 'failed' }))).toBe('red');
    expect(summaryTone(status({ state: 'done', metadataWanted: true, metadata: { ...changes.metadata, problemCount: 2 } }))).toBe('amber');
    expect(tookText('2026-12-13T00:00:00Z', '2026-12-13T00:00:42Z')).toBe('42 s');
    expect(tookText('2026-12-13T00:00:00Z', '2026-12-13T00:12:00Z')).toBe('12 min');
    expect(tookText('2026-12-13T00:00:00Z', '2026-12-13T01:05:00Z')).toBe('1 h 5 min');
    expect(tookText('x', null)).toBe('');
  });
});

describe('backup history', () => {
  it('lists the connection’s backups, newest first', () => {
    const list = normalizeHistory(
      [
        { path: '/b/1', username: 'admin@acme.example', started: '2026-12-11T02:00:00Z', state: 'done', kind: 'full', trigger: 'schedule', records: 10, bytes: 100, objects: 2, failed: 0, files: null, metadata: { state: 'done', components: 5 } },
        { path: '/b/2.zip', username: 'admin@acme.example', started: '2026-12-12T02:00:00Z', state: 'done', kind: 'changes', records: 1, zipBytes: 40 },
        { path: '/b/3', username: 'other@acme.example', started: '2026-12-13T02:00:00Z', state: 'done' },
        { nope: true },
      ],
      'admin@acme.example',
    );
    expect(list.map((p) => p.path)).toEqual(['/b/2.zip', '/b/1']);
    expect(list[0]).toMatchObject({ kind: 'changes', trigger: 'manual', records: 1, bytes: 0, files: null, zipBytes: 40 });
    expect(list[1].zipBytes).toBeNull();
    expect(list[1].metadata).toEqual({ state: 'done', components: 5 });
    expect(normalizeHistory(null, 'x')).toEqual([]);
    expect(pastState({ state: 'done', failed: 0 })).toEqual({ label: 'Done', tone: 'green' });
    expect(pastState({ state: 'done', failed: 2 }).tone).toBe('amber');
    expect(pastState({ state: 'done', failed: 0, files: { total: 3, saved: 2, failed: 1 }, metadata: null }).label).toBe('Done with problems');
    expect(pastState({ state: 'done', failed: 0, files: null, metadata: { state: 'failed' } }).tone).toBe('amber');
    expect(pastState({ state: 'done', failed: 0, files: { total: 3, saved: 3, failed: 0 }, metadata: { state: 'done' } }).tone).toBe('green');
    expect(pastState({ state: 'running', failed: 0 }).label).toBe('Didn’t finish');
    expect(pastState({ state: 'failed', failed: 0 }).tone).toBe('red');
  });

  it('compares two full backups', () => {
    const older = manifestObjects({ objects: [{ name: 'Account', state: 'done', records: 10 }, { name: 'Case', state: 'done', records: 5 }, { name: 'Lead', state: 'done', records: 7 }, { name: 'Vote', state: 'failed', records: 0 }] });
    const newer = manifestObjects({ objects: [{ name: 'Account', state: 'done', records: 12 }, { name: 'Case', state: 'done', records: 5 }, { name: 'Task', state: 'done', records: 3 }, { name: 'Lead', state: 'skipped', records: 0 }] });
    expect(newer.map((o) => o.name)).toEqual(['Account', 'Case', 'Task', 'Lead']);
    expect(compareBackups(older, newer)).toEqual([
      { name: 'Lead', before: 7, after: null, change: -7 },
      { name: 'Task', before: null, after: 3, change: 3 },
      { name: 'Account', before: 10, after: 12, change: 2 },
    ]);
    expect(manifestObjects(null)).toEqual([]);
    expect(changeText(1204)).toBe('+1,204');
    expect(changeText(-36)).toBe('−36');
    expect(changeText(0)).toBe('0');
  });

  it('remembers the page’s tab', () => {
    expect(loadBackupPrefs(null)).toEqual({ tab: 'backup', group: 'records' });
    expect(loadBackupPrefs({ tab: 'history', group: 'problem' })).toEqual({ tab: 'history', group: 'problem' });
    expect(loadBackupPrefs({ tab: 'x', group: 'y' })).toEqual({ tab: 'backup', group: 'records' });
  });
});
