// The Jobs page: the org's batch, queueable and future Apex jobs (running,
// waiting in the queue or the flex queue, and finished this week, with their
// errors), its scheduled jobs (Apex, reports, dashboards, flows) with their
// schedules in plain words, and aborting or unscheduling them.

import { Ban, Braces, CalendarClock, ChartColumn, CircleCheck, CircleX, Clock, Copy, ExternalLink, Layers, LayoutDashboard, RefreshCw, ScrollText, TriangleAlert, Workflow, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type UIEvent } from 'react';
import {
  JOB_STATES,
  JOB_TYPES,
  SCHEDULED_APEX_MAX,
  SCHEDULED_GROUPS,
  SCHEDULED_STATES,
  abortOutcome,
  canAbort,
  describeCron,
  zoneNote,
  filterJobs,
  filterScheduled,
  jobDuration,
  jobProgress,
  jobState,
  jobStats,
  jobTitle,
  localTime,
  nextScheduled,
  normalizeJobs,
  scheduledApexCount,
  scheduledKind,
  scheduledState,
  sortJobs,
  sortScheduled,
  typeLabel,
  until,
  type AbortOutcome,
  type JobFilter,
  type JobList,
  type JobRow,
  type JobState,
  type JobType,
  type ScheduledFilter,
  type ScheduledGroup,
  type ScheduledRow,
} from '../lib/jobs';
import { formatSeconds } from '../lib/logs';
import { KINDS } from '../lib/orgs';
import { errorText, isSfError, type Org, type ProductionOrg } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { cmd, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Footer, Modal, Note } from './Dialogs';
import { useTick } from './Overlays';
import { ErrorAlert, NoConnection, PageShell, Placeholder, RunError, ToolButton, useCopy, useRemembered } from './Page';
import { Badge, Meter, SearchField, Select, StatCard, Tabs, ago, limitTone, stamp } from './Panels';
import { CmdLine, IconButton, KindAvatar, PrimaryButton, SecondaryButton, Spinner, SwitchTrack } from './ui';

/** While something runs or waits, the list is read again this often; otherwise once a minute. */
const BUSY_MS = 15_000;
const IDLE_MS = 60_000;

type Tab = 'apex' | 'scheduled';

interface Prefs {
  tab: Tab;
  auto: boolean;
}

const loadPrefs = (v: unknown): Prefs => {
  const r = (v ?? {}) as Partial<Prefs>;
  return { tab: r.tab === 'scheduled' ? 'scheduled' : 'apex', auto: r.auto !== false };
};

/** What the abort dialog is about: Apex jobs or scheduled jobs, by id. */
interface Asked {
  kind: Tab;
  ids: string[];
}

