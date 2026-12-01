// The Apex Tests page's logic: test classes, a run's progress and results,
// failures and their stack traces, and code coverage.

export interface TestClass {
  id: string;
  name: string;
  methods: number;
}

export interface QueueItem {
  classId: string;
  class: string;
  /** Holding, Queued, Preparing, Processing, Completed, Failed or Aborted. */
  status: string;
  detail: string;
}

export interface TestRow {
  class: string;
  method: string;
  /** Pass, Fail, CompileFail or Skip. */
  outcome: string;
  runTime: number | null;
  message: string;
  stackTrace: string;
}

export interface RunSummary {
  outcome: string;
  testsRan: number;
  passing: number;
  failing: number;
  skipped: number;
  passRate: string;
  start: string;
  executionMs: number | null;
  totalMs: number | null;
  orgWide: number | null;
  runCoverage: number | null;
  testRunId: string;
  username: string;
}

export interface CoverageRow {
  id: string;
  name: string;
  trigger: boolean;
  covered: number;
  total: number;
  /** 0 to 100. */
  pct: number;
  /** Line number to 1 (covered) or 0 (not covered), when the run has it. */
  lines?: Record<string, number>;
}

export interface RunResult {
  summary: RunSummary;
  tests: TestRow[];
  coverage: CoverageRow[];
}

