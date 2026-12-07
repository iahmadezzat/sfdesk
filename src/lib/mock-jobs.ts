// Made-up Apex jobs and scheduled jobs for the browser preview, shaped like
// jobs_list's result (src-tauri/src/jobs.rs). Nothing here ships in the app's behaviour.

const MIN = 60_000;
const HOUR = 60 * MIN;

const id = (prefix: string, n: number) => `${prefix}5j0000${String(n).padStart(6, '0')}AAA`.slice(0, 18);

interface Job {
  id: string;
  classId: string;
  class: string;
  type: 'BatchApex' | 'Queueable' | 'Future';
  status: string;
  detail: string | null;
  processed: number;
  total: number;
  errors: number;
  method: string | null;
  created: number;
  completed: number | null;
  user: string;
}

interface Scheduled {
  id: string;
  name: string;
  kind: string;
  cron: string;
  state: string;
  next: number | null;
  previous: number | null;
  start: number;
  end: number | null;
  runs: number;
  user: string;
  created: number;
  class: string | null;
  /** When it isn't the computer's. */
  timeZone?: string;
}

/** The next time after `now`, at hour:minute local time, on a day `ok` accepts. */
function nextAt(now: number, hour: number, minute: number, ok: (d: Date) => boolean = () => true): number {
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  for (let i = 0; i < 400; i++) {
    if (d.getTime() > now && ok(d)) return d.getTime();
    d.setDate(d.getDate() + 1);
    d.setHours(hour, minute, 0, 0);
  }
  return now + 24 * HOUR;
}

const lastDay = (d: Date) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() === d.getDate();

export interface MockJobs {
  list(): { jobs: unknown[]; scheduled: unknown[]; recentLimit: number; recentFull: boolean; failuresAll: boolean; asyncDaily: { max: number; remaining: number }; errors: Record<string, never> };
  abort(ids: string[]): { aborted: string[]; failed: { id: string; message: string }[]; checked: boolean };
}

