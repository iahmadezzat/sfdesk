import { describe, expect, it } from 'vitest';
import {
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
  nextScheduled,
  normalizeJobs,
  scheduledApexCount,
  scheduledKind,
  scheduledState,
  sortJobs,
  sortScheduled,
  until,
  type JobRow,
  type ScheduledRow,
} from './jobs';

const job = (over: Partial<JobRow>): JobRow => ({
  id: '7075j00000AbCdEAAV',
  classId: '01p5j00000XyZ12AAB',
  className: 'NightlyCleanupBatch',
  type: 'BatchApex',
  status: 'Completed',
  detail: '',
  processed: 0,
  total: 0,
  errors: 0,
  method: '',
  created: '2026-12-07T08:00:00.000+0000',
  completed: '',
  userId: '005',
  user: 'Maya Chen',
  ...over,
});

const sched = (over: Partial<ScheduledRow>): ScheduledRow => ({
  id: '08e5j00000AAAAAAAA',
  name: 'Nightly cleanup',
  kind: '7',
  cron: '0 0 2 * * ?',
  state: 'WAITING',
  next: '2026-12-08T02:00:00.000+0000',
  previous: '',
  start: '',
  end: '',
  runs: 0,
  timeZone: 'Europe/London',
  userId: '005',
  user: 'Alex Morgan',
  created: '',
  className: 'NightlyCleanupSchedule',
  classId: '01p',
  ...over,
});

describe('normalizeJobs', () => {
  it('reads both lists, the allowance and which part failed', () => {
    const r = normalizeJobs({
      jobs: [{ id: '707A', class: 'SyncQueueable', type: 'Queueable', status: 'Queued', processed: 0, total: 0, errors: 0, user: null }, { nope: 1 }],
      scheduled: null,
      recentLimit: 500,
      recentFull: true,
      asyncDaily: { max: 250000, remaining: 249000 },
      errors: { scheduled: { message: 'sObject type CronTrigger is not supported.', name: 'INVALID_TYPE' } },
    });
    expect(r.jobs).toHaveLength(1);
    expect(r.jobs?.[0]).toMatchObject({ className: 'SyncQueueable', user: 'Unknown user', detail: '' });
    expect(r.scheduled).toBeNull();
    expect(r.recentFull).toBe(true);
    expect(r.daily).toEqual({ max: 250000, remaining: 249000 });
    expect(r.errors.scheduled?.name).toBe('INVALID_TYPE');
  });

  it('reads Salesforce times, which end in +0000', () => {
    const r = normalizeJobs({
      jobs: [{ id: '707FV00sgbeukEuYAI', status: 'Failed', created: '2026-12-07T15:45:12.000+0000', completed: null }],
      scheduled: [{ id: '08eFV00SIcCSxF6YML', next: '2026-12-08T00:00:00.000+0000', previous: '2026-12-07T15:00:00.966+0000', start: 'garbage', end: null }],
      failuresAll: true,
    });
    expect(r.jobs?.[0]).toMatchObject({ created: '2026-12-07T15:45:12.000Z', completed: '' });
    expect(r.scheduled?.[0]).toMatchObject({ next: '2026-12-08T00:00:00.000Z', previous: '2026-12-07T15:00:00.966Z', start: '', end: '' });
    expect(r.failuresAll).toBe(true);
  });

  it('copes with nothing', () => {
    const r = normalizeJobs(null);
    expect(r.jobs).toBeNull();
    expect(r.scheduled).toBeNull();
    expect(r.daily).toBeNull();
    expect(r.recentLimit).toBe(500);
  });
});

