// The Deploy & Retrieve page's logic: the picked components and their
// package.xml, the comparison with the org, a deploy's progress and results,
// and the org's recent deployments for the Deployment status tab.

import type { ToneKey } from './orgs';

/** One metadata type and the members picked of it, as a package.xml lists them. */
export interface Item {
  type: string;
  members: string[];
}

/** What's picked: members by type. `*` stands for every member of a type. */
export type Picked = Readonly<Record<string, readonly string[]>>;

export interface MetaType {
  name: string;
  /** The folder the type lives in, like "classes". */
  folder: string | null;
  /** Reports, dashboards, documents and email templates live in folders and need names. */
  inFolder: boolean;
  /** The type it belongs to, like CustomObject for CustomField. */
  parent: string | null;
}

export interface Member {
  name: string;
  modified: string | null;
  modifiedBy: string | null;
  namespace: string | null;
  /** "unmanaged", "installed" and so on; installed ones can't be deployed over. */
  managed: string | null;
}

const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
};
const objs = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

// ---------------------------------------------------------------------------
// What's picked
// ---------------------------------------------------------------------------

/** Plain code-point order, which is how the core sorts too. */
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Members as sf writes them: `*` first, then by name, once each. */
export const sortMembers = (m: Iterable<string>) => [...new Set(m)].sort((a, b) => Number(a !== '*') - Number(b !== '*') || byCode(a, b));

/** The picked members as package.xml items, types in order. */
export function pickedItems(p: Picked): Item[] {
  return Object.keys(p)
    .filter((t) => p[t].length)
    .sort(byCode)
    .map((type) => ({ type, members: sortMembers(p[type]) }));
}

export const pickedCount = (p: Picked) => Object.values(p).reduce((n, m) => n + new Set(m).size, 0);

export function fromItems(items: Item[]): Picked {
  const out: Record<string, string[]> = {};
  for (const it of items) {
    if (!it.type || !it.members.length) continue;
    out[it.type] = sortMembers([...(out[it.type] ?? []), ...it.members]);
  }
  return out;
}

export const isPicked = (p: Picked, type: string, name: string) => {
  const m = p[type];
  return !!m && (m.includes(name) || m.includes('*'));
};

export function withoutType(p: Picked, type: string): Picked {
  if (!(type in p)) return p;
  const next = { ...p };
  delete next[type];
  return next;
}

/**
 * Picks or unpicks `names` of a type. `known` is every member the page knows of,
 * so unpicking one member of a `*` keeps the others.
 */
export function setPicked(p: Picked, type: string, names: readonly string[], on: boolean, known: readonly string[] = []): Picked {
  const now = p[type] ?? [];
  let next: string[];
  if (on) next = now.includes('*') ? [...now] : [...now, ...names];
  else {
    const base = now.includes('*') && !names.includes('*') ? known.filter((k) => k !== '*') : now;
    const drop = new Set(names);
    next = base.filter((m) => !drop.has(m));
  }
  return next.length ? { ...p, [type]: sortMembers(next) } : withoutType(p, type);
}

/** Whether all, some or none of a type's known members are picked. */
export function typeState(p: Picked, type: string, known: readonly string[]): 'all' | 'some' | 'none' {
  const m = p[type];
  if (!m?.length) return 'none';
  if (m.includes('*')) return 'all';
  return known.length > 0 && known.every((k) => m.includes(k)) ? 'all' : 'some';
}

// ---------------------------------------------------------------------------
// package.xml
// ---------------------------------------------------------------------------

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c] as string);

/** A package.xml for these items, written the way sf writes them (and the core does). */
export function manifestXml(items: Item[], version: string | null): string {
  let s = '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n';
  for (const it of items) {
    s += '    <types>\n';
    for (const m of it.members) s += `        <members>${escapeXml(m)}</members>\n`;
    s += `        <name>${escapeXml(it.type)}</name>\n    </types>\n`;
  }
  if (version) s += `    <version>${escapeXml(version)}</version>\n`;
  return s + '</Package>\n';
}

/** "62.0", which a package.xml takes; anything else is left out. */
export const apiVersion = (v: string | null | undefined) => (v && /^\d{1,3}\.0$/.test(v.trim()) ? v.trim() : null);

