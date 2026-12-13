// The Apex Tests page: pick test classes or run all of them, follow the run as it
// goes, then see failures with their stack traces, every result, the slowest
// tests and the code coverage of the run. A second view shows the org's coverage
// class by class, with covered and missed lines in the source.

import { ArrowLeft, Circle, CircleCheck, CircleSlash, CircleX, Copy, ListChecks, Play, RefreshCw, RotateCcw, Square, TestTubes } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { formatSeconds } from '../lib/logs';
import type { ToneKey } from '../lib/orgs';
import {
  DEPLOY_MIN,
  byClass,
  coverageStats,
  coverageTone,
  failedTest,
  normalizeClasses,
  normalizeCoverage,
  normalizeProgress,
  normalizeResult,
  normalizeRuns,
  parseStack,
  passed,
  progressOf,
  slowest,
  type CoverageList,
  type CoverageRow,
  type PastRun,
  type QueueItem,
  type RunResult,
  type TestClass,
  type TestRow,
} from '../lib/tests';
import { errorText, type Org } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { cmd, useRequest, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { useTick } from './Overlays';
import { NoConnection, PageShell, Placeholder, RunError, Working, useCopy, useRemembered } from './Page';
import { Badge, Meter, SearchField, Section, Select, StatCard, Tabs, ago, stamp } from './Panels';
import { IconButton, PrimaryButton, SecondaryButton, Spinner } from './ui';

const POLL_MS = 3000;

interface Run {
  org: string;
  id: string | null;
  /** Class names, or null for all tests. */
  classes: string[] | null;
  started: number;
  phase: 'starting' | 'running' | 'finishing' | 'done' | 'error';
  queue: QueueItem[];
  live: TestRow[];
  result: RunResult | null;
  error: unknown;
  stopping: boolean;
  /** A run from the org's history rather than one started here. */
  past?: boolean;
}

interface Prefs {
  view: 'runs' | 'coverage';
  tab: 'failures' | 'tests' | 'coverage' | 'slowest';
}

const loadPrefs = (v: unknown): Prefs => {
  const r = (v ?? {}) as Partial<Prefs>;
  return { view: r.view === 'coverage' ? 'coverage' : 'runs', tab: (['failures', 'tests', 'coverage', 'slowest'] as const).includes(r.tab as Prefs['tab']) ? (r.tab as Prefs['tab']) : 'failures' };
};

/** A test's time: "917 ms" under a second, "1.13 s" above. */
const testTime = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : formatSeconds(ms));
const pctText = (n: number | null) => (n === null ? '–' : `${Math.round(n)}%`);
const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function TestsView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const org = active?.username ?? null;
  const orgRef = useRef(org);
  orgRef.current = org;
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.tests', loadPrefs);
  const [classes, setClasses] = useState<{ org: string; list: TestClass[]; all: number } | null>(null);
  const [classesError, setClassesError] = useState<unknown>(null);
  const [loadingClasses, setLoadingClasses] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [run, setRun] = useState<Run | null>(null);
  const [past, setPast] = useState<{ org: string; runs: PastRun[] } | null>(null);
  const [coverage, setCoverage] = useState<{ org: string; data: CoverageList } | null>(null);
  const [coverageError, setCoverageError] = useState<unknown>(null);
  const [loadingCoverage, setLoadingCoverage] = useState(false);
  const runRef = useRef(run);
  runRef.current = run;

  const loadClasses = useCallback(async () => {
    if (!active) return;
    const who = active.username;
    setLoadingClasses(true);
    setClassesError(null);
    try {
      const r = await act.tool(active, cmd.testClasses(active.target), (b, target) => b.testClasses(target));
      if (orgRef.current !== who) return;
      const c = normalizeClasses(r.result);
      setClasses({ org: who, list: c.classes, all: c.allClasses });
    } catch (e) {
      if (orgRef.current === who) setClassesError(e);
    } finally {
      setLoadingClasses(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.username]);

  const loadPast = useCallback(async () => {
    if (!active) return;
    const who = active.username;
    try {
      const r = await act.tool(active, cmd.testRuns(active.target), (b, target) => b.testRuns(target), true);
      if (orgRef.current === who) setPast({ org: who, runs: normalizeRuns(r.result) });
    } catch {
      if (orgRef.current === who) setPast({ org: who, runs: [] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.username]);

  const loadCoverage = useCallback(async () => {
    if (!active) return;
    const who = active.username;
    setLoadingCoverage(true);
    setCoverageError(null);
    try {
      const r = await act.tool(active, cmd.coverage(active.target), (b, target) => b.coverageList(target));
      if (orgRef.current === who) setCoverage({ org: who, data: normalizeCoverage(r.result) });
    } catch (e) {
      if (orgRef.current === who) setCoverageError(e);
    } finally {
      setLoadingCoverage(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.username]);

  useEffect(() => {
    setPicked(new Set());
    setSearch('');
  }, [org]);

  useEffect(() => {
    if (!visible || !org) return;
    if (classes?.org !== org && !loadingClasses) loadClasses();
    if (past?.org !== org) loadPast();
    if (prefs.view === 'coverage' && coverage?.org !== org && !loadingCoverage) loadCoverage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, org, prefs.view]);

  // Follow a run: its queue every few seconds, then the full results.
  useEffect(() => {
    if (!run || run.phase !== 'running' || !run.id || !active || run.org !== active.username) return;
    let stop = false;
    const id = run.id;
    const tick = async () => {
      try {
        const r = await act.tool(active, cmd.testProgress(active.target, id), (b, target) => b.testProgress(target, id), true);
        if (stop) return;
        const p = normalizeProgress(r.result);
        const done = progressOf(p.queue, p.results).finished;
        setRun((prev) => (prev && prev.id === id ? { ...prev, queue: p.queue, live: p.results, phase: done ? 'finishing' : prev.phase } : prev));
        if (done) finish(id);
      } catch {
        /* the next check tries again */
      }
    };
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, run?.phase, active?.username]);

  const finish = async (id: string) => {
    if (!active) return;
    try {
      const r = await act.tool(active, cmd.testResult(active.target, id), (b, target) => b.testResult(target, id));
      const result = normalizeResult(r.result);
      const fromHistory = runRef.current?.id === id && !!runRef.current.past;
      // A run from the history runs again on the classes it ran.
      setRun((prev) => (prev && prev.id === id ? { ...prev, phase: 'done', result, classes: prev.past && prev.classes !== null ? [...new Set(result.tests.map((x) => x.class))] : prev.classes } : prev));
      if (fromHistory) return;
      loadPast();
      // Coverage changed with this run.
      setCoverage(null);
      const failures = result.tests.filter(failedTest).length;
      act.toast(failures ? `${failures} of ${result.tests.length} tests failed` : `All ${result.tests.length} tests passed`, failures ? 'error' : 'ok');
    } catch (e) {
      setRun((prev) => (prev && prev.id === id ? { ...prev, phase: 'error', error: e } : prev));
    }
  };

  const start = async (names: string[] | null) => {
    if (!active) return;
    const who = active.username;
    setRun({ org: who, id: null, classes: names, started: Date.now(), phase: 'starting', queue: [], live: [], result: null, error: null, stopping: false });
    savePrefs({ view: 'runs', tab: 'failures' });
    try {
      const r = await act.tool(active, cmd.testRun(active.target, names ?? [], names === null), (b, target) => b.testRun(target, names ?? [], names === null));
      const id = (r.result as { testRunId?: string })?.testRunId ?? null;
      setRun((prev) => (prev && prev.org === who && prev.phase === 'starting' ? { ...prev, id, phase: id ? 'running' : 'error', error: id ? null : new Error('Salesforce didn’t start the run.') } : prev));
    } catch (e) {
      setRun((prev) => (prev && prev.phase === 'starting' ? { ...prev, phase: 'error', error: e } : prev));
    }
  };

  // "Run all tests" from the command palette.
  useRequest('tests', (r) => {
    if (r.what !== 'runAllTests' || !active) return;
    const now = runRef.current;
    if (now && now.org === active.username && (now.phase === 'starting' || now.phase === 'running' || now.phase === 'finishing')) act.toast('Tests are already running here. Wait for this run to finish.');
    else start(null);
  });

  const abort = async () => {
    const r = runRef.current;
    if (!active || !r?.id) return;
    const id = r.id;
    setRun((prev) => (prev ? { ...prev, stopping: true } : prev));
    try {
      await act.tool(active, cmd.testAbort(active.target), (b, target) => b.testAbort(target, id));
      act.toast('Stopping the run. Tests already running finish first.');
    } catch (e) {
      act.toast(`Couldn’t stop the run: ${errorText(e)}`, 'error');
      setRun((prev) => (prev ? { ...prev, stopping: false } : prev));
    }
  };

  const openPast = async (p: PastRun) => {
    if (!active) return;
    const who = active.username;
    const running = p.status !== 'Completed' && p.status !== 'Failed' && p.status !== 'Aborted';
    setRun({ org: who, id: p.id, classes: p.allTests ? null : [], started: Date.parse(p.start) || Date.now(), phase: running ? 'running' : 'finishing', queue: [], live: [], result: null, error: null, stopping: false, past: true });
    if (!running) finish(p.id);
  };

  const currentRun = run && run.org === org ? run : null;
  const outcomeOf = useOutcomes(currentRun);

  if (!active) {
    return (
      <PageShell visible={visible} title="Apex Tests" org={null}>
        <NoConnection Icon={TestTubes} what="run its Apex tests" />
      </PageShell>
    );
  }

  const list = classes && classes.org === org ? classes.list : [];
  const q = search.trim().toLowerCase();
  const shownClasses = q ? list.filter((c) => c.name.toLowerCase().includes(q)) : list;
  const methods = list.reduce((n, c) => n + c.methods, 0);
  const pickedList = list.filter((c) => picked.has(c.name)).map((c) => c.name);
  const busy = !!run && run.org === org && (run.phase === 'starting' || run.phase === 'running' || run.phase === 'finishing');
  const allPicked = shownClasses.length > 0 && shownClasses.every((c) => picked.has(c.name));

  const right = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <Tabs
        label="View"
        value={prefs.view}
        onChange={(v) => savePrefs({ view: v })}
        items={[
          { key: 'runs', label: 'Test runs' },
          { key: 'coverage', label: 'Code coverage' },
        ]}
      />
      <PrimaryButton onClick={() => start(null)} disabled={busy} title="Runs every test in the org except those from installed packages" style={{ height: 32 }}>
        <Play size={13} strokeWidth={2.4} fill="currentColor" aria-hidden />
        Run all tests
      </PrimaryButton>
    </div>
  );

  return (
    <PageShell visible={visible} title="Apex Tests" org={active} right={right}>
      {prefs.view === 'coverage' ? (
        <CoverageView org={active} data={coverage && coverage.org === org ? coverage.data : null} loading={loadingCoverage} error={coverageError} onRefresh={loadCoverage} />
      ) : (
        <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 12, padding: '0 18px 14px' }}>
          {/* Test classes */}
          <div style={{ flex: '0 1 340px', minWidth: 270, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <SearchField value={search} onChange={setSearch} placeholder="Find a test class" width="100%" />
                <IconButton label="Find test classes again" {...refreshProps(mac, 'Find test classes again')} onClick={loadClasses} disabled={loadingClasses} style={{ width: 28, height: 28 }}>
                  {loadingClasses ? <Spinner size={13} /> : <RefreshCw size={14} strokeWidth={2} />}
                </IconButton>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 36, padding: '0 8px 0 12px', borderBottom: `1px solid ${t.divider}`, fontSize: 12.5, color: t.text2 }}>
              <input
                type="checkbox"
                aria-label="Select all shown test classes"
                checked={allPicked}
                disabled={!shownClasses.length}
                onChange={() =>
                  setPicked((p) => {
                    const n = new Set(p);
                    shownClasses.forEach((c) => (allPicked ? n.delete(c.name) : n.add(c.name)));
                    return n;
                  })
                }
                style={{ margin: 0, accentColor: t.accent }}
              />
              <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{pickedList.length ? `${pickedList.length} selected` : classes ? `${list.length} classes · ${methods} tests` : ''}</span>
              <PrimaryButton onClick={() => start(pickedList)} disabled={!pickedList.length || busy} style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}>
                <Play size={11} strokeWidth={2.4} fill="currentColor" aria-hidden />
                Run{pickedList.length ? ` ${pickedList.length}` : ''}
              </PrimaryButton>
            </div>
            <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
              {classesError !== null ? (
                <div style={{ padding: 10 }}>
                  <RunError error={classesError} org={active} />
                </div>
              ) : !classes || classes.org !== org ? (
                <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
                  <Spinner size={12} />
                  Finding test classes…
                </span>
              ) : !list.length ? (
                <Placeholder>No test classes found. sfDesk lists the org’s own classes that have @isTest methods, including those in the org’s namespace. Tests inside installed packages aren’t listed; their source is hidden.</Placeholder>
              ) : !shownClasses.length ? (
                <Placeholder>No test class matches “{search.trim()}”.</Placeholder>
              ) : (
                shownClasses.map((c) => {
                  const o = outcomeOf(c.name);
                  return (
                    <label key={c.name} className="od-row" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px', borderBottom: `1px solid ${t.divider}`, cursor: 'default' }}>
                      <input
                        type="checkbox"
                        checked={picked.has(c.name)}
                        onChange={() =>
                          setPicked((p) => {
                            const n = new Set(p);
                            if (n.has(c.name)) n.delete(c.name);
                            else n.add(c.name);
                            return n;
                          })
                        }
                        style={{ margin: 0, accentColor: t.accent }}
                      />
                      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.name}</span>
                        <span style={{ fontSize: 12, color: t.text2 }}>
                          {c.methods} {c.methods === 1 ? 'test' : 'tests'}
                        </span>
                      </span>
                      {o && <OutcomeIcon state={o} />}
                    </label>
                  );
                })
              )}
            </div>
            {classes && classes.org === org && classes.all > list.length && <div style={{ padding: '7px 12px', borderTop: `1px solid ${t.divider}`, fontSize: 11.5, color: t.text2 }}>{(classes.all - list.length).toLocaleString()} other classes have no test methods.</div>}
          </div>

          {/* The run */}
          <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
            <RunPanel org={active} run={currentRun} past={past && past.org === org ? past.runs : null} prefs={prefs} savePrefs={savePrefs} onAbort={abort} onRunAgain={start} onOpenPast={openPast} onClear={() => setRun(null)} />
          </div>
        </div>
      )}
    </PageShell>
  );
}

type Outcome = 'pass' | 'fail' | 'running' | 'queued' | 'aborted';

/** Each class's state in the current run, for the class list. */
function useOutcomes(run: Run | null): (name: string) => Outcome | null {
  return useMemo(() => {
    const map = new Map<string, Outcome>();
    if (run) {
      for (const q of run.queue) {
        map.set(q.class, q.status === 'Aborted' ? 'aborted' : q.status === 'Processing' || q.status === 'Preparing' ? 'running' : q.status === 'Completed' || q.status === 'Failed' ? 'pass' : 'queued');
      }
      const tests = run.result?.tests ?? run.live;
      for (const tr of tests) if (failedTest(tr)) map.set(tr.class, 'fail');
      for (const tr of tests) if (!map.has(tr.class)) map.set(tr.class, 'pass');
    }
    return (name: string) => map.get(name) ?? null;
  }, [run]);
}

function OutcomeIcon({ state, size = 15 }: { state: Outcome; size?: number }) {
  const { t, tone } = useUi();
  if (state === 'running') return <Spinner size={size - 3} />;
  const map: Record<Exclude<Outcome, 'running'>, [typeof Circle, string, string]> = {
    pass: [CircleCheck, tone('green')[2], 'Passed'],
    fail: [CircleX, tone('red')[2], 'Failed'],
    queued: [Circle, t.text2, 'Waiting'],
    aborted: [CircleSlash, t.text2, 'Stopped'],
  };
  const [Icon, color, label] = map[state];
  return <Icon size={size} strokeWidth={2.2} color={color} aria-label={label} style={{ flex: '0 0 auto' }} />;
}

function RunPanel({ org, run, past, prefs, savePrefs, onAbort, onRunAgain, onOpenPast, onClear }: { org: Org; run: Run | null; past: PastRun[] | null; prefs: Prefs; savePrefs: (p: Partial<Prefs>) => void; onAbort: () => void; onRunAgain: (names: string[] | null) => void; onOpenPast: (p: PastRun) => void; onClear: () => void }) {
  const { t } = useUi();
  if (!run) {
    return (
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 18, padding: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '26px 16px 8px', textAlign: 'center', color: t.text2 }}>
          <TestTubes size={30} strokeWidth={1.6} aria-hidden />
          <strong style={{ fontSize: 14, color: t.text }}>Pick test classes and press Run, or run all tests</strong>
          <span style={{ maxWidth: 420, fontSize: 12.5, lineHeight: 1.5 }}>Tests run in {org.name} and don’t change its data. You’ll see each class as it finishes, then failures with their stack traces, the slowest tests and the code coverage of the run.</span>
        </div>
        <PastRuns runs={past} onOpen={onOpenPast} />
      </div>
    );
  }
  if (run.phase === 'error') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14 }}>
        <RunError error={run.error} org={org} />
        <div>
          <SecondaryButton onClick={onClear} style={{ height: 28, fontSize: 12.5 }}>
            <ArrowLeft size={13} strokeWidth={2} aria-hidden />
            Back
          </SecondaryButton>
        </div>
      </div>
    );
  }
  if (run.phase !== 'done' || !run.result) return <Progress run={run} onAbort={onAbort} onClear={onClear} />;
  return <Results org={org} run={run} result={run.result} prefs={prefs} savePrefs={savePrefs} onRunAgain={onRunAgain} onClear={onClear} />;
}