describe('Apex jobs', () => {
  it('knows where a job is', () => {
    expect(jobState(job({ status: 'Processing' }))).toBe('running');
    expect(jobState(job({ status: 'Preparing' }))).toBe('running');
    expect(jobState(job({ status: 'Queued' }))).toBe('queued');
    expect(jobState(job({ status: 'Holding' }))).toBe('holding');
    expect(jobState(job({ status: 'Failed' }))).toBe('failed');
    expect(jobState(job({ status: 'Aborted' }))).toBe('aborted');
    expect(jobState(job({ status: 'Completed' }))).toBe('done');
    expect(jobState(job({ status: 'Completed', errors: 2 }))).toBe('partial');
  });

  it('stops only jobs that haven’t finished', () => {
    for (const status of ['Holding', 'Queued', 'Preparing', 'Processing']) expect(canAbort({ status })).toBe(true);
    for (const status of ['Completed', 'Failed', 'Aborted']) expect(canAbort({ status })).toBe(false);
  });

  it('names a future job by its method', () => {
    expect(jobTitle(job({ type: 'Future', className: 'BillingCallout', method: 'sendInvoice' }))).toBe('BillingCallout.sendInvoice');
    expect(jobTitle(job({ className: '', classId: '' }))).toBe('Unknown class');
    // A job keeps its class's ID after the class is deleted, and Salesforce sends no name.
    expect(jobTitle(job({ className: '', classId: '01pFV006OtHNYzgYIH' }))).toBe('Deleted class');
  });

  it('times a job, finished or still going', () => {
    expect(jobDuration(job({ completed: '2026-12-07T08:01:30.000+0000' }))).toBe(90_000);
    const now = Date.parse('2026-12-07T08:05:00.000Z');
    expect(jobDuration(job({ status: 'Processing' }), now)).toBe(300_000);
    expect(jobDuration(job({ status: 'Completed', completed: '' }))).toBeNull();
    expect(jobProgress(job({ processed: 12, total: 40 }))).toBe(0.3);
    expect(jobProgress(job({ total: 0 }))).toBeNull();
  });

  it('puts running jobs first, then waiting ones, then the rest newest first', () => {
    const rows = [
      job({ id: 'a', status: 'Completed', created: '2026-12-07T09:00:00.000+0000' }),
      job({ id: 'b', status: 'Holding', created: '2026-12-07T07:00:00.000+0000' }),
      job({ id: 'c', status: 'Failed', created: '2026-12-07T10:00:00.000+0000' }),
      job({ id: 'd', status: 'Processing', created: '2026-12-06T10:00:00.000+0000' }),
      job({ id: 'e', status: 'Queued', created: '2026-12-07T06:00:00.000+0000' }),
    ];
    expect(sortJobs(rows).map((j) => j.id)).toEqual(['d', 'e', 'b', 'c', 'a']);
  });

  it('filters by type, status and words', () => {
    const rows = [
      job({ id: 'a', status: 'Failed', detail: 'First error: Too many SOQL queries: 101' }),
      job({ id: 'b', type: 'Queueable', className: 'SyncQueueable', status: 'Queued' }),
      job({ id: 'c', status: 'Completed', errors: 1 }),
      job({ id: 'd', status: 'Aborted', user: 'Omar Haddad' }),
    ];
    const ids = (f: Partial<Parameters<typeof filterJobs>[1]>) => filterJobs(rows, { search: '', type: 'all', status: 'all', ...f }).map((j) => j.id);
    expect(ids({})).toEqual(['a', 'b', 'c', 'd']);
    expect(ids({ status: 'active' })).toEqual(['b']);
    expect(ids({ status: 'problems' })).toEqual(['a', 'c']);
    expect(ids({ status: 'done' })).toEqual(['c']);
    expect(ids({ status: 'aborted' })).toEqual(['d']);
    expect(ids({ type: 'Queueable' })).toEqual(['b']);
    expect(ids({ search: 'soql 101' })).toEqual(['a']);
    expect(ids({ search: 'omar' })).toEqual(['d']);
  });

  it('counts what’s running, waiting and went wrong', () => {
    const s = jobStats([
      job({ status: 'Processing' }),
      job({ status: 'Processing', type: 'Queueable' }),
      job({ status: 'Preparing' }),
      job({ status: 'Queued' }),
      job({ status: 'Holding' }),
      job({ status: 'Holding' }),
      job({ status: 'Failed' }),
      job({ status: 'Completed', errors: 3 }),
      job({ status: 'Completed' }),
    ]);
    expect(s).toEqual({ running: 3, queued: 1, holding: 2, problems: 2, runningTypes: '2 batch, 1 queueable' });
  });
});