export function mockJobs(): MockJobs {
  const born = Date.now();
  const ago = (ms: number) => born - ms;
  const meName = 'Alex Morgan';
  let n = 0;
  const job = (j: Omit<Job, 'id' | 'classId'> & { classN?: number }): Job => {
    n++;
    return { ...j, id: id('707', 4200 + n), classId: id('01p', 300 + (j.classN ?? n)) };
  };
  const finished = (cls: string, type: Job['type'], at: number, ms: number, user: string, extra: Partial<Job> = {}): Job =>
    job({ class: cls, type, status: 'Completed', detail: null, processed: type === 'BatchApex' ? 12 : 0, total: type === 'BatchApex' ? 12 : 0, errors: 0, method: null, created: at, completed: at + ms, user, ...extra });

  const jobs: Job[] = [
    // Running now: a big batch that moves while the page is open, and a queueable.
    job({ class: 'AccountRollupBatch', type: 'BatchApex', status: 'Processing', detail: null, processed: 46, total: 120, errors: 0, method: null, created: ago(6 * MIN), completed: null, user: meName }),
    job({ class: 'ErpOrderSyncJob', type: 'Queueable', status: 'Processing', detail: null, processed: 0, total: 0, errors: 0, method: null, created: ago(40_000), completed: null, user: 'Integration User' }),
    // Waiting.
    job({ class: 'OpportunitySyncQueueable', type: 'Queueable', status: 'Queued', detail: null, processed: 0, total: 0, errors: 0, method: null, created: ago(20_000), completed: null, user: 'Maya Chen' }),
    job({ class: 'LeadScoringBatch', type: 'BatchApex', status: 'Holding', detail: null, processed: 0, total: 0, errors: 0, method: null, created: ago(4 * MIN), completed: null, user: 'Automated Process' }),
    job({ class: 'ContactDedupeBatch', type: 'BatchApex', status: 'Holding', detail: null, processed: 0, total: 0, errors: 0, method: null, created: ago(2 * MIN), completed: null, user: 'Priya Nair' }),
    // Went wrong.
    job({ class: 'InvoiceReminderBatch', type: 'BatchApex', status: 'Failed', detail: 'First error: System.LimitException: Too many SOQL queries: 101', processed: 3, total: 18, errors: 1, method: null, created: ago(2 * HOUR), completed: ago(2 * HOUR - 74_000), user: 'Automated Process' }),
    job({ class: 'AddressValidator', type: 'Future', status: 'Failed', detail: 'System.CalloutException: Read timed out', processed: 0, total: 0, errors: 0, method: 'validate', created: ago(5 * HOUR), completed: ago(5 * HOUR - 120_000), user: 'Omar Haddad' }),
    finished('NightlyCleanupBatch', 'BatchApex', ago(9 * HOUR), 26 * MIN, 'Automated Process', { processed: 40, total: 40, errors: 2, detail: 'First error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record: []' }),
    job({ class: 'QuoteRecalcBatch', type: 'BatchApex', status: 'Aborted', detail: null, processed: 7, total: 30, errors: 0, method: null, created: ago(27 * HOUR), completed: ago(26 * HOUR), user: 'Omar Haddad' }),
  ];
  // The rest of the week: what usually runs, and runs fine.
  const usual: [string, Job['type'], string | null, string, number][] = [
    ['ErpOrderSyncJob', 'Queueable', null, 'Integration User', 2_400],
    ['BillingCallout', 'Future', 'sendInvoice', 'Maya Chen', 1_100],
    ['SlackNotifier', 'Queueable', null, 'Automated Process', 800],
    ['DataArchiveBatch', 'BatchApex', null, 'Automated Process', 14 * MIN],
    ['OpportunitySyncQueueable', 'Queueable', null, 'Maya Chen', 3_100],
    ['AddressValidator', 'Future', 'validate', 'Sara Ali', 1_900],
  ];
  for (let i = 0; i < 34; i++) {
    const [cls, type, method, user, ms] = usual[i % usual.length];
    jobs.push(finished(cls, type, ago((i + 1) * 4.3 * HOUR + (i % 5) * 7 * MIN), ms + (i % 4) * 400, user, { method }));
  }

  const now = born;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const twoDays = new Date(now + 2 * 24 * HOUR);
  twoDays.setHours(23, 0, 0, 0);
  const s = (k: number, x: Omit<Scheduled, 'id' | 'created' | 'start'> & { since?: number }): Scheduled => ({ ...x, id: id('08e', 900 + k), start: ago(x.since ?? 120 * 24 * HOUR), created: ago(x.since ?? 120 * 24 * HOUR) });
  const scheduled: Scheduled[] = [
    s(1, { name: 'Nightly cleanup', kind: '7', cron: '0 0 2 * * ?', state: 'WAITING', next: nextAt(now, 2, 0), previous: nextAt(now, 2, 0) - 24 * HOUR, end: null, runs: 212, user: meName, class: 'NightlyCleanupSchedule' }),
    s(2, { name: 'Hourly ERP sync', kind: '7', cron: '0 0 * * * ?', state: 'WAITING', next: Math.ceil((now + 1) / HOUR) * HOUR, previous: Math.ceil((now + 1) / HOUR) * HOUR - HOUR, end: null, runs: 5_086, user: 'Integration User', class: 'ErpSyncSchedule' }),
    s(3, { name: 'Weekday lead scoring', kind: '7', cron: '0 30 7 ? * MON-FRI', state: 'WAITING', next: nextAt(now, 7, 30, (d) => d.getDay() >= 1 && d.getDay() <= 5), previous: null, end: null, runs: 61, user: 'Priya Nair', class: 'LeadScoringSchedule', since: 90 * 24 * HOUR }),
    s(4, { name: 'Month-end close', kind: '7', cron: '0 0 22 L * ?', state: 'WAITING', next: nextAt(now, 22, 0, lastDay), previous: null, end: null, runs: 4, user: meName, class: 'MonthEndCloseSchedule' }),
    s(5, { name: 'Weekly pipeline report', kind: '8', cron: '0 0 7 ? * MON', state: 'WAITING', next: nextAt(now, 7, 0, (d) => d.getDay() === 1), previous: null, end: null, runs: 17, user: 'Priya Nair', class: null }),
    s(6, { name: 'Sales dashboard refresh', kind: '3', cron: '0 0 6,12,18 * * ?', state: 'WAITING', next: Math.min(nextAt(now, 6, 0), nextAt(now, 12, 0), nextAt(now, 18, 0)), previous: null, end: null, runs: 361, user: 'Maya Chen', class: null }),
    s(7, { name: 'Renewal reminders', kind: '6', cron: '0 0 9 * * ?', state: 'WAITING', next: nextAt(now, 9, 0), previous: null, end: null, runs: 98, user: 'Maya Chen', class: null }),
    s(8, { name: 'Weekly data export', kind: '1', cron: '0 0 3 ? * SUN', state: 'WAITING', next: nextAt(now, 3, 0, (d) => d.getDay() === 0), previous: null, end: null, runs: 52, user: meName, class: null, since: 370 * 24 * HOUR }),
    s(9, { name: 'Fix duplicate accounts (one-off)', kind: '7', cron: `0 0 23 ${twoDays.getDate()} ${twoDays.getMonth() + 1} ? ${twoDays.getFullYear()}`, state: 'WAITING', next: twoDays.getTime(), previous: null, end: twoDays.getTime(), runs: 0, user: 'Omar Haddad', class: 'DedupeAccountsSchedule', since: 3 * HOUR }),
    s(10, { name: 'Territory sync (legacy)', kind: '7', cron: '0 15 4 * * ?', state: 'ERROR', next: null, previous: ago(36 * HOUR), end: null, runs: 803, user: 'Omar Haddad', class: 'TerritorySyncSchedule', since: 900 * 24 * HOUR }),
    s(11, { name: 'Quarterly archive', kind: '7', cron: '0 0 1 1 JAN,APR,JUL,OCT ?', state: 'PAUSED', next: null, previous: ago(67 * 24 * HOUR), end: null, runs: 6, user: meName, class: 'QuarterlyArchiveSchedule', since: 540 * 24 * HOUR, timeZone: 'America/Los_Angeles' }),
  ];

  // As Salesforce writes times: UTC, with +0000.
  const isoOf = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString().replace('Z', '+0000'));
  const progress = (j: Job): Job => {
    if (j.class !== 'AccountRollupBatch' || j.status !== 'Processing') return j;
    const done = Math.min(j.total, j.processed + Math.floor((Date.now() - born) / 2500));
    return done >= j.total ? { ...j, processed: j.total, status: 'Completed', completed: born + (j.total - j.processed) * 2500 } : { ...j, processed: done };
  };

  return {
    list() {
      return {
        jobs: jobs.map(progress).map((j) => ({
          id: j.id,
          classId: j.classId,
          class: j.class,
          type: j.type,
          status: j.status,
          detail: j.detail,
          processed: j.processed,
          total: j.total,
          errors: j.errors,
          method: j.method,
          created: isoOf(j.created),
          completed: isoOf(j.completed),
          userId: id('005', j.user.length),
          user: j.user,
        })),
        scheduled: scheduled.map((x) => ({
          id: x.id,
          name: x.name,
          kind: x.kind,
          cron: x.cron,
          state: x.state,
          next: isoOf(x.next),
          previous: isoOf(x.previous),
          start: isoOf(x.start),
          end: isoOf(x.end),
          runs: x.runs,
          timeZone: x.timeZone ?? tz,
          userId: id('005', x.user.length),
          user: x.user,
          created: isoOf(x.created),
          class: x.class,
          classId: x.class ? id('01p', 700 + x.class.length) : null,
        })),
        recentLimit: 500,
        recentFull: false,
        failuresAll: true,
        asyncDaily: { max: 250_000, remaining: 250_000 - 1_284 - Math.floor((Date.now() - born) / 2500) },
        errors: {},
      };
    },
    abort(ids) {
      const aborted: string[] = [];
      const failed: { id: string; message: string }[] = [];
      for (const x of ids) {
        const i = jobs.findIndex((j) => j.id === x);
        if (i >= 0) {
          const j = progress(jobs[i]);
          if (['Holding', 'Queued', 'Preparing', 'Processing'].includes(j.status)) {
            jobs[i] = { ...j, status: 'Aborted', completed: Date.now() };
            aborted.push(x);
          } else failed.push({ id: x, message: 'The job has already finished.' });
          continue;
        }
        const k = scheduled.findIndex((r) => r.id === x);
        if (k >= 0) {
          scheduled.splice(k, 1);
          aborted.push(x);
        } else failed.push({ id: x, message: `Invalid id: ${x}` });
      }
      return { aborted, failed, checked: true };
    },
  };
}