export function normalizeManifest(result: unknown): { items: Item[]; version: string | null } {
  const r = (result ?? {}) as { items?: unknown; version?: unknown };
  return { items: normalizeItems(r.items), version: strOrNull(r.version) };
}

export const normalizeItems = (v: unknown): Item[] => objs(v).map((x) => ({ type: str(x.type), members: strs(x.members) })).filter((x) => x.type && x.members.length);

export function normalizeInventory(result: unknown): { items: Item[]; packageDirs: string[] } {
  const r = (result ?? {}) as { items?: unknown; packageDirs?: unknown };
  return { items: normalizeItems(r.items), packageDirs: strs(r.packageDirs) };
}

export function normalizeTypes(result: unknown): { types: MetaType[]; namespace: string | null } {
  const r = (result ?? {}) as { types?: unknown; namespace?: unknown };
  const types = objs(r.types)
    .map((x) => ({ name: str(x.name), folder: strOrNull(x.folder), inFolder: x.inFolder === true, parent: strOrNull(x.parent) }))
    .filter((x) => x.name)
    .sort((a, b) => byCode(a.name, b.name));
  return { types, namespace: strOrNull(r.namespace) };
}

export const normalizeMembers = (result: unknown): Member[] =>
  objs(result)
    .map((x) => ({ name: str(x.name), modified: strOrNull(x.modified), modifiedBy: strOrNull(x.modifiedBy), namespace: strOrNull(x.namespace), managed: strOrNull(x.managed) }))
    .filter((x) => x.name);

/** Types people deploy most, shown first in the org's list. */
export const COMMON_TYPES = ['ApexClass', 'ApexTrigger', 'LightningComponentBundle', 'AuraDefinitionBundle', 'ApexPage', 'Flow', 'CustomObject', 'CustomField', 'Layout', 'FlexiPage', 'PermissionSet', 'CustomLabels', 'StaticResource', 'CustomMetadata', 'ValidationRule', 'Profile'];

/** A type's name in words: "Apex classes" for ApexClass. */
const LABELS: Record<string, string> = {
  ApexClass: 'Apex classes',
  ApexTrigger: 'Apex triggers',
  ApexPage: 'Visualforce pages',
  ApexComponent: 'Visualforce components',
  AuraDefinitionBundle: 'Aura components',
  LightningComponentBundle: 'Lightning web components',
  CustomObject: 'Objects',
  CustomField: 'Fields',
  CustomLabels: 'Custom labels',
  CustomLabel: 'Custom labels (each)',
  CustomMetadata: 'Custom metadata records',
  CustomTab: 'Tabs',
  FlexiPage: 'Lightning pages',
  Flow: 'Flows',
  Layout: 'Page layouts',
  ListView: 'List views',
  PermissionSet: 'Permission sets',
  PermissionSetGroup: 'Permission set groups',
  Profile: 'Profiles',
  StaticResource: 'Static resources',
  ValidationRule: 'Validation rules',
  RecordType: 'Record types',
  WebLink: 'Buttons and links',
  QuickAction: 'Quick actions',
  Report: 'Reports',
  Dashboard: 'Dashboards',
  Document: 'Documents',
  EmailTemplate: 'Email templates',
  CustomApplication: 'Apps',
  NamedCredential: 'Named credentials',
  RemoteSiteSetting: 'Remote site settings',
  Workflow: 'Workflow rules',
  GlobalValueSet: 'Global value sets',
};

export const typeLabel = (t: string) => LABELS[t] ?? t.replace(/([a-z])([A-Z])/g, '$1 $2');

/** The note Profile retrieves need: they hold only the parts for the other items picked. */
export const PROFILE_NOTE = 'A profile retrieved this way holds only its access to the other items you pick, not the whole profile.';

// ---------------------------------------------------------------------------
// Comparing with the org
// ---------------------------------------------------------------------------

export type FileState = 'changed' | 'same' | 'projectOnly' | 'orgOnly';
export type Direction = 'deploy' | 'retrieve';

export interface CompareFile {
  path: string;
  state: FileState;
  type: string | null;
  name: string | null;
  binary: boolean;
}