describe('scheduled jobs', () => {
  it('names the kinds Salesforce schedules', () => {
    expect(scheduledKind('7')).toEqual({ label: 'Scheduled Apex', group: 'apex' });
    expect(scheduledKind('8').group).toBe('reports');
    expect(scheduledKind('6').group).toBe('flows');
    expect(scheduledKind('Z')).toEqual({ label: 'Other', group: 'other' });
  });

  it('turns states into what they mean', () => {
    expect(scheduledState('WAITING')).toBe('waiting');
    expect(scheduledState('EXECUTING')).toBe('running');
    expect(scheduledState('ACQUIRED')).toBe('running');
    expect(scheduledState('PAUSED_BLOCKED')).toBe('paused');
    expect(scheduledState('BLOCKED')).toBe('blocked');
    expect(scheduledState('ERROR')).toBe('error');
    expect(scheduledState('COMPLETE')).toBe('done');
  });

  it('filters by type, state and words, and sorts soonest first', () => {
    const rows = [
      sched({ id: 'a', next: '2026-12-08T02:00:00.000+0000' }),
      sched({ id: 'b', name: 'Weekly pipeline', kind: '8', className: '', cron: '0 0 7 ? * MON', next: '2026-12-08T07:00:00.000+0000' }),
      sched({ id: 'c', name: 'Old import', state: 'COMPLETE', next: '' }),
      sched({ id: 'd', name: 'Broken sync', state: 'ERROR', next: '' }),
      sched({ id: 'e', name: 'Hourly sync', next: '2026-12-07T11:00:00.000+0000' }),
    ];
    const ids = (f: Partial<Parameters<typeof filterScheduled>[1]>) => filterScheduled(rows, { search: '', group: 'all', state: 'all', ...f }).map((r) => r.id);
    expect(ids({ group: 'reports' })).toEqual(['b']);
    expect(ids({ state: 'active' })).toEqual(['a', 'b', 'e']);
    expect(ids({ state: 'attention' })).toEqual(['d']);
    expect(ids({ state: 'done' })).toEqual(['c']);
    expect(ids({ search: 'mondays' })).toEqual([]);
    expect(ids({ search: 'every monday' })).toEqual(['b']);
    expect(sortScheduled(rows).map((r) => r.id)).toEqual(['e', 'a', 'b', 'd', 'c']);
    expect(nextScheduled(rows)?.id).toBe('e');
    expect(scheduledApexCount(rows)).toBe(3);
  });

  it('says when the next run is', () => {
    const now = Date.parse('2026-12-07T10:00:00.000Z');
    expect(until('2026-12-07T10:00:20.000Z', now)).toBe('now');
    expect(until('2026-12-07T10:05:00.000Z', now)).toBe('in 5 min');
    expect(until('2026-12-07T13:00:00.000Z', now)).toBe('in 3 h');
    expect(until('2026-12-09T10:00:00.000Z', now)).toBe('in 2 days');
    expect(until('2026-12-07T09:00:00.000Z', now)).toBe('overdue');
    expect(until('', now)).toBe('');
  });
});

