// The Jobs page's logic: Apex jobs (batch, queueable and future, from
// AsyncApexJob), scheduled jobs (CronTrigger), what each state means, which can
// be stopped, filters, and Salesforce's cron expressions in plain words.

import { parseSfTime } from './orginfo';

/** One batch, queueable or future job. */
export interface JobRow {
  id: string;
  classId: string;
  /** The class, with its namespace as `ns.Name`. Empty when Salesforce didn't say. */
  className: string;
  /** BatchApex, Queueable or Future. */
  type: string;
  /** Holding, Queued, Preparing, Processing, Completed, Failed or Aborted. */
  status: string;
  /** Salesforce's error for a failed job, or the first error of a batch job that had some. */
  detail: string;
  processed: number;
  total: number;
  /** Batches that failed. */
  errors: number;
  /** A future job's method. */
  method: string;
  created: string;
  completed: string;
  userId: string;
  user: string;
}

/** One scheduled job: Apex, a report, a dashboard refresh, a flow… */
export interface ScheduledRow {
  id: string;
  name: string;
  /** CronJobDetail.JobType: '7' is scheduled Apex. */
  kind: string;
  cron: string;
  /** WAITING, ACQUIRED, EXECUTING, PAUSED, BLOCKED, PAUSED_BLOCKED, ERROR or COMPLETE. */
  state: string;
  next: string;
  previous: string;
  start: string;
  end: string;
  runs: number;
  timeZone: string;
  userId: string;
  user: string;
  created: string;
  className: string;
  classId: string;
}