export interface Comparison {
  id: number;
  files: CompareFile[];
  /** Picked items the org doesn't have. */
  missing: { type: string; name: string }[];
  /** Files changed both here and in the org since the last sync (orgs with source tracking). */
  conflicts: { type: string; name: string; path: string | null }[];
  notes: string[];
}

const STATES: FileState[] = ['changed', 'same', 'projectOnly', 'orgOnly'];

export function normalizeComparison(result: unknown): Comparison {
  const r = (result ?? {}) as Record<string, unknown>;
  return {
    id: num(r.id),
    files: objs(r.files).map((f) => ({
      path: str(f.path),
      state: STATES.includes(f.state as FileState) ? (f.state as FileState) : 'same',
      type: strOrNull(f.type),
      name: strOrNull(f.name),
      binary: f.binary === true,
    })),
    missing: objs(r.missing).map((m) => ({ type: str(m.type), name: str(m.name) })),
    conflicts: objs(r.conflicts).map((c) => ({ type: str(c.type), name: str(c.name), path: strOrNull(c.path) })),
    notes: strs(r.notes),
  };
}

/** What each state means for the direction the files go. */
export function stateLabel(s: FileState, dir: Direction): string {
  if (s === 'changed') return 'Changed';
  if (s === 'same') return 'Same';
  if (s === 'projectOnly') return dir === 'deploy' ? 'New to the org' : 'Only in the project';
  return dir === 'deploy' ? 'Only in the org' : 'New to the project';
}

/** What happens to the file: deploys never delete, retrieves never delete either. */
export function stateHint(s: FileState, dir: Direction): string {
  if (s === 'changed') return dir === 'deploy' ? 'The deploy replaces the org’s version with the project’s.' : 'The retrieve replaces the project’s file with the org’s.';
  if (s === 'same') return 'Nothing changes.';
  if (s === 'projectOnly') return dir === 'deploy' ? 'The deploy adds it to the org.' : 'The retrieve leaves it as it is.';
  return dir === 'deploy' ? 'The deploy leaves it in the org. Deploys don’t delete.' : 'The retrieve adds it to the project.';
}

export const stateTone = (s: FileState, dir: Direction): ToneKey | null => (s === 'changed' ? 'amber' : s === 'same' ? null : (s === 'projectOnly') === (dir === 'deploy') ? 'green' : 'gray');

export function compareCounts(files: CompareFile[]): Record<FileState, number> {
  const c: Record<FileState, number> = { changed: 0, same: 0, projectOnly: 0, orgOnly: 0 };
  for (const f of files) c[f.state]++;
  return c;
}

export interface FileSides {
  binary: boolean;
  tooLarge: boolean;
  project: string | null;
  org: string | null;
}

export function normalizeSides(result: unknown): FileSides {
  const r = (result ?? {}) as Record<string, unknown>;
  return { binary: r.binary === true, tooLarge: r.tooLarge === true, project: typeof r.project === 'string' ? r.project : null, org: typeof r.org === 'string' ? r.org : null };
}

// ---------------------------------------------------------------------------
// Deploying
// ---------------------------------------------------------------------------

/** `default` leaves it to Salesforce: no tests in a sandbox, local tests in production. */
export type TestLevel = 'default' | 'NoTestRun' | 'RunSpecifiedTests' | 'RunRelevantTests' | 'RunLocalTests' | 'RunAllTestsInOrg';

export const TEST_LEVELS: { value: TestLevel; label: string; hint: string }[] = [
  { value: 'default', label: 'Salesforce’s default', hint: 'No tests in a sandbox. In production, the org’s local tests when the deploy has Apex.' },
  { value: 'NoTestRun', label: 'No tests', hint: 'Not allowed in production when the deploy has Apex.' },
  { value: 'RunSpecifiedTests', label: 'Tests I name', hint: 'Each class and trigger in the deploy needs 75% coverage from these tests.' },
  {
    value: 'RunRelevantTests',
    label: 'Relevant tests (beta)',
    hint: 'Salesforce picks the tests that cover what the deploy changes. Each class and trigger in the deploy needs 75% coverage from them. Needs Salesforce CLI 2.114 or later.',
  },
  { value: 'RunLocalTests', label: 'Local tests', hint: 'Every test except those from installed packages.' },
  { value: 'RunAllTestsInOrg', label: 'All tests', hint: 'Every test, installed packages’ too. Slow in big orgs.' },
];