export function JobsView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac, switchStyle } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.jobs', loadPrefs);
  const [list, setList] = useState<{ org: string; data: JobList } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Apex jobs.
  const [search, setSearch] = useState('');
  const [type, setType] = useState<JobType | 'all'>('all');
  const [status, setStatus] = useState<JobFilter>('all');
  const [picked, setPicked] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  // Scheduled jobs.
  const [sSearch, setSSearch] = useState('');
  const [group, setGroup] = useState<ScheduledGroup | 'all'>('all');
  const [sState, setSState] = useState<ScheduledFilter>('all');
  const [sPicked, setSPicked] = useState<string | null>(null);
  const [sChecked, setSChecked] = useState<Set<string>>(new Set());
  const [asked, setAsked] = useState<Asked | null>(null);
  /** Apex jobs this page asked Salesforce to abort, and when. Salesforce can say yes and keep a batch job running a while. */
  const [stopping, setStopping] = useState<Map<string, number>>(new Map());
  const org = active?.username ?? null;
  const orgRef = useRef(org);
  orgRef.current = org;
  useTick(15_000);

  const load = useCallback(
    async (quiet = false) => {
      if (!active) return;
      const who = active.username;
      if (!quiet) setLoading(true);
      try {
        const r = await act.tool(active, cmd.jobs(active.target), (b, target) => b.jobsList(target), quiet);
        if (orgRef.current !== who) return;
        setList({ org: who, data: normalizeJobs(r.result) });
        setError(null);
      } catch (e) {
        if (!quiet && orgRef.current === who) setError(e);
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active?.username],
  );

  // A different connection starts fresh.
  useEffect(() => {
    setPicked(null);
    setSPicked(null);
    setChecked(new Set());
    setSChecked(new Set());
    setStopping(new Map());
    setError(null);
  }, [org]);

  useEffect(() => {
    if (visible && org && list?.org !== org) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, org]);

  const data = list && list.org === org ? list.data : null;
  const jobs = useMemo(() => sortJobs(data?.jobs ?? []), [data]);
  const scheduled = useMemo(() => sortScheduled(data?.scheduled ?? []), [data]);
  const stats = useMemo(() => jobStats(jobs), [jobs]);
  const busy = stats.running + stats.queued + stats.holding > 0;

  useEffect(() => {
    if (!visible || !org || !prefs.auto) return;
    const id = window.setInterval(() => load(true), busy ? BUSY_MS : IDLE_MS);
    return () => window.clearInterval(id);
  }, [visible, org, prefs.auto, busy, load]);

  const shownJobs = useMemo(() => filterJobs(jobs, { search, type, status }), [jobs, search, type, status]);
  const shownScheduled = useMemo(() => filterScheduled(scheduled, { search: sSearch, group, state: sState }), [scheduled, sSearch, group, sState]);
  // Checked jobs that are still there and can still be stopped.
  const checkedJobs = shownJobs.filter((j) => checked.has(j.id) && canAbort(j)).map((j) => j.id);
  const checkedScheduled = shownScheduled.filter((r) => sChecked.has(r.id)).map((r) => r.id);

  if (!active) {
    return (
      <PageShell visible={visible} title="Jobs" org={null}>
        <NoConnection Icon={CalendarClock} what="see its jobs" />
      </PageShell>
    );
  }

  const tab = prefs.tab;
  const next = nextScheduled(scheduled);
  const apexScheduled = scheduledApexCount(scheduled);
  const daily = data?.daily ?? null;
  const used = daily ? daily.max - daily.remaining : 0;
  const finishedText = data?.recentFull && !data.failuresAll ? `in the newest ${data.recentLimit.toLocaleString()} jobs` : 'in the last 7 days';

  const right = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <button
        type="button"
        role="switch"
        aria-checked={prefs.auto}
        onClick={() => savePrefs({ auto: !prefs.auto })}
        title="Read the jobs again every 15 seconds while some are running or waiting, and every minute otherwise, while this page is open"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 8, height: 30, padding: '0 6px', border: 0, background: 'transparent', color: t.text, fontSize: 12.5 }}
      >
        <SwitchTrack on={prefs.auto} sw={switchStyle(prefs.auto)} />
        Auto refresh
      </button>
      <IconButton label="Refresh" {...refreshProps(mac, 'Refresh', { what: 'Refresh the jobs' })} onClick={() => load()} disabled={loading} style={{ width: 32, height: 32, border: t.btnBorder, background: t.btnBg }}>
        {loading ? <Spinner size={14} /> : <RefreshCw size={15} strokeWidth={2} />}
      </IconButton>
    </div>
  );

  const toggle = (set: (f: (p: Set<string>) => Set<string>) => void) => (id: string) =>
    set((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const abortable = shownJobs.filter(canAbort);
  const allJobsChecked = abortable.length > 0 && abortable.every((j) => checked.has(j.id));
  const allScheduledChecked = shownScheduled.length > 0 && shownScheduled.every((r) => sChecked.has(r.id));
  const jobsFiltered = !!search || type !== 'all' || status !== 'all';
  const scheduledFiltered = !!sSearch || group !== 'all' || sState !== 'all';
  const job = jobs.find((j) => j.id === picked) ?? null;
  const sched = scheduled.find((r) => r.id === sPicked) ?? null;
  const loadingText = !data && loading ? 'Reading the jobs…' : '';

  return (
    <PageShell visible={visible} title="Jobs" org={active} right={right}>
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10, padding: '0 18px 14px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
          <StatCard label="Running" value={data?.jobs ? stats.running.toLocaleString() : '–'} tone={stats.running ? 'green' : undefined} sub={data?.jobs ? stats.runningTypes || 'Nothing running now' : loadingText || ' '} />
          <StatCard
            label="Waiting"
            value={data?.jobs ? (stats.queued + stats.holding).toLocaleString() : '–'}
            sub={data?.jobs ? (stats.holding ? `${stats.holding.toLocaleString()} in the flex queue` : stats.queued ? 'In the queue' : 'Nothing waiting') : ' '}
            title="Queued jobs start as soon as the org has room. Batch jobs past the 5 that run at once wait in the Apex flex queue."
          />
          <StatCard label="Failed" value={data?.jobs ? stats.problems.toLocaleString() : '–'} tone={stats.problems ? 'red' : undefined} sub={data?.jobs ? (stats.problems ? finishedText : `No failures ${finishedText}`) : ' '} title="Jobs that failed, or finished with some batches failing. Salesforce keeps finished jobs for 7 days." />
          <StatCard
            label="Scheduled"
            value={data?.scheduled ? scheduled.filter((r) => scheduledState(r.state) !== 'done').length.toLocaleString() : '–'}
            sub={next ? `${nextText(until(next.next))}: ${next.name}` : data?.scheduled ? 'Nothing scheduled' : ' '}
            title={`${apexScheduled.toLocaleString()} of these are scheduled Apex. Salesforce allows ${SCHEDULED_APEX_MAX} at a time.`}
          />
          <StatCard
            label="Async Apex today"
            value={daily ? used.toLocaleString() : '–'}
            tone={daily && used / daily.max >= 0.8 ? 'red' : undefined}
            sub={daily ? `of ${daily.max.toLocaleString()} in 24 hours` : data ? 'Salesforce didn’t say' : ' '}
            title="Batch, queueable, future and scheduled Apex runs in the last 24 hours, out of what the org allows."
          >
            {daily && (
              <span style={{ marginTop: 3 }}>
                <Meter value={used / daily.max} tone={limitTone(used / daily.max)} height={5} label="Async Apex runs used today" />
              </span>
            )}
          </StatCard>
        </div>

        {error !== null && <RunError error={error} org={active} />}

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Tabs
            label="Jobs"
            value={tab}
            onChange={(k) => savePrefs({ tab: k })}
            items={[
              { key: 'apex', label: 'Apex jobs', count: data?.jobs ? jobs.length : undefined },
              { key: 'scheduled', label: 'Scheduled jobs', count: data?.scheduled ? scheduled.length : undefined },
            ]}
          />
          <span style={{ fontSize: 12, color: t.text2 }}>
            {tab === 'apex' ? 'Batch, queueable and future jobs. Salesforce keeps finished ones for 7 days.' : `Scheduled Apex, reports, dashboards and flows. ${apexScheduled.toLocaleString()} of ${SCHEDULED_APEX_MAX} scheduled Apex jobs used.`}
          </span>
        </div>

        <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 12 }}>
          <div style={{ flex: '0 1 420px', minWidth: 260, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
            {tab === 'apex' ? (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
                  <SearchField value={search} onChange={setSearch} placeholder="Search class, user or error" width="100%" />
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                    <Select label="Type" value={type} onChange={(v) => setType(v as JobType | 'all')} options={[{ value: 'all', label: 'All types' }, ...JOB_TYPES.map((k) => ({ value: k.key, label: k.label }))]} />
                    <Select
                      label="Status"
                      value={status}
                      onChange={(v) => setStatus(v as JobFilter)}
                      options={[
                        { value: 'all', label: 'Any status' },
                        { value: 'active', label: 'Running or waiting' },
                        { value: 'problems', label: 'Failed or with errors' },
                        { value: 'done', label: 'Completed' },
                        { value: 'aborted', label: 'Aborted' },
                      ]}
                    />
                  </div>
                </div>
                <ListBar
                  all={allJobsChecked}
                  canCheck={abortable.length > 0}
                  onAll={() => setChecked(allJobsChecked ? new Set() : new Set(abortable.map((j) => j.id)))}
                  allLabel="Select all running and waiting jobs shown"
                  count={checkedJobs.length ? `${checkedJobs.length.toLocaleString()} selected` : `${shownJobs.length.toLocaleString()} ${shownJobs.length === 1 ? 'job' : 'jobs'}`}
                  filtered={jobsFiltered}
                  onClear={() => {
                    setSearch('');
                    setType('all');
                    setStatus('all');
                  }}
                  action="Abort"
                  disabled={!checkedJobs.length}
                  title={checkedJobs.length ? undefined : 'Select running or waiting jobs to abort them'}
                  onAction={() => setAsked({ kind: 'apex', ids: checkedJobs })}
                />
                {data?.errors.jobs ? (
                  <div style={{ padding: 10 }}>
                    <ErrorAlert>Couldn’t read the Apex jobs: {data.errors.jobs.message}</ErrorAlert>
                  </div>
                ) : (
                  <JobList
                    rows={shownJobs}
                    picked={picked}
                    checked={checked}
                    onPick={setPicked}
                    onCheck={toggle(setChecked)}
                    empty={!data ? loadingText : !jobs.length ? 'No batch, queueable or future jobs ran in this org in the last 7 days.' : 'No jobs match these filters.'}
                  />
                )}
              </>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
                  <SearchField value={sSearch} onChange={setSSearch} placeholder="Search name, class or schedule" width="100%" />
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                    <Select label="Type" value={group} onChange={(v) => setGroup(v as ScheduledGroup | 'all')} options={[{ value: 'all', label: 'All types' }, ...SCHEDULED_GROUPS.map((g) => ({ value: g.key, label: g.label }))]} />
                    <Select
                      label="State"
                      value={sState}
                      onChange={(v) => setSState(v as ScheduledFilter)}
                      options={[
                        { value: 'all', label: 'Any state' },
                        { value: 'active', label: 'Scheduled or running' },
                        { value: 'attention', label: 'Paused, blocked or error' },
                        { value: 'done', label: 'Finished' },
                      ]}
                    />
                  </div>
                </div>
                <ListBar
                  all={allScheduledChecked}
                  canCheck={shownScheduled.length > 0}
                  onAll={() => setSChecked(allScheduledChecked ? new Set() : new Set(shownScheduled.map((r) => r.id)))}
                  allLabel="Select all scheduled jobs shown"
                  count={checkedScheduled.length ? `${checkedScheduled.length.toLocaleString()} selected` : `${shownScheduled.length.toLocaleString()} ${shownScheduled.length === 1 ? 'job' : 'jobs'}`}
                  filtered={scheduledFiltered}
                  onClear={() => {
                    setSSearch('');
                    setGroup('all');
                    setSState('all');
                  }}
                  action="Unschedule"
                  disabled={!checkedScheduled.length}
                  title={checkedScheduled.length ? undefined : 'Select scheduled jobs to unschedule them'}
                  onAction={() => setAsked({ kind: 'scheduled', ids: checkedScheduled })}
                />
                {data?.errors.scheduled ? (
                  <div style={{ padding: 10 }}>
                    <ErrorAlert>Couldn’t read the scheduled jobs: {data.errors.scheduled.message}</ErrorAlert>
                  </div>
                ) : (
                  <ScheduledList
                    rows={shownScheduled}
                    picked={sPicked}
                    checked={sChecked}
                    onPick={setSPicked}
                    onCheck={toggle(setSChecked)}
                    empty={!data ? loadingText : !scheduled.length ? 'Nothing is scheduled in this org.' : 'No scheduled jobs match these filters.'}
                  />
                )}
              </>
            )}
          </div>

          <div style={{ flex: '1 1 0', minWidth: 280, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
            {tab === 'apex' && job ? (
              <JobDetail key={job.id} job={job} org={active} askedAt={stopping.get(job.id) ?? null} onAbort={() => setAsked({ kind: 'apex', ids: [job.id] })} />
            ) : tab === 'scheduled' && sched ? (
              <ScheduledDetail key={sched.id} row={sched} org={active} onUnschedule={() => setAsked({ kind: 'scheduled', ids: [sched.id] })} />
            ) : (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, textAlign: 'center', color: t.text2 }}>
                <CalendarClock size={30} strokeWidth={1.6} aria-hidden />
                <strong style={{ fontSize: 14, color: t.text }}>{tab === 'apex' ? 'Pick a job to see how it went' : 'Pick a scheduled job to see when it runs'}</strong>
                <span style={{ maxWidth: 380, fontSize: 12.5, lineHeight: 1.5 }}>
                  {tab === 'apex'
                    ? 'You’ll see its progress, its first error, who started it and how long it took. Running and waiting jobs can be aborted.'
                    : 'You’ll see its schedule in plain words, its next and last run, and the Apex class it runs. Unschedule the ones you no longer need.'}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {asked && (
        <AbortDialog
          org={active}
          kind={asked.kind}
          items={asked.kind === 'apex' ? jobs.filter((j) => asked.ids.includes(j.id)).map((j) => ({ id: j.id, title: jobTitle(j), running: jobState(j) === 'running' && j.type !== 'BatchApex', batch: jobState(j) === 'running' && j.type === 'BatchApex' })) : scheduled.filter((r) => asked.ids.includes(r.id)).map((r) => ({ id: r.id, title: r.name, running: false, batch: false }))}
          onClose={() => setAsked(null)}
          onDone={(out) => {
            const gone = new Set(out.aborted);
            if (asked.kind === 'apex') {
              setChecked((p) => new Set([...p].filter((x) => !gone.has(x))));
              setStopping((p) => new Map([...p, ...out.aborted.map((id) => [id, Date.now()] as const)]));
              // A running batch job stops after the batch it's on: look again shortly.
              window.setTimeout(() => load(true), 6_000);
            } else {
              setSChecked((p) => new Set([...p].filter((x) => !gone.has(x))));
              if (sPicked && gone.has(sPicked)) setSPicked(null);
            }
            load(true);
          }}
        />
      )}
    </PageShell>
  );
}

/** The bar over a list: select all, how many, clear filters, and the list's one action. */
function ListBar({ all, canCheck, onAll, allLabel, count, filtered, onClear, action, disabled, title, onAction }: { all: boolean; canCheck: boolean; onAll: () => void; allLabel: string; count: string; filtered: boolean; onClear: () => void; action: string; disabled: boolean; title?: string; onAction: () => void }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 34, padding: '0 8px 0 12px', borderBottom: `1px solid ${t.divider}`, fontSize: 12.5, color: t.text2 }}>
      <input type="checkbox" aria-label={allLabel} checked={all} disabled={!canCheck} onChange={onAll} style={{ margin: 0, accentColor: t.accent }} />
      <span style={{ flex: 1 }}>{count}</span>
      {filtered && (
        <button type="button" className="od-act" onClick={onClear} style={{ height: 24, padding: '0 8px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5 }}>
          Clear filters
        </button>
      )}
      <SecondaryButton danger onClick={onAction} disabled={disabled} title={title} style={{ height: 26, padding: '0 10px', fontSize: 12.5, opacity: disabled ? 0.55 : 1 }}>
        <Ban size={13} strokeWidth={2} aria-hidden />
        {action}
      </SecondaryButton>
    </div>
  );
}

const JOB_ICONS: Record<JobState, LucideIcon | null> = { running: null, queued: Clock, holding: Layers, failed: CircleX, partial: TriangleAlert, done: CircleCheck, aborted: Ban };

/** A job's state as an icon: a spinner while it runs. */
function JobIcon({ state, size = 14 }: { state: JobState; size?: number }) {
  const { t, tone } = useUi();
  const color = { running: t.accent, queued: t.text2, holding: t.text2, failed: tone('red')[1], partial: tone('amber')[1], done: tone('green')[1], aborted: t.text2 }[state];
  const Icon = JOB_ICONS[state];
  return (
    <span role="img" aria-label={JOB_STATES[state].label} title={JOB_STATES[state].label} style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size + 2, height: size + 2, color }}>
      {Icon ? <Icon size={size} strokeWidth={2.2} /> : <Spinner size={size - 2} color={color} />}
    </span>
  );
}

