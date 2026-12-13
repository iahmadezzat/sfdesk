// The Backup page in the browser preview: acme's objects with record counts (a
// few Salesforce won't count), a saved plan for acme-prod with a week of daily
// backups in its folder, and a pretend backup that runs through every phase in
// about half a minute. Other connections start with no plan, and smaller orgs.
//
// URL switches:
//   ?backup=new      acme-prod has no plan yet (no folder chosen)
//   ?backup=running  a backup of acme-prod is halfway through its records
//   ?backup=done     the last backup finished, with a few problems
//   &zip=1           acme-prod's backups are zipped (and the plan zips them)

import type { Backend } from './backend';
import { normalizePlan, type BackupPick, type BackupPlan, type BackupState, type BackupStatus, type ObjectStatus } from './backup';
import { mockRestoreCalls, type RestoreCalls } from './mock-restore';
import type { Ran } from './types';

interface Host {
  signedIn(target: string): { username: string; alias?: string | null; orgId?: string; isSandbox?: boolean; scratch?: boolean };
  productionCheck(o: unknown, confirmed: string | null, message: string): Promise<void>;
  ran(command: string, ms: number, result?: unknown): Promise<Ran>;
  fail(message: string, name?: string): never;
}

type BackupCalls = Pick<Backend, 'backupObjects' | 'backupCount' | 'backupStart' | 'backupStatus' | 'backupStop' | 'backupPlanGet' | 'backupPlanSet' | 'backupHistory' | 'backupManifest' | 'backupReveal' | 'backupDelete'> & RestoreCalls;

const HOME = '/Users/alex';
export const MOCK_BACKUP_FOLDER = `${HOME}/Backups/Salesforce`;
const API = 'services/data/v68.0';

/** acme-prod's objects: label, records, and Salesforce's answer when it won't count them. */
const OBJECTS: [string, string, number | string][] = [
  ['Account', 'Account', 48_210],
  ['AccountContactRelation', 'Account Contact Relationship', 54_120],
  ['AccountHistory', 'Account History', 210_554],
  ['Asset', 'Asset', 15_602],
  ['AsyncApexJob', 'Apex Job', 3_018],
  ['Attachment', 'Attachment', 18_420],
  ['Campaign', 'Campaign', 312],
  ['CampaignMember', 'Campaign Member', 28_440],
  ['Case', 'Case', 88_519],
  ['CaseComment', 'Case Comment', 140_220],
  ['CaseHistory', 'Case History', 330_918],
  ['Contact', 'Contact', 131_442],
  ['ContactHistory', 'Contact History', 0],
  ['ContentDocument', 'Content Document', 8_790],
  ['ContentDocumentLink', 'Content Document Link', 'MALFORMED_QUERY: Implementation restriction: ContentDocumentLink requires a filter by a single Id on ContentDocumentId or LinkedEntityId using the equals operator or multiple Id’s using the IN operator.'],
  ['ContentVersion', 'Content Version', 9_305],
  ['Contract', 'Contract', 1_904],
  ['CronTrigger', 'Scheduled Jobs', 12],
  ['Dashboard', 'Dashboard', 46],
  ['Document', 'Document', 214],
  ['EmailMessage', 'Email Message', 204_331],
  ['EmailTemplate', 'Email Template', 133],
  ['Event', 'Event', 96_115],
  ['Group', 'Group', 54],
  ['GroupMember', 'Group Member', 310],
  ['Idea', 'Idea', 0],
  ['Invoice__c', 'Invoice', 18_233],
  ['Invoice_Line__c', 'Invoice Line', 70_214],
  ['Integration_Settings__c', 'Integration Settings', 1],
  ['Lead', 'Lead', 35_917],
  ['LeadHistory', 'Lead History', 0],
  ['LoginHistory', 'Login History', 120_880],
  ['Note', 'Note', 2_011],
  ['Opportunity', 'Opportunity', 22_874],
  ['OpportunityContactRole', 'Opportunity Contact Role', 20_441],
  ['OpportunityHistory', 'Opportunity History', 88_123],
  ['OpportunityLineItem', 'Opportunity Product', 61_338],
  ['Order', 'Order', 9_120],
  ['OrderItem', 'Order Product', 27_783],
  ['Organization', 'Organization', 1],
  ['PermissionSet', 'Permission Set', 188],
  ['PermissionSetAssignment', 'Permission Set Assignment', 1_640],
  ['Pricebook2', 'Price Book', 4],
  ['PricebookEntry', 'Price Book Entry', 3_864],
  ['Product2', 'Product', 1_288],
  ['Profile', 'Profile', 61],
  ['Project__c', 'Project', 642],
  ['Quote', 'Quote', 3_120],
  ['QuoteLineItem', 'Quote Line Item', 9_877],
  ['RecordType', 'Record Type', 22],
  ['Report', 'Report', 812],
  ['Shipment__c', 'Shipment', 11_780],
  ['acme__Subscription__c', 'Subscription', 5_210],
  ['Task', 'Task', 412_806],
  ['User', 'User', 412],
  ['UserRecordAccess', 'User Record Access', 'MALFORMED_QUERY: Implementation restriction: UserRecordAccess requires a filter by UserId and RecordId.'],
  ['UserRole', 'Role', 38],
  ['Vote', 'Vote', 'MALFORMED_QUERY: Implementation restriction: When querying the Vote object, you must filter using the following syntax: ParentId = [single ID], Parent.Type = [single Type], Id = [single ID], or Id IN [list of ID’s].'],
  ['WorkOrder', 'Work Order', 0],
];