const TEST_PART = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** A test class, `ns.Class`, or `Class.method`, as the core checks it. */
export const validTestName = (n: string) => {
  const parts = n.split('.');
  return parts.length >= 1 && parts.length <= 3 && parts.every((p) => TEST_PART.test(p));
};

/** Test names typed with commas, spaces or line breaks between them. */
export const parseTests = (text: string) => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];

export interface DeployCounts {
  total: number;
  deployed: number;
  errors: number;
}

export interface ComponentFailure {
  type: string;
  name: string;
  file: string;
  problem: string;
  problemType: string;
  line: number | null;
  column: number | null;
}

export interface ComponentSuccess {
  type: string;
  name: string;
  file: string;
  created: boolean;
  changed: boolean;
  deleted: boolean;
}

export interface TestFailure {
  name: string;
  method: string;
  message: string;
  stack: string;
  ms: number | null;
}

export interface DeployInfo {
  id: string;
  status: string;
  done: boolean;
  success: boolean;
  checkOnly: boolean;
  stateDetail: string | null;
  errorMessage: string | null;
  created: string | null;
  started: string | null;
  completed: string | null;
  createdBy: string | null;
  runTests: boolean;
  components: DeployCounts;
  tests: { total: number; completed: number; errors: number };
  failures: ComponentFailure[];
  successes: ComponentSuccess[];
  testFailures: TestFailure[];
  coverageWarnings: { name: string; message: string }[];
  validatedId: string | null;
}

const counts = (v: unknown) => {
  const r = (v ?? {}) as Record<string, unknown>;
  return { total: num(r.total), deployed: num(r.deployed), errors: num(r.errors) };
};
const testCounts = (v: unknown) => {
  const r = (v ?? {}) as Record<string, unknown>;
  return { total: num(r.total), completed: num(r.completed), errors: num(r.errors) };
};
const intOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Failed tests, from a deploy's result or from the core's deployTestFailures. */
export const normalizeTestFailures = (v: unknown): TestFailure[] => objs(v).map((f) => ({ name: str(f.name), method: str(f.method), message: str(f.message), stack: str(f.stack), ms: intOrNull(f.ms) }));

export function normalizeDeploy(result: unknown): DeployInfo {
  const r = (result ?? {}) as Record<string, unknown>;
  return {
    id: str(r.id),
    status: str(r.status),
    done: r.done === true,
    success: r.success === true,
    checkOnly: r.checkOnly === true,
    stateDetail: strOrNull(r.stateDetail),
    errorMessage: strOrNull(r.errorMessage),
    created: strOrNull(r.created),
    started: strOrNull(r.started),
    completed: strOrNull(r.completed),
    createdBy: strOrNull(r.createdBy),
    runTests: r.runTests === true,
    components: counts(r.components),
    tests: testCounts(r.tests),
    failures: objs(r.failures).map((f) => ({ type: str(f.type), name: str(f.name), file: str(f.file), problem: str(f.problem), problemType: str(f.problemType), line: intOrNull(f.line), column: intOrNull(f.column) })),
    successes: objs(r.successes).map((f) => ({ type: str(f.type), name: str(f.name), file: str(f.file), created: f.created === true, changed: f.changed === true, deleted: f.deleted === true })),
    testFailures: normalizeTestFailures(r.testFailures),
    coverageWarnings: objs(r.coverageWarnings).map((w) => ({ name: str(w.name), message: str(w.message) })),
    validatedId: strOrNull(r.validatedId),
  };
}

/** Salesforce's deploy statuses that mean it's over. */
const FINISHED = new Set(['Succeeded', 'SucceededPartial', 'Failed', 'Canceled', 'FinalizingFailed']);
export const deployFinished = (status: string) => FINISHED.has(status);
export const deployRunning = (status: string) => !deployFinished(status);
/** Waiting in the org's queue: Salesforce runs one deployment at a time in an org. */
export const deployWaiting = (status: string) => status === 'Pending' || status === 'Queued';