/** A colored label for a state; `accent` follows the app's accent color. */
function StatePill({ tone: key, children }: { tone: 'green' | 'amber' | 'red' | 'slate' | 'gray' | 'accent'; children: ReactNode }) {
  const { t, tone, selBg } = useUi();
  const [bg, fg] = key === 'accent' ? [selBg, t.accentText] : tone(key);
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flex: '0 0 auto', height: 22, padding: '0 8px', borderRadius: 6, background: bg, color: fg, fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}>{children}</span>;
}

/** Arrow keys move through a list, and the picked row stays in view. */
function useListKeys<R extends { id: string }>(rows: R[], picked: string | null, onPick: (id: string) => void) {
  const box = useRef<HTMLDivElement | null>(null);
  const [count, setCount] = useState(150);
  useEffect(() => setCount(150), [rows]);
  useEffect(() => {
    if (picked) box.current?.querySelector(`[data-id="${picked}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [picked]);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = rows.findIndex((r) => r.id === picked);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) onPick(next.id);
  };
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 400 && count < rows.length) setCount((n) => n + 150);
  };
  return { box, count, onKeyDown, onScroll };
}

function JobList({ rows, picked, checked, onPick, onCheck, empty }: { rows: JobRow[]; picked: string | null; checked: Set<string>; onPick: (id: string) => void; onCheck: (id: string) => void; empty: string }) {
  const { t, tone, selBg } = useUi();
  const { box, count, onKeyDown, onScroll } = useListKeys(rows, picked, onPick);
  if (!rows.length) return <Placeholder>{empty || 'No jobs.'}</Placeholder>;
  const [, red] = tone('red');
  const [, amber] = tone('amber');
  return (
    <div ref={box} role="listbox" aria-label="Apex jobs" tabIndex={0} onKeyDown={onKeyDown} onScroll={onScroll} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', outline: 'none' }}>
      {rows.slice(0, count).map((j) => {
        const on = j.id === picked;
        const st = jobState(j);
        const title = jobTitle(j);
        const progress = jobProgress(j);
        const ms = jobDuration(j);
        return (
          <div
            key={j.id}
            data-id={j.id}
            role="option"
            aria-selected={on}
            className={on ? undefined : 'od-row'}
            onClick={() => onPick(j.id)}
            style={{ display: 'flex', alignItems: 'flex-start', gap: 9, padding: '8px 12px', borderBottom: `1px solid ${t.divider}`, background: on ? selBg : undefined, cursor: 'default' }}
          >
            {canAbort(j) ? (
              <input type="checkbox" aria-label={`Select ${title}`} checked={checked.has(j.id)} onClick={(e) => e.stopPropagation()} onChange={() => onCheck(j.id)} style={{ margin: '3px 0 0', accentColor: t.accent, flex: '0 0 auto' }} />
            ) : (
              <span aria-hidden style={{ width: 13, flex: '0 0 auto' }} />
            )}
            <span style={{ marginTop: 1 }}>
              <JobIcon state={st} />
            </span>
            <span style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <strong style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={title}>
                {title}
              </strong>
              <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={stamp(j.created)}>
                {typeLabel(j.type)} · {j.user} · {ago(j.created)}
              </span>
              {j.detail && (st === 'failed' || st === 'partial') && (
                <span style={{ fontSize: 12, color: st === 'failed' ? red : amber, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={j.detail}>
                  {j.detail}
                </span>
              )}
            </span>
            <span style={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              {st === 'running' && progress !== null ? (
                <>
                  <span style={{ fontWeight: 600 }}>
                    {j.processed.toLocaleString()} / {j.total.toLocaleString()}
                  </span>
                  <span style={{ width: 64 }}>
                    <Meter value={progress} tone="accent" height={4} />
                  </span>
                </>
              ) : st === 'queued' || st === 'holding' || st === 'running' ? (
                <Badge tone="slate">{st === 'holding' ? 'Flex queue' : JOB_STATES[st].label}</Badge>
              ) : (
                ms !== null && <span style={{ color: t.text2 }}>{formatSeconds(ms)}</span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Detail({ label, children, mono, title }: { label: string; children: ReactNode; mono?: boolean; title?: string }) {
  const { t } = useUi();
  return (
    <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <dt style={{ fontSize: 11.5, color: t.text2 }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: 12.5, fontWeight: 500, fontFamily: mono ? t.mono : undefined, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' }} title={title ?? (typeof children === 'string' ? children : undefined)}>
        {children}
      </dd>
    </div>
  );
}

/** Opens an Apex class's page in Salesforce. */
function useOpenClass(org: Org) {
  const { act } = useStore();
  return (id: string, name: string) => {
    act.toast(`Opening ${name} in ${org.name}`);
    act.tool(org, cmd.openRecord(org.target, id), (b, target) => b.orgOpen(target, 'record', false, id)).catch((e) => act.toast(`Couldn’t open ${name}: ${errorText(e)}`, 'error'));
  };
}

function DetailHead({ title, pill, actions }: { title: string; pill: ReactNode; actions: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
      <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, minWidth: 0, maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={title}>
        {title}
      </h2>
      {pill}
      <span style={{ flex: 1 }} />
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{actions}</span>
    </div>
  );
}

function Banner({ tone: key, children }: { tone: 'red' | 'amber'; children: ReactNode }) {
  const { t, tone } = useUi();
  const [bg, fg] = tone(key);
  return (
    <div role="note" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 10px', borderRadius: t.bannerRadius, background: bg, color: fg, fontSize: 12.5, lineHeight: 1.45 }}>
      {key === 'red' ? <CircleX size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 1 }} /> : <TriangleAlert size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 1 }} />}
      <span style={{ minWidth: 0, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{children}</span>
    </div>
  );
}

function JobDetail({ job, org, askedAt, onAbort }: { job: JobRow; org: Org; askedAt: number | null; onAbort: () => void }) {
  const { act } = useStore();
  const { t } = useUi();
  const copy = useCopy();
  const openClass = useOpenClass(org);
  const st = jobState(job);
  const info = JOB_STATES[st];
  const title = jobTitle(job);
  const progress = jobProgress(job);
  const ms = jobDuration(job);
  const batch = job.type === 'BatchApex';
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 14px' }}>
      <DetailHead
        title={title}
        pill={
          <StatePill tone={info.tone}>
            <JobIcon state={st} size={13} />
            {info.label}
          </StatePill>
        }
        actions={
          <>
            {job.classId && job.className && (
              <ToolButton Icon={ExternalLink} onClick={() => openClass(job.classId, job.className)} title="Open the Apex class in Salesforce">
                Open class
              </ToolButton>
            )}
            <ToolButton Icon={Copy} onClick={() => copy(job.id, 'the job ID')}>
              Copy ID
            </ToolButton>
            {canAbort(job) && (
              <SecondaryButton danger onClick={onAbort} style={{ height: 28, padding: '0 12px 0 10px', fontSize: 12.5 }}>
                <Ban size={13} strokeWidth={2} aria-hidden />
                Abort
              </SecondaryButton>
            )}
          </>
        }
      />
      {job.detail && (st === 'failed' || st === 'partial') && <Banner tone={st === 'failed' ? 'red' : 'amber'}>{job.detail}</Banner>}
      {askedAt !== null && canAbort(job) && (
        <Banner tone="amber">
          You asked Salesforce to abort this job {ago(new Date(askedAt).toISOString())}. A running batch job stops after the batch it’s on. If it’s still running a minute from now, abort it again.
        </Banner>
      )}
      {info.hint && <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>{info.hint}</p>}

      {batch && job.total > 0 && progress !== null && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 12px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12.5 }}>
            <strong style={{ fontSize: 15, fontVariantNumeric: 'tabular-nums' }}>{Math.round(progress * 100)}%</strong>
            <span style={{ color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
              {job.processed.toLocaleString()} of {job.total.toLocaleString()} batches{job.errors ? ` · ${job.errors.toLocaleString()} failed` : ''}
            </span>
          </span>
          <Meter value={progress} tone={st === 'failed' ? 'red' : st === 'partial' ? 'amber' : st === 'running' ? 'accent' : st === 'aborted' ? 'gray' : 'green'} height={6} label="Batches done" />
        </div>
      )}

      <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '10px 14px' }}>
        <Detail label="Type">{typeLabel(job.type)}</Detail>
        <Detail label="Status">{job.status || '–'}</Detail>
        <Detail label="Started by">{job.user}</Detail>
        <Detail label="Submitted" title={job.created}>
          {stamp(job.created) || '–'}
        </Detail>
        <Detail label="Finished" title={job.completed}>
          {job.completed ? stamp(job.completed) : canAbort(job) ? 'Not yet' : '–'}
        </Detail>
        <Detail label={canAbort(job) ? 'Going for' : 'Took'}>{ms !== null ? formatSeconds(ms) : '–'}</Detail>
        {batch && <Detail label="Batches">{job.total ? `${job.processed.toLocaleString()} of ${job.total.toLocaleString()}` : '–'}</Detail>}
        {batch && <Detail label="Failed batches">{job.errors.toLocaleString()}</Detail>}
        {job.method && <Detail label="Method">{job.method}</Detail>}
        <Detail label="Apex class">{job.className || '–'}</Detail>
        <Detail label="Job ID" mono>
          {job.id}
        </Detail>
      </dl>

      {(st === 'failed' || st === 'partial') && (
        <p style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12.5, color: t.text2 }}>
          If logging was on for {job.user}, its debug logs show what happened.
          <ToolButton Icon={ScrollText} onClick={() => act.showView('logs')}>
            Debug Logs
          </ToolButton>
        </p>
      )}
    </div>
  );
}

const KIND_ICONS: Record<string, LucideIcon> = { '3': LayoutDashboard, '4': ChartColumn, '6': Workflow, '7': Braces, '8': ChartColumn, '9': Braces, A: ChartColumn };

function ScheduledList({ rows, picked, checked, onPick, onCheck, empty }: { rows: ScheduledRow[]; picked: string | null; checked: Set<string>; onPick: (id: string) => void; onCheck: (id: string) => void; empty: string }) {
  const { t, selBg } = useUi();
  const { box, count, onKeyDown, onScroll } = useListKeys(rows, picked, onPick);
  if (!rows.length) return <Placeholder>{empty || 'Nothing scheduled.'}</Placeholder>;
  return (
    <div ref={box} role="listbox" aria-label="Scheduled jobs" tabIndex={0} onKeyDown={onKeyDown} onScroll={onScroll} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', outline: 'none' }}>
      {rows.slice(0, count).map((r) => {
        const on = r.id === picked;
        const st = scheduledState(r.state);
        const Icon = KIND_ICONS[r.kind] ?? CalendarClock;
        const zone = zoneNote(r.timeZone);
        const when = `${describeCron(r.cron, localTime) ?? r.cron}${zone ? `, ${zone}` : ''}`;
        const sub = [when, r.className].filter(Boolean).join(' · ');
        return (
          <div
            key={r.id}
            data-id={r.id}
            role="option"
            aria-selected={on}
            className={on ? undefined : 'od-row'}
            onClick={() => onPick(r.id)}
            style={{ display: 'flex', alignItems: 'flex-start', gap: 9, padding: '8px 12px', borderBottom: `1px solid ${t.divider}`, background: on ? selBg : undefined, cursor: 'default' }}
          >
            <input type="checkbox" aria-label={`Select ${r.name}`} checked={checked.has(r.id)} onClick={(e) => e.stopPropagation()} onChange={() => onCheck(r.id)} style={{ margin: '3px 0 0', accentColor: t.accent, flex: '0 0 auto' }} />
            <span role="img" aria-label={scheduledKind(r.kind).label} title={scheduledKind(r.kind).label} style={{ flex: '0 0 auto', display: 'inline-flex', marginTop: 2, color: t.text2 }}>
              <Icon size={14} strokeWidth={2} />
            </span>
            <span style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <strong style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.name}>
                {r.name}
              </strong>
              <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.cron}>
                {sub}
              </span>
            </span>
            <span style={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              {st === 'waiting' || st === 'running' ? (
                r.next ? (
                  <>
                    <span style={{ fontWeight: 600 }}>{until(r.next)}</span>
                    <span style={{ color: t.text2 }}>{shortTime(r.next)}</span>
                  </>
                ) : (
                  <span style={{ color: t.text2 }}>–</span>
                )
              ) : (
                <Badge tone={SCHEDULED_STATES[st].tone === 'accent' ? 'slate' : (SCHEDULED_STATES[st].tone as 'green' | 'amber' | 'red' | 'slate' | 'gray')}>{SCHEDULED_STATES[st].label}</Badge>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** "Tue 2:00 AM", or "Dec 24 2:00 AM" a week or more away, in this computer's format. */
function shortTime(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.getTime() - now < 6 * 86_400_000) return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`;
}

function ScheduledDetail({ row, org, onUnschedule }: { row: ScheduledRow; org: Org; onUnschedule: () => void }) {
  const { t } = useUi();
  const copy = useCopy();
  const openClass = useOpenClass(org);
  const st = scheduledState(row.state);
  const info = SCHEDULED_STATES[st];
  const kind = scheduledKind(row.kind);
  const words = describeCron(row.cron, localTime);
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 14px' }}>
      <DetailHead
        title={row.name}
        pill={<StatePill tone={info.tone}>{info.label}</StatePill>}
        actions={
          <>
            {row.classId && (
              <ToolButton Icon={ExternalLink} onClick={() => openClass(row.classId, row.className)} title="Open the Apex class in Salesforce">
                Open class
              </ToolButton>
            )}
            <ToolButton Icon={Copy} onClick={() => copy(row.id, 'the job ID')}>
              Copy ID
            </ToolButton>
            <SecondaryButton danger onClick={onUnschedule} style={{ height: 28, padding: '0 12px 0 10px', fontSize: 12.5 }}>
              <Ban size={13} strokeWidth={2} aria-hidden />
              Unschedule
            </SecondaryButton>
          </>
        }
      />
      {st === 'error' ? <Banner tone="red">{info.hint}</Banner> : st === 'paused' || st === 'blocked' ? <Banner tone="amber">{info.hint}</Banner> : info.hint ? <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>{info.hint}</p> : null}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
        <span aria-hidden style={{ display: 'inline-flex', color: t.accentText }}>
          <CalendarClock size={22} strokeWidth={1.8} />
        </span>
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <strong style={{ fontSize: 14 }}>{words ?? 'Custom schedule'}</strong>
          <span style={{ fontSize: 12, color: t.text2, overflowWrap: 'anywhere' }}>
            <code style={{ fontFamily: t.mono, fontSize: 11.5, userSelect: 'text', WebkitUserSelect: 'text' }}>{row.cron || '–'}</code>
            {row.timeZone && ` · ${zoneNote(row.timeZone, '') ?? row.timeZone}`}
          </span>
        </span>
        <span style={{ flex: 1 }} />
        {row.next && (st === 'waiting' || st === 'running') && (
          <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, flex: '0 0 auto' }}>
            <span style={{ fontSize: 11.5, color: t.text2 }}>Next run</span>
            <strong style={{ fontSize: 14, fontVariantNumeric: 'tabular-nums' }}>{until(row.next)}</strong>
          </span>
        )}
      </div>

      <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px 14px' }}>
        <Detail label="Type">{kind.label}</Detail>
        {row.className && <Detail label="Apex class">{row.className}</Detail>}
        <Detail label="Next run" title={row.next}>
          {row.next ? stamp(row.next) : '–'}
        </Detail>
        <Detail label="Last run" title={row.previous}>
          {row.previous ? `${stamp(row.previous)} (${ago(row.previous)})` : 'Not yet'}
        </Detail>
        <Detail label="Times run">{row.runs.toLocaleString()}</Detail>
        <Detail label="Scheduled by">{row.user}</Detail>
        <Detail label="Since" title={row.start}>
          {row.start ? stamp(row.start) : '–'}
        </Detail>
        <Detail label="Ends" title={row.end}>
          {row.end ? stamp(row.end) : 'Never'}
        </Detail>
        <Detail label="Job ID" mono>
          {row.id}
        </Detail>
      </dl>
    </div>
  );
}