function PastRuns({ runs, onOpen }: { runs: PastRun[] | null; onOpen: (p: PastRun) => void }) {
  const { t } = useUi();
  if (!runs) return null;
  return (
    <Section title="Recent runs in this org" aside={runs.length ? 'From sfDesk and any other tool' : undefined}>
      {!runs.length ? (
        <span style={{ fontSize: 12.5, color: t.text2 }}>No test runs yet.</span>
      ) : (
        <div style={{ borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
          {runs.slice(0, 12).map((p, i) => {
            const done = p.status === 'Completed' || p.status === 'Failed' || p.status === 'Aborted';
            return (
              <button key={p.id} type="button" className="od-act" onClick={() => onOpen(p)} style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '8px 12px', border: 0, borderTop: i ? `1px solid ${t.divider}` : 0, background: 'transparent', color: t.text, textAlign: 'left' }}>
                <OutcomeIcon state={!done ? 'running' : p.status === 'Aborted' ? 'aborted' : p.failed ? 'fail' : 'pass'} />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>
                    {p.allTests ? 'All tests' : `${p.classes} ${p.classes === 1 ? 'class' : 'classes'}`} · {p.methodsDone.toLocaleString()} tests{p.failed ? `, ${p.failed} failed` : ''}
                  </span>
                  <span style={{ fontSize: 12, color: t.text2 }} title={stamp(p.start)}>
                    {p.user} · {ago(p.start)}
                    {p.testTime !== null ? ` · ${formatSeconds(p.testTime)}` : ''}
                    {!done ? ' · running' : p.status === 'Aborted' ? ' · stopped' : ''}
                  </span>
                </span>
                <span style={{ fontSize: 12, color: t.accentText, fontWeight: 600 }}>Open</span>
              </button>
            );
          })}
        </div>
      )}
    </Section>
  );
}