export function deployStatusText(status: string, checkOnly: boolean): string {
  switch (status) {
    case 'Pending':
    case 'Queued':
      return 'Waiting to start';
    case 'InProgress':
      return checkOnly ? 'Validating' : 'Deploying';
    case 'Finalizing':
      return 'Finishing';
    case 'Canceling':
      return 'Cancelling';
    case 'Canceled':
      return 'Cancelled';
    case 'Succeeded':
      return checkOnly ? 'Validated' : 'Succeeded';
    case 'SucceededPartial':
      return 'Partly succeeded';
    case 'Failed':
    case 'FinalizingFailed':
      return checkOnly ? 'Validation failed' : 'Failed';
    default:
      return status || 'Unknown';
  }
}

export function deployTone(status: string): ToneKey {
  if (status === 'Succeeded') return 'green';
  if (status === 'Failed' || status === 'FinalizingFailed') return 'red';
  if (status === 'SucceededPartial') return 'amber';
  if (status === 'Canceled' || status === 'Canceling') return 'gray';
  return 'slate';
}

/**
 * The tests a deploy has run so far. Salesforce counts the ones that passed
 * (NumberTestsCompleted) apart from the ones that failed (NumberTestErrors),
 * as it does for components, and sf shows them the same way.
 */
export const testsRun = (t: { completed: number; errors: number }) => t.completed + t.errors;

/** "12 of 40 components · 3 of 120 tests". */
export function progressText(c: DeployCounts, t: { total: number; completed: number; errors: number }): string {
  const bits: string[] = [];
  if (c.total) bits.push(`${(c.deployed + c.errors).toLocaleString()} of ${c.total.toLocaleString()} components${c.errors ? `, ${c.errors.toLocaleString()} with errors` : ''}`);
  if (t.total) bits.push(`${testsRun(t).toLocaleString()} of ${t.total.toLocaleString()} tests${t.errors ? `, ${t.errors.toLocaleString()} failed` : ''}`);
  return bits.join(' · ');
}

/**
 * While a deploy runs, its status counts the tests that failed but lists
 * none of them, even with details, until it ends. Their class, method and
 * message come from ApexTestResult instead (the core's deployTestFailures),
 * read when the count goes past what the last look found, and again every
 * 15 seconds while that look listed fewer than Salesforce counted.
 */
export const FAILURES_RECHECK_MS = 15_000;
export interface FailureLook {
  /** Failed tests Salesforce counted at the last look. */
  counted: number;
  /** How many that look listed. */
  listed: number;
  at: number;
}
export const NOT_LOOKED: FailureLook = { counted: 0, listed: 0, at: 0 };
export function lookForFailures(d: DeployInfo, last: FailureLook, now = Date.now()): boolean {
  const n = d.tests.errors;
  if (!n || !d.started || deployFinished(d.status)) return false;
  if (n > last.counted) return true;
  return last.listed < n && now - last.at >= FAILURES_RECHECK_MS;
}
export const lookedForFailures = (d: DeployInfo, found: TestFailure[] | null, last: FailureLook, now = Date.now()): FailureLook => ({
  counted: d.tests.errors,
  listed: found ? found.length : last.listed,
  at: now,
});

/** A status check lists no failed tests while a deploy runs: the ones found earlier stay. */
export function keepFailures(d: DeployInfo, earlier: DeployInfo | null | undefined): DeployInfo {
  if (!earlier || earlier.id !== d.id || d.testFailures.length) return d;
  return { ...d, testFailures: earlier.testFailures };
}

/** Salesforce keeps a passed validation ready for a quick deploy for 10 days. */
export const QUICK_DAYS = 10;

/**
 * Whether a validation can be deployed without running its tests again: it
 * passed, it ran tests, and it's at most 10 days old. Salesforce still refuses
 * when another deploy changed the org since.
 */
export function quickDeployable(d: { checkOnly: boolean; status: string; runTests: boolean; completed: string | null }, now = Date.now()): boolean {
  if (!d.checkOnly || d.status !== 'Succeeded' || !d.runTests) return false;
  const at = d.completed ? Date.parse(d.completed) : NaN;
  return Number.isFinite(at) && now - at < QUICK_DAYS * 86_400_000;
}