export interface JobList {
  /** Null when they couldn't be read: `errors.jobs` says why. */
  jobs: JobRow[] | null;
  scheduled: ScheduledRow[] | null;
  /** How many finished jobs were asked for, and whether there were that many. */
  recentLimit: number;
  recentFull: boolean;
  /** Whether every failure of the last 7 days is in `jobs`, even when the newest finished jobs don't reach back that far. */
  failuresAll: boolean;
  /** Today's async Apex runs allowed and left. */
  daily: { max: number; remaining: number } | null;
  errors: Partial<Record<'jobs' | 'scheduled', { message: string; name: string | null }>>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Salesforce's `2026-12-07T15:45:12.000+0000` as `2026-12-07T15:45:12.000Z`, which every date parser reads. */
const time = (v: unknown) => {
  const ms = parseSfTime(str(v));
  return ms === null ? '' : new Date(ms).toISOString();
};

export function normalizeJobs(result: unknown): JobList {
  const r = isObj(result) ? result : {};
  const jobs = Array.isArray(r.jobs)
    ? r.jobs
        .filter((x): x is Record<string, unknown> => isObj(x) && typeof x.id === 'string')
        .map((x) => ({
          id: str(x.id),
          classId: str(x.classId),
          className: str(x.class),
          type: str(x.type),
          status: str(x.status),
          detail: str(x.detail),
          processed: num(x.processed),
          total: num(x.total),
          errors: num(x.errors),
          method: str(x.method),
          created: time(x.created),
          completed: time(x.completed),
          userId: str(x.userId),
          user: str(x.user) || 'Unknown user',
        }))
    : null;
  const scheduled = Array.isArray(r.scheduled)
    ? r.scheduled
        .filter((x): x is Record<string, unknown> => isObj(x) && typeof x.id === 'string')
        .map((x) => ({
          id: str(x.id),
          name: str(x.name) || 'Unnamed job',
          kind: str(x.kind),
          cron: str(x.cron),
          state: str(x.state),
          next: time(x.next),
          previous: time(x.previous),
          start: time(x.start),
          end: time(x.end),
          runs: num(x.runs),
          timeZone: str(x.timeZone),
          userId: str(x.userId),
          user: str(x.user) || 'Unknown user',
          created: time(x.created),
          className: str(x.class),
          classId: str(x.classId),
        }))
    : null;
  const d = isObj(r.asyncDaily) ? r.asyncDaily : null;
  const daily = d && typeof d.max === 'number' && typeof d.remaining === 'number' ? { max: d.max, remaining: d.remaining } : null;
  const errors: JobList['errors'] = {};
  if (isObj(r.errors)) {
    for (const k of ['jobs', 'scheduled'] as const) {
      const e = r.errors[k];
      if (isObj(e)) errors[k] = { message: str(e.message) || 'Salesforce didn’t say why.', name: typeof e.name === 'string' ? e.name : null };
    }
  }
  return { jobs, scheduled, recentLimit: num(r.recentLimit) || 500, recentFull: r.recentFull === true, failuresAll: r.failuresAll === true, daily, errors };
}

// ---------------------------------------------------------------------------
// Apex jobs
// ---------------------------------------------------------------------------

export type JobType = 'BatchApex' | 'Queueable' | 'Future';
export const JOB_TYPES: { key: JobType; label: string }[] = [
  { key: 'BatchApex', label: 'Batch' },
  { key: 'Queueable', label: 'Queueable' },
  { key: 'Future', label: 'Future' },
];
export const typeLabel = (type: string) => JOB_TYPES.find((t) => t.key === type)?.label ?? type;

/** Where a job is: running, waiting (queued or in the flex queue), or how it ended. */
export type JobState = 'running' | 'queued' | 'holding' | 'failed' | 'partial' | 'done' | 'aborted';

export function jobState(j: Pick<JobRow, 'status' | 'errors'>): JobState {
  switch (j.status) {
    case 'Processing':
    case 'Preparing':
      return 'running';
    case 'Queued':
      return 'queued';
    case 'Holding':
      return 'holding';
    case 'Failed':
      return 'failed';
    case 'Aborted':
      return 'aborted';
    default:
      return j.errors > 0 ? 'partial' : 'done';
  }
}

export const JOB_STATES: Record<JobState, { label: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'gray' | 'accent'; hint: string }> = {
  running: { label: 'Running', tone: 'accent', hint: 'Salesforce is running it now.' },
  queued: { label: 'Queued', tone: 'slate', hint: 'Waiting for Salesforce to start it. Jobs start when the org has room, usually within seconds.' },
  holding: { label: 'In flex queue', tone: 'slate', hint: 'Waiting in the Apex flex queue. Salesforce runs 5 batch jobs at a time and starts this one when a slot frees up.' },
  failed: { label: 'Failed', tone: 'red', hint: '' },
  partial: { label: 'Finished with errors', tone: 'amber', hint: 'It finished, but some batches failed. The first error is above.' },
  done: { label: 'Completed', tone: 'green', hint: '' },
  aborted: { label: 'Aborted', tone: 'gray', hint: 'Someone stopped it before it finished.' },
};

/** Jobs that haven't finished can be stopped. */
export const canAbort = (j: Pick<JobRow, 'status'>) => j.status === 'Holding' || j.status === 'Queued' || j.status === 'Preparing' || j.status === 'Processing';

/** What to call a job: its class, and a future job's method. A job keeps its class's ID after the class is deleted. */
export function jobTitle(j: Pick<JobRow, 'className' | 'classId' | 'method' | 'type'>): string {
  const cls = j.className || (j.classId ? 'Deleted class' : 'Unknown class');
  return j.method && j.type === 'Future' ? `${cls}.${j.method}` : cls;
}

/** How long it ran, or has been going for. */
export function jobDuration(j: Pick<JobRow, 'created' | 'completed' | 'status'>, now = Date.now()): number | null {
  const from = Date.parse(j.created);
  if (!Number.isFinite(from)) return null;
  const to = j.completed ? Date.parse(j.completed) : canAbort(j) ? now : NaN;
  return Number.isFinite(to) ? Math.max(0, to - from) : null;
}

/** A batch job's share done, 0 to 1. Null when it has no batches yet. */
export const jobProgress = (j: Pick<JobRow, 'processed' | 'total'>) => (j.total > 0 ? Math.min(1, j.processed / j.total) : null);

const STATE_ORDER: Record<JobState, number> = { running: 0, queued: 1, holding: 2, failed: 3, partial: 3, done: 3, aborted: 3 };

/** Running first, then waiting, then the finished ones; newest first in each. */
export function sortJobs(rows: JobRow[]): JobRow[] {
  return [...rows].sort((a, b) => STATE_ORDER[jobState(a)] - STATE_ORDER[jobState(b)] || b.created.localeCompare(a.created));
}

export type JobFilter = 'all' | 'active' | 'problems' | 'done' | 'aborted';

export function filterJobs(rows: JobRow[], f: { search: string; type: JobType | 'all'; status: JobFilter }): JobRow[] {
  const words = f.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((j) => {
    if (f.type !== 'all' && j.type !== f.type) return false;
    const st = jobState(j);
    if (f.status === 'active' && !canAbort(j)) return false;
    if (f.status === 'problems' && st !== 'failed' && st !== 'partial') return false;
    if (f.status === 'done' && st !== 'done' && st !== 'partial') return false;
    if (f.status === 'aborted' && st !== 'aborted') return false;
    if (!words.length) return true;
    const hay = `${jobTitle(j)} ${typeLabel(j.type)} ${j.user} ${j.detail} ${JOB_STATES[st].label} ${j.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export interface JobStats {
  running: number;
  queued: number;
  holding: number;
  /** Failed, or finished with failed batches. */
  problems: number;
  /** Running jobs by type: "2 batch, 1 queueable". */
  runningTypes: string;
}

export function jobStats(rows: JobRow[]): JobStats {
  const s = { running: 0, queued: 0, holding: 0, problems: 0 };
  const types = new Map<string, number>();
  for (const j of rows) {
    const st = jobState(j);
    if (st === 'running') {
      s.running++;
      types.set(j.type, (types.get(j.type) ?? 0) + 1);
    } else if (st === 'queued') s.queued++;
    else if (st === 'holding') s.holding++;
    else if (st === 'failed' || st === 'partial') s.problems++;
  }
  const runningTypes = JOB_TYPES.filter((t) => types.get(t.key))
    .map((t) => `${types.get(t.key)} ${t.label.toLowerCase()}`)
    .join(', ');
  return { ...s, runningTypes };
}

// ---------------------------------------------------------------------------
// Scheduled jobs
// ---------------------------------------------------------------------------

export type ScheduledGroup = 'apex' | 'reports' | 'flows' | 'other';

/** CronJobDetail.JobType codes Salesforce uses. Others show as "Other". */
const KINDS: Record<string, { label: string; group: ScheduledGroup }> = {
  '0': { label: 'Data export', group: 'other' },
  '1': { label: 'Data export', group: 'other' },
  '3': { label: 'Dashboard refresh', group: 'reports' },
  '4': { label: 'Reporting snapshot', group: 'reports' },
  '6': { label: 'Scheduled flow', group: 'flows' },
  '7': { label: 'Scheduled Apex', group: 'apex' },
  '8': { label: 'Report', group: 'reports' },
  '9': { label: 'Batch Apex', group: 'apex' },
  A: { label: 'Report notification', group: 'reports' },
};

export function scheduledKind(code: string): { label: string; group: ScheduledGroup } {
  return KINDS[code] ?? { label: 'Other', group: 'other' };
}

export const SCHEDULED_GROUPS: { key: ScheduledGroup; label: string }[] = [
  { key: 'apex', label: 'Apex' },
  { key: 'reports', label: 'Reports & dashboards' },
  { key: 'flows', label: 'Flows' },
  { key: 'other', label: 'Other' },
];

export type ScheduledState = 'waiting' | 'running' | 'paused' | 'blocked' | 'error' | 'done';

export function scheduledState(state: string): ScheduledState {
  switch (state) {
    case 'ACQUIRED':
    case 'EXECUTING':
      return 'running';
    case 'PAUSED':
    case 'PAUSED_BLOCKED':
      return 'paused';
    case 'BLOCKED':
      return 'blocked';
    case 'ERROR':
      return 'error';
    case 'COMPLETE':
      return 'done';
    default:
      return 'waiting';
  }
}

export const SCHEDULED_STATES: Record<ScheduledState, { label: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'gray' | 'accent'; hint: string }> = {
  waiting: { label: 'Scheduled', tone: 'green', hint: '' },
  running: { label: 'Running', tone: 'accent', hint: 'It’s running now.' },
  paused: { label: 'Paused', tone: 'amber', hint: 'Salesforce paused it, so it won’t run until it’s resumed.' },
  blocked: { label: 'Blocked', tone: 'amber', hint: 'Its next run is waiting for an earlier run to finish.' },
  error: { label: 'Error', tone: 'red', hint: 'Salesforce couldn’t run it. The class may have changed or been deleted. Schedule it again to fix it.' },
  done: { label: 'Finished', tone: 'gray', hint: 'It won’t run again. Unschedule it to tidy up.' },
};

export type ScheduledFilter = 'all' | 'active' | 'attention' | 'done';

export function filterScheduled(rows: ScheduledRow[], f: { search: string; group: ScheduledGroup | 'all'; state: ScheduledFilter }): ScheduledRow[] {
  const words = f.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    const kind = scheduledKind(r.kind);
    if (f.group !== 'all' && kind.group !== f.group) return false;
    const st = scheduledState(r.state);
    if (f.state === 'active' && st !== 'waiting' && st !== 'running') return false;
    if (f.state === 'attention' && st !== 'paused' && st !== 'blocked' && st !== 'error') return false;
    if (f.state === 'done' && st !== 'done') return false;
    if (!words.length) return true;
    const hay = `${r.name} ${r.className} ${kind.label} ${r.user} ${r.cron} ${describeCron(r.cron, localTime) ?? ''} ${SCHEDULED_STATES[st].label} ${r.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Soonest next run first; jobs with no next run (finished, paused) last, by name. */
export function sortScheduled(rows: ScheduledRow[]): ScheduledRow[] {
  return [...rows].sort((a, b) => {
    if (a.next && b.next) return a.next.localeCompare(b.next) || a.name.localeCompare(b.name);
    if (a.next || b.next) return a.next ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** Salesforce allows 100 scheduled Apex jobs at a time. */
export const SCHEDULED_APEX_MAX = 100;

/** Scheduled Apex jobs that count toward the 100. */
export const scheduledApexCount = (rows: ScheduledRow[]) => rows.filter((r) => r.kind === '7' && scheduledState(r.state) !== 'done').length;

/** The next job to run, if any. */
export function nextScheduled(rows: ScheduledRow[]): ScheduledRow | null {
  return sortScheduled(rows.filter((r) => r.next && scheduledState(r.state) !== 'done'))[0] ?? null;
}

/** "in 5 min", "in 3 h", "in 2 days", "now". */
export function until(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const s = Math.round((at - now) / 1000);
  if (s < 45) return s < -90 ? 'overdue' : 'now';
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86_400) return `in ${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86_400);
  return `in ${d} ${d === 1 ? 'day' : 'days'}`;
}

// ---------------------------------------------------------------------------
// Cron expressions
// ---------------------------------------------------------------------------

// Salesforce's cron: Seconds Minutes Hours Day_of_month Month Day_of_week [Year].
// Day of week is 1 (Sunday) to 7 (Saturday), or SUN to SAT.

const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NTH = ['', 'first', 'second', 'third', 'fourth', 'fifth'];

const any = (f: string) => f === '*' || f === '?';
const int = (f: string, min: number, max: number): number | null => {
  if (!/^\d{1,4}$/.test(f)) return null;
  const n = Number(f);
  return n >= min && n <= max ? n : null;
};
const pad = (n: number) => String(n).padStart(2, '0');
const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${s}`;
};
/** "a", "a and b", "a, b and c". */
export const listText = (items: string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** A day of the week, 0 (Sunday) to 6, from 1-7 or SUN-SAT. */
function dayOf(f: string): number | null {
  const name = DOW.indexOf(f.toUpperCase());
  if (name >= 0) return name;
  const n = int(f, 1, 7);
  return n === null ? null : n - 1;
}

function monthOf(f: string): number | null {
  const name = MON.indexOf(f.toUpperCase());
  if (name >= 0) return name;
  const n = int(f, 1, 12);
  return n === null ? null : n - 1;
}

/** Items of a list field with ranges ("MON-FRI", "1,15", "JAN-MAR"), as a sorted set; null if it uses anything else. */
function listOf(f: string, one: (x: string) => number | null): number[] | null {
  const out = new Set<number>();
  for (const part of f.split(',')) {
    const [a, b, extra] = part.split('-');
    if (extra !== undefined) return null;
    const from = one(a);
    const to = b === undefined ? from : one(b);
    if (from === null || to === null || to < from) return null;
    for (let i = from; i <= to; i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

/** Writes a time of day: 24-hour "08:30" unless the page passes the computer's own format. */
export type TimeFormat = (hour: number, minute: number, second: number) => string;
const hhmm: TimeFormat = (h, m, s) => `${pad(h)}:${pad(m)}${s ? `:${pad(s)}` : ''}`;

/** This computer's way of writing a time, like "8:30 AM" or "08:30". */
export const localTime: TimeFormat = (h, m, s) =>
  new Date(Date.UTC(2000, 0, 1, h, m, s)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: s ? '2-digit' : undefined, timeZone: 'UTC' });

function timeText(sec: string, min: string, hour: string, fmt: TimeFormat): string | null {
  const s = int(sec, 0, 59);
  const m = int(min, 0, 59);
  if (s === null || m === null) return null;
  const at = (h: number) => fmt(h, m, s);
  if (hour === '*') return m === 0 && !s ? 'every hour' : `every hour at :${pad(m)}`;
  const step = /^(\d{1,2})\/(\d{1,2})$/.exec(hour);
  if (step) {
    const from = int(step[1], 0, 23);
    const every = int(step[2], 1, 23);
    if (from === null || every === null) return null;
    return every === 1 ? `every hour from ${at(from)}` : `every ${every} hours from ${at(from)}`;
  }
  const range = /^(\d{1,2})-(\d{1,2})$/.exec(hour);
  if (range) {
    const from = int(range[1], 0, 23);
    const to = int(range[2], 0, 23);
    if (from === null || to === null || to < from) return null;
    return `every hour from ${at(from)} to ${at(to)}`;
  }
  const hours = listOf(hour, (x) => int(x, 0, 23));
  return hours ? `at ${listText(hours.map(at))}` : null;
}

function weekText(dow: string): string | null {
  // "6#2": the second Friday of the month. "6L": the last Friday.
  const nth = /^(\w{1,3})#([1-5])$/.exec(dow);
  if (nth) {
    const d = dayOf(nth[1]);
    return d === null ? null : `the ${NTH[Number(nth[2])]} ${DAY_NAMES[d]} of every month`;
  }
  const last = /^(\w{1,3})L$/i.exec(dow);
  if (last) {
    const d = dayOf(last[1]);
    return d === null ? null : `the last ${DAY_NAMES[d]} of every month`;
  }
  const days = listOf(dow, dayOf);
  if (!days) return null;
  const key = days.join('');
  if (key === '0123456') return 'every day';
  if (key === '12345') return 'weekdays';
  if (key === '06') return 'weekends';
  if (days.length === 1) return `every ${DAY_NAMES[days[0]]}`;
  return listText(days.map((d) => `${DAY_NAMES[d]}s`));
}

function monthDays(dom: string): string | null {
  if (dom === 'L') return 'the last day';
  if (dom === 'LW') return 'the last weekday';
  const near = /^(\d{1,2})W$/.exec(dom);
  if (near) {
    const d = int(near[1], 1, 31);
    return d === null ? null : `the weekday nearest the ${ordinal(d)}`;
  }
  const days = listOf(dom, (x) => int(x, 1, 31));
  return days ? `the ${listText(days.map(ordinal))}` : null;
}

/**
 * A Salesforce cron expression in plain words, like "Weekdays at 08:30" or
 * "The 1st of every month at 06:00". Times are in the job's time zone, written
 * by `fmt`. Null when the expression is one this doesn't put into words; show it as is.
 */
export function describeCron(expr: string, fmt: TimeFormat = hhmm): string | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length < 6 || parts.length > 7) return null;
  const [sec, min, hour, dom, mon, dow, year] = parts;
  const time = timeText(sec, min, hour, fmt);
  if (!time) return null;
  const hourly = time.startsWith('every');

  let day: string | null;
  if (year !== undefined && !any(year)) {
    // Once, on one date.
    const y = int(year, 1970, 2199);
    const d = int(dom, 1, 31);
    const m = monthOf(mon);
    if (y === null || d === null || m === null || !any(dow) || hourly) return null;
    return `Once, on ${MONTH_SHORT[m]} ${d}, ${y} ${time}`;
  } else if (!any(dow)) {
    if (!any(dom)) return null;
    day = weekText(dow);
    if (day && mon !== '*') {
      const months = listOf(mon, monthOf);
      const names = months && listText(months.map((m) => MONTH_SHORT[m]));
      // "The third Friday of Feb, Jun and Oct", but "Every Tuesday in Feb".
      day = !names ? null : day.endsWith(' of every month') ? `${day.slice(0, -' of every month'.length)} of ${names}` : `${day} in ${names}`;
    }
  } else if (!any(dom)) {
    const days = monthDays(dom);
    if (!days) return null;
    if (mon === '*') day = `${days} of every month`;
    else {
      const months = listOf(mon, monthOf);
      if (!months) return null;
      const single = /^\d{1,2}$/.test(dom);
      day = months.length === 1 && single ? `every year on ${MONTH_SHORT[months[0]]} ${Number(dom)}` : `${days} of ${listText(months.map((m) => MONTH_SHORT[m]))}`;
    }
  } else if (mon === '*') {
    day = 'every day';
  } else {
    const months = listOf(mon, monthOf);
    day = months ? `every day in ${listText(months.map((m) => MONTH_SHORT[m]))}` : null;
  }
  if (!day) return null;

  const text = day === 'every day' && hourly ? time : hourly ? `${day}, ${time}` : `${day} ${time}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The computer's time zone, like `Africa/Cairo`. */
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/**
 * A schedule's times are in the time zone of the person who scheduled it. When
 * that isn't the computer's, the place to say after them: `America/Los_Angeles`
 * is "Los Angeles time". Null when it's the same zone, or not known.
 */
export function zoneNote(zone: string, local = localZone()): string | null {
  if (!zone || zone === local) return null;
  const place = zone.split('/').pop()?.replace(/_/g, ' ') ?? zone;
  return zone.includes('/') ? `${place} time` : zone;
}

/** The outcome of an abort: which jobs stopped and which Salesforce refused, with why. */
export interface AbortOutcome {
  aborted: string[];
  failed: { id: string; message: string }[];
  /** False when Salesforce didn't say which it refused: read the jobs again to see. */
  checked: boolean;
}

export function abortOutcome(result: unknown): AbortOutcome {
  const r = isObj(result) ? result : {};
  return {
    aborted: Array.isArray(r.aborted) ? r.aborted.filter((x): x is string => typeof x === 'string') : [],
    failed: Array.isArray(r.failed) ? r.failed.filter(isObj).map((f) => ({ id: str(f.id), message: str(f.message) || 'Salesforce didn’t stop this job.' })) : [],
    checked: r.checked !== false,
  };
}