/** "Next in 5 min", or "Due now" when its time has come. */
const nextText = (when: string) => (when === 'now' ? 'Due now' : when === 'overdue' ? 'Overdue' : `Next ${when}`);

function AbortDialog({ org, kind, items, onClose, onDone }: { org: Org; kind: Tab; items: { id: string; title: string; running: boolean; batch: boolean }[]; onClose: () => void; onDone: (out: AbortOutcome) => void }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [report, setReport] = useState<AbortOutcome | null>(null);
  /** The production org the core asked about. The next click passes its answer back. */
  const [askProd, setAskProd] = useState<ProductionOrg | null>(null);
  const n = items.length;
  const apex = kind === 'apex';
  const prod = org.kind === 'prod' || org.detectedKind === 'prod';
  const onProd = prod || !!askProd;
  const verb = apex ? 'Abort' : 'Unschedule';
  const what = n === 1 ? items[0].title : `${n.toLocaleString()} ${apex ? 'jobs' : 'scheduled jobs'}`;
  const nameOf = (id: string) => items.find((i) => i.id === id)?.title ?? id;

  // Whether this is production is decided by the core, from the org itself. When the
  // dialog already said so (the button reads … on production), the click was the answer.
  const run = async (confirm: string | null = askProd?.confirm ?? null): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const ids = items.map((i) => i.id);
      const r = await act.tool(org, cmd.jobsAbort(org.target), (b, target) => b.jobsAbort(target, ids, confirm));
      const out = abortOutcome(r.result);
      onDone(out);
      if (out.failed.length) {
        setReport(out);
        setBusy(false);
        return;
      }
      const done = out.aborted.length === 1 ? nameOf(out.aborted[0]) : `${out.aborted.length.toLocaleString()} ${apex ? 'jobs' : 'scheduled jobs'}`;
      const batches = apex && items.some((i) => i.batch && out.aborted.includes(i.id));
      act.toast(!out.checked ? `Asked Salesforce to ${verb.toLowerCase()} ${done}` : batches ? `Aborting ${done}. A running batch job stops after the batch it’s on.` : `${apex ? 'Aborted' : 'Unscheduled'} ${done}`);
      onClose();
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) {
        const asked = e.production;
        setAskProd(asked);
        if (prod && confirm === null) return run(asked.confirm);
      } else setProblem(e);
      setBusy(false);
    }
  };

  const box = { maxHeight: 190, overflow: 'auto', padding: '2px 12px', borderRadius: t.cardRadius, background: t.fieldBg, border: t.fieldBorder } as const;
  const idText = { fontFamily: t.mono, fontSize: 11.5, color: t.text2, flex: '0 0 auto' } as const;
  const preview = items.slice(0, 5);

  if (report) {
    return (
      <Modal onClose={onClose} labelledBy="od-jobs-abort">
        <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2 id="od-jobs-abort" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
            {report.aborted.length ? `${apex ? 'Aborted' : 'Unscheduled'} ${report.aborted.length.toLocaleString()} of ${n.toLocaleString()}` : `Couldn’t ${verb.toLowerCase()} ${n === 1 ? 'this job' : 'these jobs'}`}
          </h2>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>{report.failed.length === 1 ? 'This one wasn’t' : `These ${report.failed.length.toLocaleString()} weren’t`} {apex ? 'aborted' : 'unscheduled'}:</p>
          <div style={box}>
            {report.failed.map((f, i) => (
              <div key={f.id} style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '8px 0', borderBottom: i < report.failed.length - 1 ? `1px solid ${t.divider}` : 0, fontSize: 12.5 }}>
                <span style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <strong style={{ fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nameOf(f.id)}</strong>
                  <span style={idText}>{f.id}</span>
                </span>
                <span style={{ color: t.danger, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{f.message}</span>
              </div>
            ))}
          </div>
        </div>
        <Footer>
          <PrimaryButton onClick={onClose} style={{ flex: t.dlgBtnFlex }}>
            Done
          </PrimaryButton>
        </Footer>
      </Modal>
    );
  }

  return (
    <Modal onClose={() => !busy && onClose()} labelledBy="od-jobs-abort" width={520}>
      <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 id="od-jobs-abort" style={{ margin: 0, fontSize: 18, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {verb} {what}
          {onProd ? ' in production?' : '?'}
        </h2>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
          {apex
            ? `${n === 1 ? 'If it’s waiting, it won’t run' : 'Jobs that are waiting won’t run'}, and a running batch job stops after the batch it’s on. An aborted job can’t be picked up again.`
            : `${n === 1 ? 'It comes' : 'They come'} off the schedule in ${org.name} and won’t run again. A run that has already started finishes. To bring ${n === 1 ? 'it' : 'one'} back, schedule it again.`}
          {apex && items.some((i) => i.running) && ' A queueable or future job that’s already running may finish anyway.'}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <KindAvatar kind={org.kind} size={18} letter radius="5px" />
          <strong style={{ fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{org.name}</strong>
          <span style={{ color: t.text2, whiteSpace: 'nowrap' }}>· {KINDS[org.kind].label}</span>
        </div>
        <div style={box}>
          {preview.map((it, i) => (
            <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '7px 0', fontSize: 13, borderBottom: i < preview.length - 1 || n > preview.length ? `1px solid ${t.divider}` : 0 }}>
              <span style={{ fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.title}</span>
              <span style={idText}>{it.id}</span>
            </div>
          ))}
          {n > preview.length && <div style={{ padding: '7px 0', fontSize: 12.5, color: t.text2 }}>and {(n - preview.length).toLocaleString()} more</div>}
        </div>
        {askProd ? (
          <Note>
            <strong>{askProd.orgId ? `${org.name} is a production org.` : `sfDesk couldn’t check what kind of org ${org.name} is,`}</strong> {askProd.orgId ? `Salesforce reports it as ${askProd.orgName ?? 'this org'}${askProd.edition ? ` (${askProd.edition})` : ''}.` : 'so it treats it as production.'} Integrations and people may count on {n === 1 ? 'this job' : 'these jobs'}.
          </Note>
        ) : (
          prod && (
            <Note>
              <strong>{org.name} is a production org.</strong> Integrations and people may count on {n === 1 ? 'this job' : 'these jobs'}.
            </Note>
          )
        )}
        {problem !== null && <RunError error={problem} org={org} />}
        {s.settings.showCommands && <CmdLine>{cmd.jobsAbort(org.target)}</CmdLine>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose} disabled={busy} style={{ flex: t.dlgBtnFlex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger onClick={() => void run()} disabled={busy} style={{ flex: t.dlgBtnFlex }}>
          {busy && <Spinner size={12} color="#ffffff" />}
          {busy ? (apex ? 'Aborting…' : 'Unscheduling…') : problem !== null ? 'Try again' : onProd ? `${verb} on production` : n === 1 ? verb : `${verb} ${n.toLocaleString()}`}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}