// ---------------------------------------------------------------------------
// Deployment status
// ---------------------------------------------------------------------------

export interface DeployRow {
  id: string;
  status: string;
  /** Api, Changeset or ApexApi. */
  kind: string | null;
  changeSet: string | null;
  checkOnly: boolean;
  testLevel: string | null;
  runTests: boolean;
  created: string | null;
  started: string | null;
  completed: string | null;
  createdBy: string | null;
  canceledBy: string | null;
  components: DeployCounts;
  tests: { total: number; completed: number; errors: number };
  errorMessage: string | null;
  stateDetail: string | null;
}

export function normalizeHistory(result: unknown): DeployRow[] {
  return objs(result)
    .map((r) => ({
      id: str(r.id),
      status: str(r.status),
      kind: strOrNull(r.kind),
      changeSet: strOrNull(r.changeSet),
      checkOnly: r.checkOnly === true,
      testLevel: strOrNull(r.testLevel),
      runTests: r.runTests === true,
      created: strOrNull(r.created),
      started: strOrNull(r.started),
      completed: strOrNull(r.completed),
      createdBy: strOrNull(r.createdBy),
      canceledBy: strOrNull(r.canceledBy),
      components: counts(r.components),
      tests: testCounts(r.tests),
      errorMessage: strOrNull(r.errorMessage),
      stateDetail: strOrNull(r.stateDetail),
    }))
    .filter((r) => r.id);
}

/** What a deployment was: a validation, a change set, or a deploy. */
export function deployKind(r: Pick<DeployRow, 'checkOnly' | 'kind' | 'changeSet'>): string {
  const what = r.checkOnly ? 'Validation' : 'Deploy';
  if (r.kind === 'Changeset' || r.changeSet) return r.changeSet ? `${what} of change set ${r.changeSet}` : `Change set ${what.toLowerCase()}`;
  return what;
}

/** The time a deployment took, or has taken so far. */
export function deployDuration(r: Pick<DeployRow, 'started' | 'created' | 'completed'>, now = Date.now()): number | null {
  const from = Date.parse(r.started ?? r.created ?? '');
  if (!Number.isFinite(from)) return null;
  const to = r.completed ? Date.parse(r.completed) : now;
  return Number.isFinite(to) ? Math.max(0, to - from) : null;
}

/** "45 s", "3 min 05 s", "1 h 12 min". */
export function durationText(ms: number | null): string {
  if (ms === null) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

/** Where a deployment is in the org's queue. */
export type DeployStage = 'running' | 'waiting' | 'finished';

export const deployStage = (status: string): DeployStage => (deployFinished(status) ? 'finished' : deployWaiting(status) ? 'waiting' : 'running');

const STAGE_ORDER: Record<DeployStage, number> = { running: 0, waiting: 1, finished: 2 };

/**
 * The list with the one running now first, then the ones waiting in the queue,
 * oldest first, then the finished ones, newest first. The query reads them
 * newest first, so the waiting ones would otherwise sit above the one they wait
 * for.
 */
export function orderHistory(rows: DeployRow[]): DeployRow[] {
  const at = (r: DeployRow) => {
    const ms = Date.parse(r.created ?? r.started ?? '');
    return Number.isFinite(ms) ? ms : null;
  };
  return rows
    .map((r, i) => ({ r, i, stage: deployStage(r.status), at: at(r) }))
    .sort((a, b) => {
      if (a.stage !== b.stage) return STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage];
      if (a.at !== null && b.at !== null && a.at !== b.at) return a.stage === 'waiting' ? a.at - b.at : b.at - a.at;
      // Same time, or no time: keep the query's order (reversed for the queue).
      return a.stage === 'waiting' ? b.i - a.i : a.i - b.i;
    })
    .map((x) => x.r);
}

/**
 * How many deployments sent to the org before this one are still running or
 * waiting. Salesforce runs one at a time, so these come first.
 */