/** Back to the recent runs, at the top left like other back buttons. */
function BackToRuns({ onClick }: { onClick: () => void }) {
  return (
    <IconButton label="Back to recent runs" onClick={onClick} style={{ flex: '0 0 auto', width: 28, height: 28 }}>
      <ArrowLeft size={15} strokeWidth={2} />
    </IconButton>
  );
}

function Progress({ run, onAbort, onClear }: { run: Run; onAbort: () => void; onClear: () => void }) {
  const { t, tone } = useUi();
  useTick(1000);
  const p = progressOf(run.queue, run.live);
  const failures = run.live.filter(failedTest);
  const [, red] = tone('red');
  // A run reopened from the history names its classes once the first check
  // has read its queue.
  const count = run.past ? p.classes : run.classes?.length;
  const what = run.classes === null && !run.past ? 'all tests' : count ? `${count.toLocaleString()} ${count === 1 ? 'class' : 'classes'}` : 'tests';
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14, borderBottom: `1px solid ${t.divider}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {run.past && <BackToRuns onClick={onClear} />}
          <Spinner size={14} />
          <strong role="status" style={{ flex: 1, fontSize: 14 }}>
            {run.phase === 'starting' ? `Starting ${what}…` : run.phase === 'finishing' ? 'Collecting results and coverage…' : run.stopping ? 'Stopping…' : `Running ${what}`}
          </strong>
          <span style={{ fontSize: 12.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{clock(Date.now() - run.started)}</span>
          {run.phase === 'running' && (
            <SecondaryButton onClick={onAbort} disabled={run.stopping} style={{ height: 28, fontSize: 12.5 }}>
              <Square size={11} strokeWidth={2.4} fill="currentColor" aria-hidden />
              Stop run
            </SecondaryButton>
          )}
        </div>
        <Meter value={p.classes ? p.classesDone / p.classes : 0} tone={p.failed ? 'red' : 'accent'} height={6} label="Classes finished" />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px', fontSize: 12.5, color: t.text2 }}>
          <span>
            {p.classesDone} of {p.classes || '…'} classes done
          </span>
          <span style={{ color: p.passed ? tone('green')[1] : undefined }}>{p.passed} passed</span>
          <span style={{ color: p.failed ? red : undefined, fontWeight: p.failed ? 700 : undefined }}>{p.failed} failed</span>
        </div>
        <span style={{ fontSize: 12, color: t.text2 }}>Tests run in the org. You can use other pages meanwhile; sfDesk keeps checking.</span>
      </div>
      {run.phase === 'starting' && <Working />}
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        {failures.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px 4px' }}>
            {failures.map((f) => (
              <Failure key={`${f.class}.${f.method}`} test={f} compact />
            ))}
          </div>
        )}
        {run.queue.map((q) => (
          <div key={q.classId || q.class} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 14px', borderBottom: `1px solid ${t.divider}`, fontSize: 13 }}>
            <OutcomeIcon state={q.status === 'Aborted' ? 'aborted' : q.status === 'Processing' || q.status === 'Preparing' ? 'running' : q.status === 'Failed' ? 'fail' : q.status === 'Completed' ? (run.live.some((x) => x.class === q.class && failedTest(x)) ? 'fail' : 'pass') : 'queued'} />
            <span style={{ flex: 1, minWidth: 0, fontWeight: 500 }}>{q.class}</span>
            <span style={{ fontSize: 12, color: t.text2 }}>{q.status === 'Processing' ? 'Running' : q.status === 'Holding' ? 'Waiting' : q.status}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Failure({ test, compact }: { test: TestRow; compact?: boolean }) {
  const { t, tone } = useUi();
  const copy = useCopy();
  const [bg, fg] = tone('red');
  const frames = parseStack(test.stackTrace);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 12px', borderRadius: t.bannerRadius, background: bg, color: fg, fontSize: 12.5, lineHeight: 1.45 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <CircleX size={15} strokeWidth={2.2} aria-hidden style={{ flex: '0 0 auto', marginTop: 2 }} />
        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>
          <strong>
            {test.class}.{test.method}
          </strong>
          <span style={{ display: 'block', color: t.text }}>{test.message || 'Failed with no message.'}</span>
        </span>
        {!compact && (
          <button type="button" onClick={() => copy(`${test.class}.${test.method}\n${test.message}\n${test.stackTrace}`, 'the failure')} title="Copy the failure" aria-label="Copy the failure" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 24, border: 0, borderRadius: 6, background: 'rgba(127,127,127,0.16)', color: 'inherit' }}>
            <Copy size={13} strokeWidth={2} />
          </button>
        )}
      </div>
      {frames.length > 0 && (
        <ol style={{ listStyle: 'none', margin: '0 0 0 23px', padding: 0, display: 'flex', flexDirection: 'column', gap: 2, fontFamily: t.mono, fontSize: 11.5, color: t.text2, userSelect: 'text', WebkitUserSelect: 'text' }}>
          {frames.map((f, i) => (
            <li key={i} style={{ overflowWrap: 'anywhere' }}>
              <span style={{ color: i === 0 ? t.text : undefined, fontWeight: i === 0 ? 600 : undefined }}>{f.where}</span>
              {f.line !== null && <span> · line {f.line}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Results({ org, run, result, prefs, savePrefs, onRunAgain, onClear }: { org: Org; run: Run; result: RunResult; prefs: Prefs; savePrefs: (p: Partial<Prefs>) => void; onRunAgain: (names: string[] | null) => void; onClear: () => void }) {
  const { t, tone } = useUi();
  const s = result.summary;
  const failures = result.tests.filter(failedTest);
  const groups = useMemo(() => byClass(result.tests), [result.tests]);
  const slow = useMemo(() => slowest(result.tests, 12), [result.tests]);
  const failedClasses = [...new Set(failures.map((f) => f.class))];
  const ok = !failures.length;
  const aborted = run.queue.some((q) => q.status === 'Aborted') || s.outcome === 'Aborted';
  const [bg, fg] = tone(!ok ? 'red' : aborted ? 'amber' : 'green');
  const n = result.tests.length.toLocaleString();
  const tab = prefs.tab === 'failures' && ok ? 'tests' : prefs.tab;
  const total = s.totalMs ?? s.executionMs;
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14, borderBottom: `1px solid ${t.divider}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <BackToRuns onClick={onClear} />
        <div role="status" style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 10px', padding: '9px 12px', borderRadius: t.bannerRadius, background: bg, color: fg, fontSize: 13 }}>
          {!ok ? <CircleX size={16} strokeWidth={2.2} aria-hidden /> : aborted ? <CircleSlash size={16} strokeWidth={2.2} aria-hidden /> : <CircleCheck size={16} strokeWidth={2.2} aria-hidden />}
          <span title={s.start ? stamp(s.start) : undefined} style={{ flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            <strong>{aborted ? 'Run stopped' : ok ? (result.tests.length ? `All ${n} tests passed` : 'No tests ran') : `${failures.length.toLocaleString()} of ${n} tests failed`}</strong>
            {aborted ? ` · ${result.tests.length ? (ok ? `${n} ${result.tests.length === 1 ? 'test' : 'tests'} ran, all passed` : `${failures.length.toLocaleString()} of ${n} failed`) : 'no tests ran'}` : ''}
            <span style={{ opacity: 0.85 }}>
              {' '}
              · {s.start ? stamp(s.start) : ''}
              {total !== null ? ` · ${formatSeconds(total)}` : ''}
            </span>
          </span>
          <span style={{ display: 'flex', gap: 6 }}>
            {!ok && (
              <SecondaryButton onClick={() => onRunAgain(failedClasses)} style={{ height: 28, fontSize: 12.5 }}>
                <RotateCcw size={13} strokeWidth={2} aria-hidden />
                Run failed classes again
              </SecondaryButton>
            )}
            {(run.classes === null || run.classes.length > 0) && (
              <SecondaryButton onClick={() => onRunAgain(run.classes)} title={run.classes === null ? 'Run every test again' : `Run ${run.classes.length === 1 ? 'this class' : `these ${run.classes.length} classes`} again`} style={{ height: 28, fontSize: 12.5 }}>
                <RotateCcw size={13} strokeWidth={2} aria-hidden />
                Run again
              </SecondaryButton>
            )}
          </span>
        </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 10 }}>
          <StatCard label="Tests" value={s.testsRan.toLocaleString()} sub={`${groups.length} ${groups.length === 1 ? 'class' : 'classes'}`} />
          <StatCard label="Pass rate" value={s.passRate || `${result.tests.length ? Math.round((result.tests.filter(passed).length / result.tests.length) * 100) : 0}%`} tone={ok ? 'green' : 'red'} sub={`${s.passing} passed · ${s.failing} failed`} />
          <StatCard label="Run coverage" value={pctText(s.runCoverage)} tone={s.runCoverage !== null ? coverageTone(s.runCoverage) : undefined} sub={`${result.coverage.length} ${result.coverage.length === 1 ? 'class' : 'classes'} touched`} />
          <StatCard label="Org-wide" value={pctText(s.orgWide)} tone={s.orgWide !== null ? coverageTone(s.orgWide) : undefined} sub={s.orgWide !== null && s.orgWide < DEPLOY_MIN ? `Below the ${DEPLOY_MIN}% deploys need` : `Deploys need ${DEPLOY_MIN}%`} />
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
        <Tabs
          label="Show"
          value={tab}
          onChange={(v) => savePrefs({ tab: v })}
          items={[
            ...(ok ? [] : [{ key: 'failures' as const, label: 'Failures', count: failures.length, tone: 'red' as ToneKey }]),
            { key: 'tests' as const, label: 'All tests', count: result.tests.length },
            { key: 'coverage' as const, label: 'Coverage', count: result.coverage.length },
            { key: 'slowest' as const, label: 'Slowest' },
          ]}
        />
      </div>
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        {tab === 'failures' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 14 }}>
            {failures.map((f) => (
              <Failure key={`${f.class}.${f.method}`} test={f} />
            ))}
          </div>
        )}
        {tab === 'tests' && <AllTests groups={groups} />}
        {tab === 'coverage' && <RunCoverage org={org} rows={result.coverage} />}
        {tab === 'slowest' && <Slowest tests={slow} />}
      </div>
    </div>
  );
}