describe('describeCron', () => {
  it.each([
    ['0 0 2 * * ?', 'Every day at 02:00'],
    ['0 30 8 ? * MON-FRI', 'Weekdays at 08:30'],
    ['0 30 8 ? * 2-6', 'Weekdays at 08:30'],
    ['0 0 3 ? * SUN', 'Every Sunday at 03:00'],
    ['0 0 3 ? * 2,4,6', 'Mondays, Wednesdays and Fridays at 03:00'],
    ['0 0 3 ? * SAT,SUN', 'Weekends at 03:00'],
    ['0 0 * * * ?', 'Every hour'],
    ['0 15 * * * ?', 'Every hour at :15'],
    ['0 0 8,12,16 * * ?', 'Every day at 08:00, 12:00 and 16:00'],
    ['0 0 9-17 ? * MON-FRI', 'Weekdays, every hour from 09:00 to 17:00'],
    ['0 0 0/4 * * ?', 'Every 4 hours from 00:00'],
    ['0 0 6 1 * ?', 'The 1st of every month at 06:00'],
    ['0 0 6 1,15 * ?', 'The 1st and 15th of every month at 06:00'],
    ['0 0 0 L * ?', 'The last day of every month at 00:00'],
    ['0 0 18 LW * ?', 'The last weekday of every month at 18:00'],
    ['0 0 10 ? * 6#2', 'The second Friday of every month at 10:00'],
    ['0 0 20 ? * 6L', 'The last Friday of every month at 20:00'],
    ['0 0 12 15 MAR ?', 'Every year on Mar 15 at 12:00'],
    ['0 0 12 1 JAN,APR,JUL,OCT ?', 'The 1st of Jan, Apr, Jul and Oct at 12:00'],
    ['0 0 1 1 1 ? 2027', 'Once, on Jan 1, 2027 at 01:00'],
    ['30 45 23 * * ?', 'Every day at 23:45:30'],
    ['0 0 13 ? * MON *', 'Every Monday at 13:00'],
    // Seen on a real sandbox.
    ['0 39 1 ? * 3', 'Every Tuesday at 01:39'],
    ['0 34 4 ? * 1,2,3,4,5,6,7', 'Every day at 04:34'],
    ['0 0 17 ? * * *', 'Every day at 17:00'],
    ['6 5 9 ? FEB,JUN,OCT 6#3', 'The third Friday of Feb, Jun and Oct at 09:05:06'],
    ['0 0 3 ? JAN MON', 'Every Monday in Jan at 03:00'],
  ])('%s', (expr, text) => {
    expect(describeCron(expr)).toBe(text);
  });

  it('writes times the way it is told', () => {
    expect(describeCron('0 30 8 ? * MON-FRI', (h, m) => `${h}.${m}`)).toBe('Weekdays at 8.30');
    expect(describeCron('0 0 9-17 ? * MON-FRI', (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`)).toBe('Weekdays, every hour from 9 AM to 5 PM');
  });

  it.each(['', 'not a cron', '0 0 25 * * ?', '0 */5 * * * ?', '0 0 2 1 * MON', '0 0 2 ? * FOO', '1 2 3 4 5 6 7 8'])('leaves %j as it is', (expr) => {
    expect(describeCron(expr)).toBeNull();
  });
});

describe('zoneNote', () => {
  it('names the zone only when it isn’t the computer’s', () => {
    expect(zoneNote('Africa/Cairo', 'Africa/Cairo')).toBeNull();
    expect(zoneNote('America/Los_Angeles', 'Africa/Cairo')).toBe('Los Angeles time');
    expect(zoneNote('GMT', 'Africa/Cairo')).toBe('GMT');
    expect(zoneNote('', 'Africa/Cairo')).toBeNull();
  });
});

describe('abortOutcome', () => {
  it('reads what stopped and what didn’t', () => {
    expect(abortOutcome({ aborted: ['707A'], failed: [{ id: '08eB', message: 'Invalid id' }], checked: true })).toEqual({ aborted: ['707A'], failed: [{ id: '08eB', message: 'Invalid id' }], checked: true });
    expect(abortOutcome({ aborted: ['707A'], failed: [], checked: false }).checked).toBe(false);
    expect(abortOutcome(null)).toEqual({ aborted: [], failed: [], checked: true });
  });
});