export function deploysAhead(rows: DeployRow[], id: string): number {
  const me = rows.find((r) => r.id === id);
  const mine = Date.parse(me?.created ?? '');
  if (!me || !Number.isFinite(mine)) return 0;
  return rows.filter((r) => r.id !== id && deployRunning(r.status) && Date.parse(r.created ?? '') < mine).length;
}

export type HistoryFilter = 'all' | 'running' | 'failed' | 'succeeded' | 'validations';

export function filterHistory(rows: DeployRow[], f: HistoryFilter): DeployRow[] {
  switch (f) {
    case 'running':
      return rows.filter((r) => deployRunning(r.status));
    case 'failed':
      return rows.filter((r) => r.status === 'Failed' || r.status === 'FinalizingFailed' || r.status === 'SucceededPartial');
    case 'succeeded':
      return rows.filter((r) => r.status === 'Succeeded');
    case 'validations':
      return rows.filter((r) => r.checkOnly);
    default:
      return rows;
  }
}

// ---------------------------------------------------------------------------
// Retrieving
// ---------------------------------------------------------------------------

export interface RetrievedFile {
  type: string;
  name: string;
  /** Created, Changed, Unchanged, Deleted or Failed. */
  state: string;
  path: string;
  problem: string | null;
}

export interface RetrieveResult {
  status: string;
  success: boolean;
  files: RetrievedFile[];
  missing: { type: string; name: string }[];
  notes: string[];
}

export function normalizeRetrieve(result: unknown): RetrieveResult {
  const r = (result ?? {}) as Record<string, unknown>;
  return {
    status: str(r.status),
    success: r.success === true,
    files: objs(r.files).map((f) => ({ type: str(f.type), name: str(f.name), state: str(f.state), path: str(f.path), problem: strOrNull(f.problem) })),
    missing: objs(r.missing).map((m) => ({ type: str(m.type), name: str(m.name) })),
    notes: strs(r.notes),
  };
}

/** Retrieved files by what happened to them: changed and new first. */
export function retrieveCounts(files: RetrievedFile[]): { created: number; changed: number; unchanged: number; failed: number } {
  const c = { created: 0, changed: 0, unchanged: 0, failed: 0 };
  for (const f of files) {
    if (f.problem || f.state === 'Failed') c.failed++;
    else if (f.state === 'Created') c.created++;
    else if (f.state === 'Changed') c.changed++;
    else c.unchanged++;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Project files sf can't read
// ---------------------------------------------------------------------------

/** A project file sf stopped at, and why, read from sf's error. */
export interface FileProblem {
  /** As sf names it: usually the full path. */
  file: string;
  /** child: part of a component but outside its folder; type: not metadata sf knows; source: a -meta.xml without its files. */
  kind: 'child' | 'type' | 'source';
  /** The metadata type sf expected, when it says. */
  type: string | null;
}

/**
 * The file in a project that stops sf, from its error. sf reads every file in
 * the package folders for any deploy, retrieve or listing, so one such file
 * stops them all, not only the ones that include it.
 */
export function fileProblem(message: string): FileProblem | null {
  const child = /Unexpected child metadata \[(.+?)\] found for parent type \[(\w+)\]/.exec(message);
  if (child) return { file: child[1], kind: 'child', type: child[2] };
  // A full path: /… on macOS, C:\… on Windows. It can hold spaces.
  const path = String.raw`((?:[A-Za-z]:[\\/]|/)[^\n]*?)`;
  const type = new RegExp(`${path}: Could not infer a metadata type`).exec(message);
  if (type) return { file: type[1], kind: 'type', type: null };
  const source = new RegExp(`${path}: Expected source files for type '(\\w+)'`).exec(message);
  if (source) return { file: source[1], kind: 'source', type: source[2] };
  return null;
}

/** A path inside the project as people see it there: force-app/main/…; others unchanged. */
export function inProject(file: string, project: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const f = norm(file);
  const root = norm(project);
  const caseless = /^[A-Za-z]:\//.test(root);
  const starts = caseless ? f.toLowerCase().startsWith(`${root.toLowerCase()}/`) : f.startsWith(`${root}/`);
  return starts ? f.slice(root.length + 1) : f;
}

/** "CustomObjectTranslation" as people say it: "custom object translation". */
export const typeWords = (type: string) =>
  type
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase();