function AllTests({ groups }: { groups: ReturnType<typeof byClass> }) {
  const { t, tone } = useUi();
  const [show, setShow] = useState<'all' | 'failed' | 'passed'>('all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<Set<string>>(() => new Set(groups.filter((g) => g.failed).map((g) => g.name)));
  const q = search.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, tests: g.tests.filter((x) => (show === 'all' || (show === 'failed') === failedTest(x)) && (!q || `${g.name}.${x.method}`.toLowerCase().includes(q))) }))
    .filter((g) => g.tests.length);
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderBottom: `1px solid ${t.divider}` }}>
        <SearchField value={search} onChange={setSearch} placeholder="Find a test" width="100%" />
        <Select
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: 'all', label: 'All results' },
            { value: 'failed', label: 'Failed' },
            { value: 'passed', label: 'Passed' },
          ]}
          width={130}
        />
      </div>
      {!shown.length && <Placeholder>No tests match.</Placeholder>}
      {shown.map((g) => {
        const isOpen = open.has(g.name) || !!q || show !== 'all';
        return (
          <div key={g.name} style={{ borderBottom: `1px solid ${t.divider}` }}>
            <button
              type="button"
              className="od-act"
              aria-expanded={isOpen}
              onClick={() =>
                setOpen((p) => {
                  const n = new Set(p);
                  if (n.has(g.name)) n.delete(g.name);
                  else n.add(g.name);
                  return n;
                })
              }
              style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '8px 14px', border: 0, background: 'transparent', color: t.text, textAlign: 'left' }}
            >
              <OutcomeIcon state={g.failed ? 'fail' : 'pass'} />
              <strong style={{ flex: 1, minWidth: 0, fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{g.name}</strong>
              {g.failed > 0 && <Badge tone="red">{g.failed} failed</Badge>}
              <span style={{ fontSize: 12, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
                {g.tests.length} {g.tests.length === 1 ? 'test' : 'tests'} · {formatSeconds(g.ms)}
              </span>
            </button>
            {isOpen &&
              g.tests.map((x) => (
                <div key={x.method} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '5px 14px 5px 40px', fontSize: 12.5 }}>
                  <OutcomeIcon state={failedTest(x) ? 'fail' : x.outcome === 'Skip' ? 'aborted' : 'pass'} size={13} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ fontFamily: t.mono, fontSize: 12 }}>{x.method}</span>
                    {failedTest(x) && x.message && <span style={{ display: 'block', color: tone('red')[1], overflowWrap: 'anywhere' }}>{x.message}</span>}
                  </span>
                  <span style={{ color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{x.runTime !== null ? testTime(x.runTime) : ''}</span>
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}

function Slowest({ tests }: { tests: TestRow[] }) {
  const { t } = useUi();
  const max = tests[0]?.runTime ?? 0;
  if (!tests.length) return <Placeholder>No run times in these results.</Placeholder>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14 }}>
      <span style={{ fontSize: 12.5, color: t.text2 }}>The tests that took longest. Slow tests often create too much data or make queries in loops.</span>
      {tests.map((x) => (
        <div key={`${x.class}.${x.method}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ display: 'flex', gap: 10, fontSize: 12.5 }}>
            <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              <strong style={{ fontWeight: 600 }}>{x.class}</strong>.{x.method}
            </span>
            <span style={{ color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{testTime(x.runTime ?? 0)}</span>
          </span>
          <Meter value={max ? (x.runTime ?? 0) / max : 0} tone={failedTest(x) ? 'red' : 'accent'} height={5} />
        </div>
      ))}
    </div>
  );
}

/** Coverage rows with a bar, and the source of the one picked. */
function CoverageRows({ rows, picked, onPick }: { rows: CoverageRow[]; picked: string | null; onPick: (id: string) => void }) {
  const { t, selBg } = useUi();
  const box = useRef<HTMLDivElement | null>(null);
  // Arrow keys move through the list, like the other lists in the app.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const at = rows.findIndex((r) => r.id === picked);
    const next = rows[Math.max(0, Math.min(rows.length - 1, at < 0 ? 0 : at + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    onPick(next.id);
    box.current?.querySelector(`[data-id="${next.id}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <div ref={box} role="listbox" aria-label="Classes and triggers" tabIndex={0} onKeyDown={onKey} style={{ outline: 'none' }}>
      {rows.map((c) => {
        const on = c.id === picked;
        return (
          <div key={c.id} data-id={c.id} role="option" aria-selected={on} className={on ? undefined : 'od-row'} onClick={() => onPick(c.id)} style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 14px', borderBottom: `1px solid ${t.divider}`, background: on ? selBg : undefined, cursor: 'default' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.name}</span>
              {c.trigger && <Badge tone="slate">Trigger</Badge>}
              <Badge tone={coverageTone(c.pct)}>{c.pct}%</Badge>
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ flex: 1 }}>
                <Meter value={c.pct / 100} tone={coverageTone(c.pct)} height={5} />
              </span>
              <span style={{ fontSize: 11.5, color: t.text2, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {c.covered.toLocaleString()} / {c.total.toLocaleString()} lines
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

type Source = { id: string; state: 'loading' } | { id: string; state: 'ready'; name: string; body: string; covered: number[]; uncovered: number[] } | { id: string; state: 'error'; error: unknown };

/** Loads a class's source and the org's coverage of it, once per id. */
function useSource(org: Org, id: string | null): Source | null {
  const { act } = useStore();
  const cache = useRef(new Map<string, Source>());
  const [src, setSrc] = useState<Source | null>(null);
  useEffect(() => {
    if (!id) {
      setSrc(null);
      return;
    }
    const hit = cache.current.get(id);
    if (hit && hit.state === 'ready') {
      setSrc(hit);
      return;
    }
    setSrc({ id, state: 'loading' });
    act
      .tool(org, cmd.coverageOf(org.target, id), (b, target) => b.coverageDetail(target, id))
      .then((r) => {
        const x = (r.result ?? {}) as { name?: string; body?: string; covered?: number[]; uncovered?: number[] };
        const ready: Source = { id, state: 'ready', name: x.name ?? '', body: x.body ?? '', covered: Array.isArray(x.covered) ? x.covered : [], uncovered: Array.isArray(x.uncovered) ? x.uncovered : [] };
        cache.current.set(id, ready);
        setSrc((p) => (p?.id === id ? ready : p));
      })
      .catch((e) => setSrc((p) => (p?.id === id ? { id, state: 'error', error: e } : p)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, org.username]);
  return src;
}

function RunCoverage({ org, rows }: { org: Org; rows: CoverageRow[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const src = useSource(org, picked);
  const row = rows.find((r) => r.id === picked);
  if (!rows.length) return <Placeholder>This run has no coverage. sf collects it only when tests touch the org’s own classes and triggers.</Placeholder>;
  if (row) {
    // The run's own lines when it has them; the org's otherwise.
    const lines = row.lines ? { covered: Object.keys(row.lines).filter((k) => row.lines?.[k] === 1).map(Number), uncovered: Object.keys(row.lines).filter((k) => row.lines?.[k] === 0).map(Number) } : null;
    return <SourceView src={src} name={row.name} pct={row.pct} lines={lines} onBack={() => setPicked(null)} org={org} />;
  }
  return <CoverageRows rows={rows} picked={picked} onPick={setPicked} />;
}

function SourceView({ src, name, pct, lines, onBack, org }: { src: Source | null; name: string; pct: number; lines: { covered: number[]; uncovered: number[] } | null; onBack?: () => void; org: Org }) {
  const { t, tone, dark } = useUi();
  const box = useRef<HTMLDivElement | null>(null);
  const [gap, setGap] = useState(-1);
  const ready = src?.state === 'ready' ? src : null;
  const covered = useMemo(() => new Set(lines?.covered ?? ready?.covered ?? []), [lines, ready]);
  const uncovered = useMemo(() => [...new Set(lines?.uncovered ?? ready?.uncovered ?? [])].sort((a, b) => a - b), [lines, ready]);
  const missed = useMemo(() => new Set(uncovered), [uncovered]);
  useEffect(() => setGap(-1), [src?.id]);
  const nextGap = () => {
    if (!uncovered.length) return;
    const i = (gap + 1) % uncovered.length;
    setGap(i);
    box.current?.querySelector(`[data-line="${uncovered[i]}"]`)?.scrollIntoView({ block: 'center' });
  };
  const okBg = dark ? 'rgba(48,209,88,0.13)' : 'rgba(36,138,61,0.09)';
  const badBg = dark ? 'rgba(255,69,58,0.17)' : 'rgba(224,68,58,0.11)';
  const [, okFg, okDot] = tone('green');
  const [, badFg, badDot] = tone('red');
  const rows = ready ? ready.body.replace(/\r\n?/g, '\n').split('\n') : [];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px', padding: '8px 14px', borderBottom: `1px solid ${t.divider}` }}>
        {onBack && (
          <IconButton label="Back to the list" onClick={onBack} style={{ width: 28, height: 28 }}>
            <ArrowLeft size={15} strokeWidth={2} />
          </IconButton>
        )}
        <strong style={{ fontSize: 14 }}>{name}</strong>
        <Badge tone={coverageTone(pct)}>{pct}%</Badge>
        <span style={{ flex: 1 }} />
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: okFg }}>
          <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: okDot }} />
          {covered.size.toLocaleString()} covered
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: badFg }}>
          <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: badDot }} />
          {uncovered.length.toLocaleString()} not covered
        </span>
        <SecondaryButton onClick={nextGap} disabled={!uncovered.length || !ready} style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}>
          Next gap{gap >= 0 ? ` (${gap + 1}/${uncovered.length})` : ''}
        </SecondaryButton>
      </div>
      <div ref={box} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        {!src || src.state === 'loading' ? (
          <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
            <Spinner size={12} />
            Reading the source from {org.name}…
          </span>
        ) : src.state === 'error' ? (
          <div style={{ padding: 14 }}>
            <RunError error={src.error} org={org} />
          </div>
        ) : (
          <div style={{ padding: '6px 0', fontFamily: t.mono, fontSize: 12, lineHeight: '19px', userSelect: 'text', WebkitUserSelect: 'text' }}>
            {rows.map((text, i) => {
              const n = i + 1;
              const isOk = covered.has(n);
              const isBad = missed.has(n);
              const focused = gap >= 0 && uncovered[gap] === n;
              const line: CSSProperties = { display: 'flex', minWidth: 'max-content', background: isBad ? badBg : isOk ? okBg : undefined, boxShadow: focused ? `inset 3px 0 0 ${badDot}` : isBad ? `inset 3px 0 0 ${badDot}` : isOk ? `inset 3px 0 0 ${okDot}` : undefined };
              return (
                <div key={n} data-line={n} style={line}>
                  <span aria-hidden style={{ flex: '0 0 auto', width: 46, paddingRight: 12, textAlign: 'right', color: t.text2, userSelect: 'none', WebkitUserSelect: 'none' }}>
                    {n}
                  </span>
                  <span style={{ whiteSpace: 'pre', paddingRight: 16, color: t.text }}>{text || ' '}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function CoverageView({ org, data, loading, error, onRefresh }: { org: Org; data: CoverageList | null; loading: boolean; error: unknown; onRefresh: () => void }) {
  const { t, mac } = useUi();
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<'all' | 'below' | 'classes' | 'triggers'>('all');
  const [sort, setSort] = useState<'lowest' | 'name' | 'gaps'>('lowest');
  const [picked, setPicked] = useState<string | null>(null);
  const src = useSource(org, picked);
  useEffect(() => setPicked(null), [org.username]);
  const items = useMemo(() => data?.items ?? [], [data]);
  const stats = useMemo(() => coverageStats(items), [items]);
  const q = search.trim().toLowerCase();
  const rows = useMemo(() => {
    const list = items.filter((c) => (show === 'all' || (show === 'below' ? c.pct < DEPLOY_MIN : show === 'triggers' ? c.trigger : !c.trigger)) && (!q || c.name.toLowerCase().includes(q)));
    if (sort === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name));
    if (sort === 'gaps') return [...list].sort((a, b) => b.total - b.covered - (a.total - a.covered));
    return list;
  }, [items, show, q, sort]);
  const row = items.find((c) => c.id === picked) ?? null;
  const org75 = data?.orgWide ?? null;
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10, padding: '0 18px 14px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        <StatCard label="Org-wide coverage" value={pctText(org75)} tone={org75 !== null ? coverageTone(org75) : undefined} sub={org75 === null ? (loading ? 'Loading…' : 'Run tests to measure it') : org75 >= DEPLOY_MIN ? `Deploys to production need ${DEPLOY_MIN}%` : `Below the ${DEPLOY_MIN}% deploys need`}>
          {org75 !== null && (
            <span style={{ marginTop: 3 }}>
              <Meter value={org75 / 100} tone={coverageTone(org75)} height={5} label="Org-wide coverage" />
            </span>
          )}
        </StatCard>
        <StatCard label="Below 75%" value={data ? stats.below.toLocaleString() : '–'} tone={stats.below ? 'amber' : undefined} sub={data ? `of ${stats.classes.toLocaleString()} classes and triggers` : ''} />
        <StatCard label="Uncovered triggers" value={data ? stats.uncoveredTriggers.toLocaleString() : '–'} tone={stats.uncoveredTriggers ? 'red' : undefined} sub={!data ? undefined : stats.uncoveredTriggers ? 'Block deploys to production' : 'Every trigger has some'} title="Salesforce needs some coverage on every trigger to deploy to production." />
        <StatCard label="Lines to 75%" value={data ? stats.toTarget.toLocaleString() : '–'} sub={data ? `${stats.covered.toLocaleString()} of ${stats.lines.toLocaleString()} lines covered` : ''} />
      </div>
      {error !== null && <RunError error={error} org={org} />}
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 12 }}>
        <div style={{ flex: '0 1 360px', minWidth: 280, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <SearchField value={search} onChange={setSearch} placeholder="Find a class or trigger" width="100%" />
              <IconButton label="Refresh coverage" {...refreshProps(mac, 'Refresh coverage')} onClick={onRefresh} disabled={loading} style={{ width: 28, height: 28 }}>
                {loading ? <Spinner size={13} /> : <RefreshCw size={14} strokeWidth={2} />}
              </IconButton>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
              <Select
                label="Show"
                value={show}
                onChange={setShow}
                options={[
                  { value: 'all', label: 'Everything' },
                  { value: 'below', label: 'Below 75%' },
                  { value: 'classes', label: 'Classes' },
                  { value: 'triggers', label: 'Triggers' },
                ]}
              />
              <Select
                label="Sort"
                value={sort}
                onChange={setSort}
                options={[
                  { value: 'lowest', label: 'Lowest first' },
                  { value: 'gaps', label: 'Most lines missed' },
                  { value: 'name', label: 'Name' },
                ]}
              />
            </div>
          </div>
          <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
            {!data ? (
              loading ? (
                <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
                  <Spinner size={12} />
                  Reading coverage from {org.name}…
                </span>
              ) : null
            ) : !items.length ? (
              <Placeholder>No coverage yet. Run all tests to measure it.</Placeholder>
            ) : !rows.length ? (
              <Placeholder>Nothing matches.</Placeholder>
            ) : (
              <CoverageRows rows={rows} picked={picked} onPick={setPicked} />
            )}
          </div>
        </div>
        <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
          {row ? (
            <SourceView src={src} name={row.name} pct={row.pct} lines={null} org={org} />
          ) : (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, textAlign: 'center', color: t.text2 }}>
              <ListChecks size={30} strokeWidth={1.6} aria-hidden />
              <strong style={{ fontSize: 14, color: t.text }}>Pick a class to see which lines tests miss</strong>
              <span style={{ maxWidth: 380, fontSize: 12.5, lineHeight: 1.5 }}>Covered lines are green and missed ones red. Coverage comes from the tests that have run in this org, so run all tests for an up-to-date picture.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