export interface PastRun {
  id: string;
  start: string;
  end: string;
  status: string;
  classes: number;
  classesDone: number;
  methods: number;
  methodsDone: number;
  failed: number;
  testTime: number | null;
  allTests: boolean;
  user: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
const objs = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

export function normalizeClasses(result: unknown): { classes: TestClass[]; allClasses: number } {
  const r = (result ?? {}) as { classes?: unknown; allClasses?: unknown };
  const classes = objs(r.classes)
    .map((x) => ({ id: str(x.id), name: str(x.name), methods: num(x.methods) ?? 0 }))
    .filter((c) => c.name);
  return { classes, allClasses: num(r.allClasses) ?? classes.length };
}

export const testRow = (x: Record<string, unknown>): TestRow => ({
  class: str(x.class),
  method: str(x.method),
  outcome: str(x.outcome),
  runTime: num(x.runTime),
  message: str(x.message),
  stackTrace: str(x.stackTrace),
});

export function normalizeProgress(result: unknown): { queue: QueueItem[]; results: TestRow[] } {
  const r = (result ?? {}) as { queue?: unknown; results?: unknown };
  return {
    queue: objs(r.queue).map((x) => ({ classId: str(x.classId), class: str(x.class), status: str(x.status), detail: str(x.detail) })),
    results: objs(r.results).map(testRow),
  };
}

const FINISHED = new Set(['Completed', 'Failed', 'Aborted']);
export const finishedItem = (q: QueueItem) => FINISHED.has(q.status);
export const passed = (t: TestRow) => t.outcome === 'Pass';
export const failedTest = (t: TestRow) => t.outcome === 'Fail' || t.outcome === 'CompileFail';

export interface Progress {
  classes: number;
  classesDone: number;
  running: string[];
  passed: number;
  failed: number;
  skipped: number;
  /** Every class is done: completed, failed or aborted. */
  finished: boolean;
  aborted: boolean;
}

export function progressOf(queue: QueueItem[], results: TestRow[]): Progress {
  return {
    classes: queue.length,
    classesDone: queue.filter(finishedItem).length,
    running: queue.filter((q) => q.status === 'Processing' || q.status === 'Preparing').map((q) => q.class),
    passed: results.filter(passed).length,
    failed: results.filter(failedTest).length,
    skipped: results.filter((t) => t.outcome === 'Skip').length,
    finished: queue.length > 0 && queue.every(finishedItem),
    aborted: queue.some((q) => q.status === 'Aborted'),
  };
}

/** "123 ms" (how sf writes times) or a number, in milliseconds. */
const ms = (v: unknown) => num(typeof v === 'string' ? v.replace(/ms$/, '') : v);

export function normalizeResult(result: unknown): RunResult {
  const r = (result ?? {}) as { summary?: Record<string, unknown>; tests?: unknown; coverage?: unknown };
  const s = r.summary ?? {};
  const summary: RunSummary = {
    outcome: str(s.outcome),
    testsRan: num(s.testsRan) ?? 0,
    passing: num(s.passing) ?? 0,
    failing: num(s.failing) ?? 0,
    skipped: num(s.skipped) ?? 0,
    passRate: str(s.passRate),
    start: str(s.testStartTime),
    executionMs: ms(s.testExecutionTime),
    totalMs: ms(s.testTotalTime),
    orgWide: num(s.orgWideCoverage),
    runCoverage: num(s.testRunCoverage),
    testRunId: str(s.testRunId),
    username: str(s.username),
  };
  const coverage = objs(r.coverage)
    .map((c) => {
      const total = num(c.totalLines) ?? 0;
      const covered = num(c.totalCovered) ?? 0;
      const id = str(c.id);
      return {
        id,
        name: str(c.name),
        trigger: id.startsWith('01q'),
        covered,
        total,
        pct: num(c.coveredPercent) ?? (total ? Math.floor((covered / total) * 100) : 0),
        lines: c.lines && typeof c.lines === 'object' ? (c.lines as Record<string, number>) : undefined,
      };
    })
    .sort((a, b) => a.pct - b.pct || a.name.localeCompare(b.name));
  return { summary, tests: objs(r.tests).map(testRow), coverage };
}

export function normalizeRuns(result: unknown): PastRun[] {
  return objs(result)
    .map((x) => ({
      id: str(x.id),
      start: str(x.start),
      end: str(x.end),
      status: str(x.status),
      classes: num(x.classes) ?? 0,
      classesDone: num(x.classesDone) ?? 0,
      methods: num(x.methods) ?? 0,
      methodsDone: num(x.methodsDone) ?? 0,
      failed: num(x.failed) ?? 0,
      testTime: num(x.testTime),
      allTests: x.allTests === true,
      user: str(x.user),
    }))
    .filter((x) => x.id);
}

export interface CoverageList {
  orgWide: number | null;
  items: CoverageRow[];
}

export function normalizeCoverage(result: unknown): CoverageList {
  const r = (result ?? {}) as { orgWide?: unknown; items?: unknown };
  const items = objs(r.items)
    .map((x) => {
      const covered = num(x.covered) ?? 0;
      const total = covered + (num(x.uncovered) ?? 0);
      return { id: str(x.id), name: str(x.name), trigger: x.trigger === true, covered, total, pct: total ? Math.floor((covered / total) * 100) : 0 };
    })
    .filter((x) => x.id && x.total > 0)
    .sort((a, b) => a.pct - b.pct || b.total - a.total);
  return { orgWide: num(r.orgWide), items };
}

/** Salesforce needs 75% coverage across the org to deploy to production, and some coverage on every trigger. */
export const DEPLOY_MIN = 75;

export function coverageTone(pct: number): 'green' | 'amber' | 'red' {
  if (pct >= DEPLOY_MIN) return 'green';
  if (pct >= 50) return 'amber';
  return 'red';
}

export interface CoverageStats {
  classes: number;
  below: number;
  uncoveredTriggers: number;
  lines: number;
  covered: number;
  /** Lines that would need tests to bring the org to 75%. */
  toTarget: number;
}

export function coverageStats(items: CoverageRow[]): CoverageStats {
  const lines = items.reduce((n, c) => n + c.total, 0);
  const covered = items.reduce((n, c) => n + c.covered, 0);
  return {
    classes: items.length,
    below: items.filter((c) => c.pct < DEPLOY_MIN).length,
    uncoveredTriggers: items.filter((c) => c.trigger && c.covered === 0).length,
    lines,
    covered,
    toTarget: Math.max(0, Math.ceil(lines * (DEPLOY_MIN / 100)) - covered),
  };
}

export interface Frame {
  text: string;
  /** "AccountService.create" */
  where: string;
  line: number | null;
  column: number | null;
}

/** "Class.AccountService.create: line 12, column 1" lines, one frame each. */
export function parseStack(stack: string): Frame[] {
  return stack
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((text) => {
      const m = /^(?:Class|Trigger)\.([\w.]+): line (\d+), column (\d+)/.exec(text);
      return { text, where: m ? m[1] : text, line: m ? Number(m[2]) : null, column: m ? Number(m[3]) : null };
    });
}

export interface ClassOutcome {
  name: string;
  tests: TestRow[];
  failed: number;
  ms: number;
}

/** Results grouped by class, classes with failures first. */
export function byClass(tests: TestRow[]): ClassOutcome[] {
  const map = new Map<string, ClassOutcome>();
  for (const t of tests) {
    const c = map.get(t.class) ?? { name: t.class, tests: [], failed: 0, ms: 0 };
    c.tests.push(t);
    if (failedTest(t)) c.failed++;
    c.ms += t.runTime ?? 0;
    map.set(t.class, c);
  }
  for (const c of map.values()) c.tests.sort((a, b) => Number(failedTest(b)) - Number(failedTest(a)) || a.method.localeCompare(b.method));
  return [...map.values()].sort((a, b) => b.failed - a.failed || a.name.localeCompare(b.name));
}

/** The slowest tests first. */
export const slowest = (tests: TestRow[], n = 10) => [...tests].filter((t) => t.runTime !== null).sort((a, b) => (b.runTime ?? 0) - (a.runTime ?? 0)).slice(0, n);
