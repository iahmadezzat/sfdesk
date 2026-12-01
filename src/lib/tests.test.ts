import { describe, expect, it } from 'vitest';
import { byClass, coverageStats, coverageTone, normalizeClasses, normalizeCoverage, normalizeProgress, normalizeResult, normalizeRuns, parseStack, progressOf, slowest, type CoverageRow, type TestRow } from './tests';

const test = (cls: string, method: string, outcome = 'Pass', runTime: number | null = 100): TestRow => ({ class: cls, method, outcome, runTime, message: '', stackTrace: '' });

describe('normalizeClasses', () => {
  it('keeps named classes and the count of all classes', () => {
    expect(normalizeClasses({ classes: [{ id: '01p1', name: 'AccountTest', methods: '3' }, { id: '01p2' }], allClasses: 40 })).toEqual({ classes: [{ id: '01p1', name: 'AccountTest', methods: 3 }], allClasses: 40 });
    expect(normalizeClasses(undefined)).toEqual({ classes: [], allClasses: 0 });
  });
});

describe('progressOf', () => {
  it('follows a run class by class', () => {
    const { queue, results } = normalizeProgress({
      queue: [
        { classId: 'a', class: 'A', status: 'Completed' },
        { classId: 'b', class: 'B', status: 'Processing' },
        { classId: 'c', class: 'C', status: 'Queued' },
      ],
      results: [{ class: 'A', method: 'one', outcome: 'Pass' }, { class: 'A', method: 'two', outcome: 'Fail' }, { class: 'A', method: 'three', outcome: 'CompileFail' }, { class: 'A', method: 'four', outcome: 'Skip' }],
    });
    expect(progressOf(queue, results)).toEqual({ classes: 3, classesDone: 1, running: ['B'], passed: 1, failed: 2, skipped: 1, finished: false, aborted: false });
    const done = queue.map((q) => ({ ...q, status: q.class === 'C' ? 'Aborted' : 'Completed' }));
    expect(progressOf(done, results)).toMatchObject({ classesDone: 3, finished: true, aborted: true });
    expect(progressOf([], []).finished).toBe(false);
  });
});

describe('normalizeResult', () => {
  const r = normalizeResult({
    summary: { outcome: 'Failed', testsRan: 3, passing: 2, failing: 1, skipped: 0, passRate: '67%', testStartTime: '2026-12-01T10:00:00.000Z', testExecutionTime: '1234 ms', testTotalTime: 5300, orgWideCoverage: '78%', testRunCoverage: '81%', testRunId: '707X', username: 'me@acme.com' },
    tests: [{ class: 'A', method: 'one', outcome: 'Pass', runTime: 50 }],
    coverage: [
      { id: '01pB', name: 'Beta', totalLines: 10, totalCovered: 9, coveredPercent: 90 },
      { id: '01qT', name: 'AccountTrigger', totalLines: 4, totalCovered: 0 },
      { id: '01pA', name: 'Alpha', totalLines: 20, totalCovered: 10, lines: { '1': 1, '2': 0 } },
    ],
  });
  it('reads sf’s numbers, including "123 ms" and "78%"', () => {
    expect(r.summary).toMatchObject({ outcome: 'Failed', testsRan: 3, executionMs: 1234, totalMs: 5300, orgWide: 78, runCoverage: 81, testRunId: '707X' });
  });
  it('lists coverage lowest first and spots triggers', () => {
    expect(r.coverage.map((c) => [c.name, c.pct, c.trigger])).toEqual([
      ['AccountTrigger', 0, true],
      ['Alpha', 50, false],
      ['Beta', 90, false],
    ]);
    expect(r.coverage[1].lines).toEqual({ '1': 1, '2': 0 });
  });
});

describe('coverage', () => {
  const items = normalizeCoverage({
    orgWide: 70,
    items: [
      { id: '01pA', name: 'Alpha', covered: 30, uncovered: 70 },
      { id: '01qT', name: 'Trig', trigger: true, covered: 0, uncovered: 10 },
      { id: '01pB', name: 'Beta', covered: 90, uncovered: 10 },
      { id: '01pE', name: 'Empty', covered: 0, uncovered: 0 },
    ],
  });
  it('drops classes without lines and sorts lowest first', () => {
    expect(items.orgWide).toBe(70);
    expect(items.items.map((c) => c.name)).toEqual(['Trig', 'Alpha', 'Beta']);
  });
  it('works out what deploys need', () => {
    expect(coverageStats(items.items)).toEqual({ classes: 3, below: 2, uncoveredTriggers: 1, lines: 210, covered: 120, toTarget: 38 });
    const full: CoverageRow[] = [{ id: 'x', name: 'X', trigger: false, covered: 10, total: 10, pct: 100 }];
    expect(coverageStats(full).toTarget).toBe(0);
    expect([coverageTone(75), coverageTone(74), coverageTone(49)]).toEqual(['green', 'amber', 'red']);
  });
});

describe('parseStack', () => {
  it('finds the class, method and line of each frame', () => {
    const frames = parseStack('Class.BillingCallout.send: line 72, column 1\nClass.BillingCalloutTest.retriesOnTimeout: line 31, column 1\nAnonymousBlock: line 1');
    expect(frames.map((f) => [f.where, f.line])).toEqual([
      ['BillingCallout.send', 72],
      ['BillingCalloutTest.retriesOnTimeout', 31],
      ['AnonymousBlock: line 1', null],
    ]);
    expect(parseStack('')).toEqual([]);
    expect(parseStack('Trigger.AccountTrigger: line 4, column 1')[0].where).toBe('AccountTrigger');
  });
});

describe('byClass and slowest', () => {
  const tests = [test('B', 'z'), test('A', 'b', 'Fail', 300), test('A', 'a', 'Pass', 200), test('C', 'x', 'Pass', null)];
  it('puts classes with failures first, failures first inside', () => {
    const g = byClass(tests);
    expect(g.map((c) => [c.name, c.failed, c.ms])).toEqual([
      ['A', 1, 500],
      ['B', 0, 100],
      ['C', 0, 0],
    ]);
    expect(g[0].tests.map((t) => t.method)).toEqual(['b', 'a']);
  });
  it('lists the slowest tests that have a time', () => {
    expect(slowest(tests, 2).map((t) => t.method)).toEqual(['b', 'a']);
    expect(slowest(tests).length).toBe(3);
  });
});

describe('normalizeRuns', () => {
  it('keeps runs with an id', () => {
    const runs = normalizeRuns([{ id: '707A', status: 'Completed', classes: 2, failed: '1', testTime: null, allTests: true, user: 'Maya' }, { status: 'Queued' }]);
    expect(runs).toEqual([{ id: '707A', start: '', end: '', status: 'Completed', classes: 2, classesDone: 0, methods: 0, methodsDone: 0, failed: 1, testTime: null, allTests: true, user: 'Maya' }]);
  });
});