/** Bytes a record takes in a CSV file, roughly. */
const BYTES_PER_RECORD = 610;

/** Smaller orgs get a share of acme-prod's records. */
function scale(o: { isSandbox?: boolean; scratch?: boolean; username: string }): number {
  if (o.scratch) return 0.0004;
  if (o.isSandbox) return o.username.endsWith('.full') ? 1 : 0.04;
  return o.username === 'admin@acme.example' ? 1 : 0.01;
}

function countOf(o: Parameters<typeof scale>[0], entry: (typeof OBJECTS)[number]): number | string {
  const n = entry[2];
  if (typeof n === 'string') return n;
  if (!n) return 0;
  const k = scale(o);
  return k === 1 ? n : Math.round(n * k);
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The daily 02:00 backup `days` before the last one that has come round. */
function at2(days: number): number {
  const d = new Date();
  if (d.getHours() < 2) d.setDate(d.getDate() - 1);
  d.setDate(d.getDate() - days);
  d.setHours(2, 0, 0, 0);
  return d.getTime();
}

const pad = (n: number) => String(n).padStart(2, '0');
const folderName = (org: string, ms: number) => {
  const d = new Date(ms);
  return `${org} backup ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
};

/** A backup.json like the core writes. */
function manifest(s: BackupStatus): Record<string, unknown> {
  const bytes = s.objects.reduce((n, o) => n + o.bytes, 0) + s.files.bytes;
  return {
    createdBy: 'sfDesk 1.0.0',
    org: { username: s.username, name: s.orgName, orgId: '00D5j00000A1cmEEAR' },
    apiVersion: 'v68.0',
    started: s.started,
    finished: s.finished,
    state: s.state,
    kind: s.kind,
    trigger: s.trigger,
    problem: s.error,
    records: s.objects.reduce((n, o) => n + o.records, 0),
    bytes,
    objects: s.objects.map((o) => ({ name: o.name, state: o.state, records: o.records, bytes: o.bytes, file: o.state === 'done' ? `data/${o.name}.csv` : null, changedSince: o.since, readWithoutBulkApi: o.rest, problem: o.message })),
    notCounted: s.uncounted.map((u) => ({ name: u.name, problem: u.message })),
    metadata: s.metadataWanted ? { folder: 'metadata', state: s.metadata.state, components: s.metadata.components, problems: s.metadata.problemCount, problem: s.metadata.message } : null,
    olderBackupsDeleted: s.removed,
    files: s.filesWanted ? { list: 'files/files.csv', total: s.files.total, saved: s.files.done, failed: s.files.failed, bytes: s.files.bytes } : null,
  };
}

/** About how big a backup gets zipped: records shrink a lot, files hardly. */
const zipSize = (bytes: number, files: number) => Math.round((bytes - files) * 0.16 + files * 0.93);

/** What backup_history lists for a backup.json. */
function past(path: string, m: Record<string, unknown>) {
  const objects = (m.objects as { state: string }[]) ?? [];
  const org = m.org as { username: string; name: string };
  return {
    path,
    folderName: path.split('/').pop() ?? '',
    username: org.username,
    orgName: org.name,
    started: m.started,
    finished: m.finished,
    state: m.state,
    kind: m.kind,
    trigger: m.trigger,
    records: m.records,
    bytes: m.bytes,
    objects: objects.filter((o) => o.state === 'done').length,
    failed: objects.filter((o) => o.state === 'failed').length,
    files: m.files,
    metadata: m.metadata,
    zipBytes: path.endsWith('.zip') ? zipSize(m.bytes as number, ((m.files as { bytes?: number } | null)?.bytes ?? 0) as number) : null,
  };
}

function blankStatus(id: number, username: string, orgName: string, parent: string, started: number, plan: BackupPlan, trigger: 'manual' | 'schedule'): BackupStatus {
  const name = folderName(orgName, started);
  return {
    id,
    username,
    orgName,
    parent,
    folder: `${parent}/${name}`,
    folderName: name,
    started: iso(started),
    finished: null,
    state: 'running',
    kind: 'full',
    trigger,
    phase: 'fields',
    listed: 0,
    counted: 0,
    described: 0,
    error: null,
    signIn: false,
    filesWanted: plan.files,
    metadataWanted: plan.metadata,
    zipWanted: plan.zip,
    objects: [],
    uncounted: [],
    files: { total: 0, done: 0, failed: 0, bytes: 0, totalBytes: 0, failures: [] },
    metadata: { state: 'waiting', components: 0, parts: 0, partsDone: 0, problems: [], problemCount: 0, message: null },
    zip: { state: 'waiting', done: 0, total: 0, size: 0, message: null },
    removed: 0,
  };
}

/** The backup packed into its zip. */
function zipped(s: BackupStatus) {
  const bytes = s.objects.reduce((n, o) => n + o.bytes, 0) + s.files.bytes;
  s.zip = { state: 'done', done: bytes, total: bytes, size: zipSize(bytes, s.files.bytes), message: null };
  s.folder += '.zip';
  s.folderName += '.zip';
}

const objectStatus = (name: string, expected: number | null): ObjectStatus => ({ name, expected, state: 'waiting', records: 0, bytes: 0, message: null, rest: false, ms: 0, since: null });

/** A finished backup of acme-prod, `days` ago: a full one, or only what changed since the day before. */
function seededBackup(days: number, kind: 'full' | 'changes', trigger: 'manual' | 'schedule', opts: { failed?: string; stopped?: boolean; metadata?: boolean; zip?: boolean } = {}): BackupStatus {
  const started = trigger === 'schedule' ? at2(days) : at2(days) + 13.4 * 3_600_000;
  const plan = normalizePlan({ metadata: opts.metadata ?? true, zip: opts.zip && !opts.stopped });
  const s = blankStatus(0, 'admin@acme.example', 'acme-prod', MOCK_BACKUP_FOLDER, started, plan, trigger);
  s.kind = kind;
  // A little growth each day, so comparing two backups shows changes.
  const grow = (n: number, name: string) => Math.max(0, Math.round(n * (1 - days * 0.0021 * ((name.length % 5) + 1) / 3)));
  s.objects = OBJECTS.filter((e) => typeof e[2] === 'number' && e[2] > 0).map(([name, , n]) => {
    const total = grow(n as number, name);
    const records = kind === 'changes' ? Math.round(total * 0.004 * ((name.length % 4) + 1)) : total;
    const o = objectStatus(name, records);
    o.state = kind === 'changes' && records === 0 ? 'unchanged' : 'done';
    o.records = records;
    o.bytes = records * BYTES_PER_RECORD;
    o.ms = 1500 + records / 40;
    if (kind === 'changes') o.since = iso(at2(days + 1) - 600_000);
    return o;
  });
  s.uncounted = OBJECTS.filter((e) => typeof e[2] === 'string').map(([name, , m]) => ({ name, message: m as string }));
  if (opts.failed) {
    const o = s.objects.find((x) => x.name === opts.failed);
    if (o) {
      o.state = 'failed';
      o.records = 0;
      o.bytes = 0;
      o.message = 'The Bulk API job failed: InternalServerError. Retried 3 times.';
    }
  }
  if (opts.stopped) {
    for (const o of s.objects.slice(Math.floor(s.objects.length * 0.6))) {
      o.state = 'skipped';
      o.records = 0;
      o.bytes = 0;
    }
  }
  if (plan.metadata && !opts.stopped) s.metadata = { state: 'done', components: 8_412, parts: 2, partsDone: 2, problems: [], problemCount: 0, message: null };
  const took = kind === 'full' ? 47 * 60_000 : 6 * 60_000;
  s.finished = iso(started + (opts.stopped ? took * 0.4 : took));
  s.state = opts.stopped ? 'stopped' : 'done';
  s.phase = 'summary';
  if (s.zipWanted) zipped(s);
  return s;
}

export function mockBackupCalls(host: Host): BackupCalls {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('backup');
  const zip = params.get('zip') === '1';
  const plans = new Map<string, BackupPlan>();
  if (mode !== 'new') {
    plans.set(
      'admin@acme.example',
      normalizePlan({ folder: MOCK_BACKUP_FOLDER, leaveOut: ['LoginHistory', 'AsyncApexJob'], metadata: true, changes: true, zip, schedule: { every: 'day', at: '02:00', day: 0 }, keep: 14, name: 'acme-prod', orgId: '00D5j00000A1cmEEAR', lastAuto: iso(at2(0)) }),
    );
  }
  /** Backups on "disk", by folder path: their backup.json. */
  const disk = new Map<string, Record<string, unknown>>();
  const keep = (s: BackupStatus) => disk.set(s.folder, manifest(s));
  if (mode !== 'new') {
    keep(seededBackup(7, 'full', 'schedule', { zip }));
    keep(seededBackup(6, 'changes', 'schedule', { zip }));
    keep(seededBackup(5, 'changes', 'schedule', { zip }));
    keep(seededBackup(4, 'full', 'manual', { stopped: true, metadata: false, zip }));
    keep(seededBackup(3, 'changes', 'schedule', { failed: 'EmailMessage', zip }));
    keep(seededBackup(2, 'full', 'schedule', { zip }));
    keep(seededBackup(1, 'changes', 'schedule', { zip }));
    keep(seededBackup(0, 'changes', 'schedule', { zip }));
  }

  let current: BackupStatus | null = null;
  let started = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  /** Each object's own pace, in ticks. */
  const work = new Map<string, number>();
  /** How the backup ended, while it is being zipped. */
  let ending: BackupState = 'done';

  const end = (s: BackupStatus) => {
    s.state = ending;
    keep(s);
    if (timer) clearInterval(timer);
    timer = null;
  };

  const finish = (s: BackupStatus) => {
    s.phase = 'summary';
    for (const o of s.objects) if (o.state === 'waiting' || o.state === 'exporting') o.state = 'skipped';
    if (s.metadata.state === 'listing' || s.metadata.state === 'retrieving') {
      s.metadata.state = 'failed';
      s.metadata.message = 'The backup ended first.';
    }
    s.finished = iso(Date.now());
    ending = s.error ? 'failed' : s.state === 'stopping' ? 'stopped' : 'done';
    if (s.zipWanted && ending === 'stopped') s.zip = { ...s.zip, state: 'skipped', message: 'Not zipped, since you stopped the backup.' };
    else if (s.zipWanted) {
      s.phase = 'zip';
      s.zip = { ...s.zip, state: 'zipping', done: 0, total: s.objects.reduce((n, o) => n + o.bytes, 0) + s.files.bytes };
      return;
    }
    end(s);
  };

  /** One step of the pretend backup, every 250 ms. */
  const tick = () => {
    const s = current;
    if (!s || (s.state !== 'running' && s.state !== 'stopping')) return;
    if (s.phase === 'zip') {
      if (s.state === 'stopping') {
        s.zip = { ...s.zip, state: 'skipped', message: 'Not zipped, since you stopped it. The backup is kept as a folder.' };
        end(s);
        return;
      }
      s.zip.done = Math.min(s.zip.total, s.zip.done + Math.ceil(s.zip.total / 8));
      if (s.zip.done >= s.zip.total) {
        zipped(s);
        end(s);
      }
      return;
    }
    if (s.state === 'stopping') {
      finish(s);
      return;
    }
    if (s.phase === 'objects') {
      s.listed = OBJECTS.length;
      s.counted = Math.min(s.listed, s.counted + 25);
      if (s.counted >= s.listed) s.phase = 'fields';
      return;
    }
    if (s.phase === 'fields') {
      s.described = Math.min(s.objects.length, s.described + 10);
      if (s.described >= s.objects.length) s.phase = 'records';
      return;
    }
    if (s.phase === 'records') {
      let busy = s.objects.filter((o) => o.state === 'exporting');
      for (const o of busy) {
        const left = (work.get(o.name) ?? 0) - 1;
        work.set(o.name, left);
        const total = o.expected ?? 40;
        o.records = Math.min(total, Math.round(total * (1 - left / Math.max(1, Math.ceil(Math.log10(total + 10) * 3)))));
        o.bytes = o.records * BYTES_PER_RECORD;
        if (left <= 0) {
          o.records = total;
          o.bytes = total * BYTES_PER_RECORD;
          o.ms = Math.round(800 + total / 30);
          if (o.name === 'EmailMessage') {
            o.state = 'failed';
            o.records = 0;
            o.bytes = 0;
            o.message = 'The Bulk API job failed: InternalServerError. Retried 3 times.';
          } else o.state = total ? 'done' : 'empty';
        }
      }
      busy = s.objects.filter((o) => o.state === 'exporting');
      for (const o of s.objects) {
        if (busy.length >= 3) break;
        if (o.state !== 'waiting') continue;
        o.state = 'exporting';
        work.set(o.name, Math.ceil(Math.log10((o.expected ?? 40) + 10) * 3));
        busy.push(o);
      }
      if (!busy.length) s.phase = s.filesWanted ? 'files' : s.metadataWanted ? 'metadata' : 'summary';
      if (s.phase === 'summary') finish(s);
      return;
    }
    if (s.phase === 'files') {
      if (!s.files.total) {
        const count = (n: string) => s.objects.find((o) => o.name === n)?.records ?? 0;
        s.files.total = count('Attachment') + count('ContentVersion') + count('Document');
        s.files.totalBytes = s.files.total * 410_000;
        return;
      }
      const step = Math.max(1, Math.round(s.files.total / 40));
      s.files.done = Math.min(s.files.total - 2, s.files.done + step);
      s.files.bytes = s.files.done * 410_000;
      if (s.files.done >= s.files.total - 2) {
        s.files.failed = 2;
        s.files.failures = [
          { object: 'Attachment', id: '00P5j00000Fz3aKEAR', name: 'Signed contract (scan).pdf', message: 'Salesforce says: The requested resource does not exist' },
          { object: 'ContentVersion', id: '0685j00000Bx2YQAAZ', name: 'Q3 board deck.pptx', message: 'Got 18.2 MB of 24.0 MB: the download ended early.' },
        ];
        s.phase = s.metadataWanted ? 'metadata' : 'summary';
        if (s.phase === 'summary') finish(s);
      }
      return;
    }
    if (s.phase === 'metadata') {
      const m = s.metadata;
      if (m.state === 'waiting') m.state = 'listing';
      else if (m.state === 'listing') {
        m.state = 'retrieving';
        m.components = 8_412;
        m.parts = 2;
      } else if (m.partsDone < m.parts) m.partsDone++;
      else {
        m.state = 'done';
        finish(s);
      }
    }
  };

  const begin = (o: ReturnType<Host['signedIn']>, plan: BackupPlan, objects: BackupPick[] | null, trigger: 'manual' | 'schedule') => {
    const name = plan.name || o.alias || o.username;
    const s = blankStatus(++started, o.username, name, plan.folder ?? MOCK_BACKUP_FOLDER, Date.now(), plan, trigger);
    const picks = objects ?? OBJECTS.filter((e) => typeof countOf(o, e) === 'number' && (countOf(o, e) as number) > 0 && !plan.leaveOut.includes(e[0])).map((e) => ({ name: e[0], count: countOf(o, e) as number }));
    const list = [...picks.map((p) => objectStatus(p.name, p.count))];
    if (plan.files) for (const f of ['Attachment', 'ContentVersion', 'Document']) if (!list.some((x) => x.name === f)) list.push(objectStatus(f, null));
    list.sort((a, b) => (b.expected ?? Infinity) - (a.expected ?? Infinity));
    s.objects = list;
    s.phase = objects ? 'fields' : 'objects';
    if (plan.changes && disk.size) {
      // Copies only what changed since yesterday's backup.
      s.kind = 'changes';
      const since = iso(at2(0) - 600_000);
      for (const x of s.objects) {
        x.since = since;
        x.expected = Math.round((x.expected ?? 0) * 0.004 * ((x.name.length % 4) + 1));
        if (!x.expected) x.state = 'unchanged';
      }
    }
    current = s;
    work.clear();
    if (timer) clearInterval(timer);
    timer = setInterval(tick, 250);
    return s;
  };

  if (mode === 'running' || mode === 'done') {
    const o = { username: 'admin@acme.example', alias: 'acme-prod' };
    const plan = plans.get(o.username) ?? normalizePlan({ folder: MOCK_BACKUP_FOLDER });
    const s = begin(o, { ...plan, changes: false, files: mode === 'done' }, null, 'manual');
    s.started = iso(Date.now() - 14 * 60_000);
    // Run it on quietly to where the preview wants it.
    if (timer) clearInterval(timer);
    timer = null;
    const until = mode === 'done' ? () => s.state !== 'running' : () => s.objects.filter((x) => x.state === 'done').length >= s.objects.length * 0.55;
    for (let i = 0; i < 5000 && !until(); i++) tick();
    if (mode === 'running') timer = setInterval(tick, 900);
    else s.finished = iso(Date.now() - 2 * 60_000);
  }

  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

  return {
    ...mockRestoreCalls(host, disk),
    async backupObjects(target) {
      host.signedIn(target);
      const objects = OBJECTS.map(([name, label]) => ({ name, label, custom: name.endsWith('__c') }));
      return host.ran(`sf api request rest ${API}/sobjects --method GET --target-org ${target} --json`, 900, { objects });
    },
    async backupCount(target, names) {
      const o = host.signedIn(target);
      const counts = names.map((name) => {
        const e = OBJECTS.find((x) => x[0] === name);
        const n = e ? countOf(o, e) : 0;
        return typeof n === 'string' ? { name, count: null, problem: n } : { name, count: n, problem: null };
      });
      return host.ran(`sf api request rest ${API}/composite/batch --method POST --body @counts.json --target-org ${target} --json`, 500 + Math.random() * 500, { counts });
    },
    async backupStart(target, plan, objects) {
      const o = host.signedIn(target);
      if (!plan.folder) host.fail('Choose a folder for the backups first.');
      if (current && (current.state === 'running' || current.state === 'stopping')) host.fail('A backup is already running. Wait for it, or stop it.');
      const s = begin(o, plan, objects, 'manual');
      return host.ran(`sf data export bulk --query-file Account.soql --output-file data/Account.csv --result-format csv --wait 720 --target-org ${target} --json`, 400, copy(s));
    },
    async backupStatus() {
      return current ? copy(current) : null;
    },
    async backupStop() {
      if (current?.state === 'running') current.state = 'stopping';
    },
    async backupPlanGet(target) {
      const o = host.signedIn(target);
      return copy(plans.get(o.username) ?? normalizePlan({}));
    },
    async backupPlanSet(target, plan) {
      const o = host.signedIn(target);
      const old = plans.get(o.username);
      const next = normalizePlan(plan);
      const same = old && JSON.stringify(old.schedule) === JSON.stringify(next.schedule);
      next.lastAuto = same ? old.lastAuto : next.schedule.every !== 'off' ? iso(Date.now()) : null;
      plans.set(o.username, next);
      return copy(next);
    },
    async backupHistory(folder) {
      await new Promise((r) => setTimeout(r, 300));
      const list = [...disk.entries()].filter(([path]) => path.startsWith(`${folder}/`)).map(([path, m]) => past(path, m));
      if (current && (current.state === 'running' || current.state === 'stopping') && current.parent === folder) list.push(past(current.folder, manifest(current)));
      return list.sort((a, b) => String(b.started).localeCompare(String(a.started)));
    },
    async backupManifest(path) {
      await new Promise((r) => setTimeout(r, 200));
      const m = disk.get(path) ?? (current?.folder === path ? manifest(current) : null);
      return m ? copy(m) : host.fail('That backup isn’t there any more.');
    },
    async backupReveal() {
      await new Promise((r) => setTimeout(r, 100));
    },
    async backupDelete(path) {
      await new Promise((r) => setTimeout(r, 400));
      if (current?.folder === path && (current.state === 'running' || current.state === 'stopping')) host.fail('That backup is still running. Stop it first.');
      if (!disk.delete(path)) host.fail('That backup isn’t there any more.');
    },
  };
}
