// All app state and actions in one place, ported from the approved mockup's logic.
// Components read `s` and call `act.*`; only this file talks to the backend.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getBackend, type Backend, type SaveKind } from '../lib/backend';
import { linkOf, parseSandboxes, type SandboxLinks } from '../lib/families';
import { linkCommand, mergeKnownStatus, nameList, normalizeOrgs, openCommand, plural, recentAfterSwitch, recentAfterUse, removableAlias, slug, startPage, STATUS, statusFromDisplay, type FilterKey, type OpenPage } from '../lib/orgs';
import { shellArg } from '../lib/shell';
import { oneLine, type Cell, type ObjectInfo } from '../lib/soql';
import { exportable, importRows, MAX_FILE, passwordProblem, toTransfer, transferName, type Exported, type ImportRow } from '../lib/transfer';
import { buildDefinition, canonicalFeature, chosen, featureProblem, findFeature, parseScratchDef, withFeature, withoutFeature, type EditionKey, type ScratchFile } from '../lib/scratch';
import { canStopSignIn, DEFAULT_BUTTONS, DEFAULT_SETTINGS, errorDetail, errorText, isSfError, type AppUpdate, type CliInfo, type Org, type Ran, type Settings, type WindowButtons } from '../lib/types';
import { SNIPPET_KINDS, withSnippet, type Snippet, type SnippetDraft } from '../lib/snippets';

/** Where Salesforce publishes the CLI installers (sf-x64.exe, sf-arm64.pkg and so on). */
export const INSTALLER_BASE = 'https://developer.salesforce.com/media/salesforce-cli/sf/channels/stable/';
/** 'browser': sfDesk couldn't download the installer itself, so the browser does, and sfDesk waits for sf to appear. */
export type FirstRun = 'checking' | 'missing' | 'locate' | 'installing' | 'browser' | 'done' | 'found';
export type AddEnv = 'prod' | 'sandbox' | 'custom';
export type Pop = 'picker' | 'upd' | 'settings' | 'recent' | 'saved' | null;
export type SettingsTab = 'general' | 'appearance' | 'terminal' | 'shortcuts' | 'advanced';
export type View = 'connections' | 'schema' | 'query' | 'graphql' | 'data' | 'apex' | 'logs' | 'tests' | 'jobs' | 'deploy' | 'analyzer' | 'packages' | 'sandboxes' | 'users' | 'backup' | 'terminal' | 'org';
const VIEWS: readonly View[] = ['connections', 'schema', 'query', 'graphql', 'data', 'apex', 'logs', 'tests', 'jobs', 'deploy', 'analyzer', 'packages', 'sandboxes', 'users', 'backup', 'terminal', 'org'];

export interface AppUpdState {
  /** store: installed from the Microsoft Store, which updates it. */
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'restarting' | 'current' | 'store' | 'error';
  version?: string;
  pct?: number | null;
  error?: string;
}

export interface CliUpdState {
  state: 'idle' | 'checking' | 'available' | 'updating' | 'current' | 'error';
  latest?: string;
  error?: string;
  /** The technical text behind the error, shown when asked for. */
  detail?: string;
  /** Whether the error came from checking for a version or from updating. */
  failed?: 'check' | 'update';
}

export interface ScratchForm {
  /** Username of the Dev Hub to create from. */
  hub: string;
  alias: string;
  edition: EditionKey;
  days: number;
  features: string[];
  file: ScratchFile | null;
  setDefault: boolean;
  phase: 'form' | 'creating';
  error: string | null;
  query: string;
  custom: string;
}

/** The Export dialog. `usernames` empty means every connection. */
export interface ExportForm {
  usernames: string[];
  withSignIns: boolean;
  password: string;
  confirm: string;
  phase: 'form' | 'saving' | 'done';
  error: string | null;
  result: Exported | null;
}

const NEW_EXPORT: ExportForm = { usernames: [], withSignIns: false, password: '', confirm: '', phase: 'form', error: null, result: null };

/** The Import dialog. `content` is the file as read; a locked one holds nothing readable. */
export interface ImportForm {
  fileName: string;
  content: string;
  password: string;
  phase: 'opening' | 'unlock' | 'unlocking' | 'choose' | 'importing';
  error: string | null;
  rows: ImportRow[];
  /** The file had sign-ins (it was locked). */
  locked: boolean;
}

const NEW_IMPORT: ImportForm = { fileName: '', content: '', password: '', phase: 'opening', error: null, rows: [], locked: false };

const NEW_SCRATCH: ScratchForm = { hub: '', alias: '', edition: 'developer', days: 7, features: [], file: null, setDefault: false, phase: 'form', error: null, query: '', custom: '' };

/** Orgs that can create scratch orgs. */
export function devHubs(orgs: Org[]): Org[] {
  return orgs.filter((o) => o.isDevHub && o.kind !== 'scratch');
}

export interface LastCommand {
  command: string;
  ms: number;
  ok: boolean;
  at: number;
  running?: boolean;
  cancelled?: boolean;
}

/** Something the command palette asks a page to do once it shows: load a saved item, run all tests, turn on logging. */
export type PageAsk =
  | { what: 'snippet'; view: 'query' | 'graphql' | 'apex'; snippet: Snippet }
  | { what: 'runAllTests'; view: 'tests' }
  | { what: 'turnOnLogs'; view: 'logs' }
  | { what: 'deployStatus'; view: 'deploy' }
  | { what: 'compareOrgs'; view: 'org' }
  | { what: 'newSandbox'; view: 'sandboxes' };
export type PageRequest = PageAsk & { n: number };

export interface State {
  booted: boolean;
  firstRun: FirstRun | null;
  installStep: number;
  installError: string | null;
  /** The technical text behind installError, shown when asked for. */
  installDetail?: string;
  locatePath: string;
  locateError: string | null;
  cli: CliInfo | null;
  settings: Settings;
  appVersion: string;
  /** The Microsoft Store copy. Its writes to AppData stay inside the package, so it leaves
   *  CLI updates and plugin installs to the terminal (see scripts/msix-package.mjs). */
  fromStore: boolean;
  orgs: Org[];
  loaded: boolean;
  listError: string | null;
  refreshing: boolean;
  checking: string[];
  signing: string[];
  selected: Record<string, boolean>;
  inspect: string | null;
  aliasDraft: string | null;
  filter: FilterKey;
  query: string;
  dialog: 'add' | 'remove' | 'deleteScratch' | 'scratch' | 'about' | 'export' | 'import' | null;
  sc: ScratchForm;
  xp: ExportForm;
  im: ImportForm;
  /** The connections the remove or delete dialog is about, by username. */
  removeTargets: string[];
  removing: boolean;
  cleaning: boolean;
  addEnv: AddEnv;
  addAlias: string;
  addDomain: string;
  addDefault: boolean;
  addPhase: 'form' | 'waiting';
  addError: string | null;
  /** The error is an earlier sign-in still waiting on the port, which Continue can stop. */
  addStop: boolean;
  pop: Pop;
  /** The tab Settings opens on: the one used last, while sfDesk is open. */
  settingsTab: SettingsTab;
  appUpd: AppUpdState;
  cliUpd: CliUpdState;
  bannerHidden: boolean;
  toast: { msg: string; tone: 'ok' | 'error'; id: number; action?: ToastAction } | null;
  last: LastCommand | null;
  view: View;
  /** Where the macOS window buttons are, so the sidebar and page titles line up with them. */
  buttons: WindowButtons;
  /** Saved queries and scripts, of every kind. */
  snippets: Snippet[];
  /** What a page is asked to do when it shows, until it does it. */
  request: PageRequest | null;
  /** A query another page (the schema browser) handed to the Query page, to fill in without running. */
  queryRequest: { text: string; tooling: boolean } | null;
  /** Sandboxes' production orgs as those orgs list them (SandboxProcess), found this session. */
  sandboxLinks: SandboxLinks;
}

const initial: State = {
  booted: false,
  firstRun: null,
  installStep: 0,
  installError: null,
  locatePath: '',
  locateError: null,
  cli: null,
  settings: DEFAULT_SETTINGS,
  appVersion: '',
  fromStore: false,
  orgs: [],
  loaded: false,
  listError: null,
  refreshing: false,
  checking: [],
  signing: [],
  selected: {},
  inspect: null,
  aliasDraft: null,
  filter: 'all',
  query: '',
  dialog: null,
  sc: NEW_SCRATCH,
  xp: NEW_EXPORT,
  im: NEW_IMPORT,
  removeTargets: [],
  removing: false,
  cleaning: false,
  addEnv: 'prod',
  addAlias: '',
  addDomain: '',
  addDefault: false,
  addPhase: 'form',
  addError: null,
  addStop: false,
  pop: null,
  settingsTab: 'general',
  appUpd: { state: 'idle' },
  cliUpd: { state: 'idle' },
  bannerHidden: false,
  toast: null,
  last: null,
  view: savedView(),
  sandboxLinks: {},
  buttons: DEFAULT_BUTTONS,
  snippets: [],
  request: null,
  queryRequest: null,
};

const UPDATE_CHECK_KEY = 'sfdesk.lastUpdateCheck';
const VIEW_KEY = 'sfdesk.view';

/** The page sfDesk was on last time (or ?view= in a browser preview). */
function savedView(): View {
  try {
    const v = new URLSearchParams(window.location.search).get('view') ?? localStorage.getItem(VIEW_KEY);
    return VIEWS.find((x) => x === v) ?? 'connections';
  } catch {
    return 'connections';
  }
}

/** The sign-in address for each choice in the Add dialog. */
export function addInstanceUrl(env: AddEnv, domain: string): string {
  if (env === 'sandbox') return 'https://test.salesforce.com';
  if (env === 'custom') {
    const d = domain.trim().replace(/\/+$/, '');
    if (!d) return '';
    return /^https?:\/\//i.test(d) ? d.replace(/^http:/i, 'https:') : `https://${d}`;
  }
  return 'https://login.salesforce.com';
}

/** A quick check that matches the Rust validator, so mistakes show before sf runs. */
export function validInstanceUrl(url: string): boolean {
  const m = /^https:\/\/([a-z0-9.-]+)$/i.exec(url);
  if (!m) return false;
  return /\.(salesforce\.com|force\.com|salesforce\.mil|cloudforce\.com|sfcrmproducts\.cn)$/i.test(m[1]);
}

/** The commands shown when "Show sf commands" is on. They match what the Rust core runs. */
/** Salesforce's newest REST API version when this was written; sfDesk asks each org for its own. */
const LATEST_API = '68.0';
/** The API version each connection's REST calls last used, from the commands that ran. */
const apiSeen = new Map<string, string>();
const data = (target: string) => `services/data/v${apiSeen.get(target) ?? LATEST_API}`;
/** Where a connection's REST requests go, for commands shown outside this file. */
export const restBase = data;

export const cmd = {
  open: (o: Org, page: OpenPage = startPage(o), priv = false) => openCommand(o.target, page, priv),
  loginLink: (o: Org) => linkCommand(o.target, startPage(o)),
  login: (url: string, alias: string | null, setDefault = false) =>
    `sf org login web --instance-url ${url}${alias ? ` --alias ${alias}` : ''}${setDefault ? ' --set-default' : ''}`,
  logout: (o: Org) => `sf org logout --target-org ${shellArg(o.target)} --no-prompt`,
  deleteScratch: (username: string) => `sf org delete scratch --target-org ${shellArg(username)} --no-prompt --json`,
  display: (o: Org) => `sf org display --target-org ${shellArg(o.target)} --json`,
  scratch: (hub: string, alias: string | null, days: number, setDefault: boolean, file: string | null) =>
    `sf org create scratch --target-dev-hub ${shellArg(hub)} --definition-file ${file ?? 'scratch-def.json'} --duration-days ${days}${alias ? ` --alias ${alias}` : ''}${setDefault ? ' --set-default' : ''} --wait 15`,
  setDefault: (o: Org | null) => (o ? `sf config set ${shellArg(`target-org=${o.target}`)} --global` : 'sf config unset target-org --global'),
  setHub: (o: Org | null) => (o ? `sf config set ${shellArg(`target-dev-hub=${o.target}`)} --global` : 'sf config unset target-dev-hub --global'),
  list: 'sf org list --all --json',
  query: (target: string, q: string, tooling: boolean, allRows: boolean) =>
    `sf data query --query ${shellArg(oneLine(q))} --target-org ${shellArg(target)}${tooling ? ' --use-tooling-api' : ''}${allRows ? ' --all-rows' : ''} --json`,
  objects: (target: string) => `sf sobject list --sobject all --target-org ${shellArg(target)} --json`,
  describe: (target: string, name: string, tooling: boolean) => `sf sobject describe --sobject ${name} --target-org ${shellArg(target)}${tooling ? ' --use-tooling-api' : ''} --json`,
  graphql: (target: string) => `sf api request graphql --body query.graphql --target-org ${shellArg(target)} --json`,
  apex: (target: string) => `sf apex run --file script.apex --target-org ${shellArg(target)} --debug-level DETAIL --json`,
  signIn: (target: string) => `sf org display --target-org ${shellArg(target)} --verbose --json`,
  importOne: (alias: string | null) => `sf org login sfdx-url --sfdx-url-file sign-in.txt${alias ? ` --alias ${alias}` : ''} --json`,
  logs: (target: string) => `sf data query --query "SELECT Id, LogUser.Name, Operation, Status, DurationMilliseconds, LogLength, StartTime FROM ApexLog ORDER BY StartTime DESC" --target-org ${shellArg(target)} --use-tooling-api --json`,
  log: (target: string, id: string) => `sf apex get log --log-id ${id} --target-org ${shellArg(target)} --json`,
  logsDelete: (target: string) => `sf api request rest "${data(target)}/composite/sobjects?ids=…" --method DELETE --body @empty.txt --target-org ${shellArg(target)} --json`,
  recordsDelete: (target: string) => `sf api request rest "${data(target)}/composite/sobjects?ids=…&allOrNone=false" --method DELETE --body @empty.txt --target-org ${shellArg(target)} --json`,
  openRecord: (target: string, id: string) => `sf org open --target-org ${shellArg(target)} --path /${id}`,
  recordGet: (target: string, object: string, id: string, tooling: boolean) =>
    `sf data get record --sobject ${object} --record-id ${id} --target-org ${shellArg(target)}${tooling ? ' --use-tooling-api' : ''} --json`,
  recordUpdate: (target: string, object: string, id: string) =>
    `sf api request rest ${data(target)}/sobjects/${object}/${id} --method PATCH --body @record.json --target-org ${shellArg(target)} --json`,
  prefixes: (target: string, tooling: boolean) => `sf api request rest ${data(target)}/${tooling ? 'tooling/' : ''}sobjects --method GET --target-org ${shellArg(target)} --json`,
  traces: (target: string) => `sf data query --query "SELECT Id, TracedEntityId, LogType, StartDate, ExpirationDate FROM TraceFlag WHERE LogType IN ('USER_DEBUG', 'CLASS_TRACING')" --target-org ${shellArg(target)} --use-tooling-api --json`,
  traceStart: (target: string, code = false) => `sf data create record --sobject TraceFlag --values "TracedEntityId=… LogType=${code ? 'CLASS_TRACING' : 'USER_DEBUG'} …" --use-tooling-api --target-org ${shellArg(target)} --json`,
  traceStop: (target: string, id: string) => `sf data delete record --sobject TraceFlag --record-id ${id} --use-tooling-api --target-org ${shellArg(target)} --json`,
  users: (target: string) => `sf data query --query "SELECT Id, Name, Username FROM User WHERE IsActive = true …" --target-org ${shellArg(target)} --json`,
  traceSpecial: (target: string) => `sf data query --query "SELECT Id, Name, Username, UserType FROM User WHERE UserType IN ('AutomatedProcess', 'CloudIntegrationUser') …" --target-org ${shellArg(target)} --json`,
  code: (target: string, kind: 'class' | 'trigger') => `sf data query --query "SELECT Id, Name, NamespacePrefix FROM ${kind === 'class' ? 'ApexClass' : 'ApexTrigger'} WHERE Name LIKE '%…%'" --target-org ${shellArg(target)} --json`,
  testClasses: (target: string) => `sf data query --query "SELECT Id, Name, Body FROM ApexClass WHERE NamespacePrefix = null" --target-org ${shellArg(target)} --use-tooling-api --json`,
  testRun: (target: string, classes: string[], all: boolean) =>
    `sf apex run test --target-org ${shellArg(target)} ${all ? '--test-level RunLocalTests' : `--test-level RunSpecifiedTests ${classes.map((c) => `--class-names ${c}`).join(' ')}`} --code-coverage --json`,
  testProgress: (target: string, id: string) => `sf data query --query "SELECT ApexClass.Name, Status FROM ApexTestQueueItem WHERE ParentJobId = '${id}'" --target-org ${shellArg(target)} --json`,
  testResult: (target: string, id: string) => `sf apex get test --test-run-id ${id} --code-coverage --target-org ${shellArg(target)} --json`,
  testAbort: (target: string) => `sf apex run --file stop-test-run.apex --target-org ${shellArg(target)} --json`,
  testRuns: (target: string) => `sf data query --query "SELECT AsyncApexJobId, StartTime, Status FROM ApexTestRunResult ORDER BY StartTime DESC LIMIT 25" --target-org ${shellArg(target)} --json`,
  coverage: (target: string) => `sf data query --query "SELECT ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate" --target-org ${shellArg(target)} --use-tooling-api --json`,
  jobs: (target: string) =>
    `sf data query --query "SELECT Id, ApexClass.Name, JobType, Status, ExtendedStatus, JobItemsProcessed, TotalJobItems, NumberOfErrors, … FROM AsyncApexJob WHERE JobType IN ('BatchApex', 'Queueable', 'Future') …" --target-org ${shellArg(target)} --json`,
  jobsAbort: (target: string) => `sf apex run --file abort-jobs.apex --target-org ${shellArg(target)} --json`,
  coverageOf: (target: string, id: string) => `sf data query --query "SELECT Coverage FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId = '${id}'" --target-org ${shellArg(target)} --use-tooling-api --json`,
  orgOverview: (target: string) =>
    `sf data query --query "SELECT Id, Name, OrganizationType, InstanceName, IsSandbox, TrialExpirationDate, NamespacePrefix, LanguageLocaleKey, DefaultLocaleSidKey, TimeZoneSidKey, CreatedDate, City, State, Country, FiscalYearStartMonth FROM Organization" --target-org ${shellArg(target)} --json`,
  orgLimits: (target: string) => `sf org list limits --target-org ${shellArg(target)} --json`,
  orgLicenses: (target: string) => `sf data query --query "SELECT Id, Name, Status, TotalLicenses, UsedLicenses FROM UserLicense ORDER BY Name" --target-org ${shellArg(target)} --json`,
  orgPackages: (target: string) => `sf package installed list --target-org ${shellArg(target)} --json`,
  orgWallet: (target: string) => `sf api request rest ${data(target)}/actions/standard/computeConsumption --method POST --body @inputs.json --target-org ${shellArg(target)} --json`,
  orgHealth: (target: string) => `sf data query --query "SELECT Score, CustomBaselineId FROM SecurityHealthCheck" --target-org ${shellArg(target)} --use-tooling-api --json`,
  dataLoad: (target: string, op: string, object: string, externalId: string | null) =>
    `sf data ${op === 'insert' ? 'import' : op === 'hardDelete' ? 'delete' : op} bulk --file records.csv --sobject ${object} --wait 0 --line-ending LF${externalId ? ` --external-id ${externalId}` : ''}${op === 'hardDelete' ? ' --hard-delete' : ''} --target-org ${shellArg(target)} --json`,
  dataJob: (target: string, id: string, query: boolean) => `sf api request rest ${data(target)}/jobs/${query ? 'query' : 'ingest'}/${id} --target-org ${shellArg(target)} --json`,
  dataAbort: (target: string, id: string, query: boolean) => `sf api request rest ${data(target)}/jobs/${query ? 'query' : 'ingest'}/${id} --method PATCH --body @abort.json --target-org ${shellArg(target)} --json`,
  dataResults: (target: string, id: string) => `sf data bulk results --job-id ${id} --target-org ${shellArg(target)} --json`,
  dataExport: (target: string, json: boolean, allRows: boolean) =>
    `sf data export bulk --query-file export.soql --output-file records.${json ? 'json' : 'csv'} --result-format ${json ? 'json' : 'csv'} --wait 0${allRows ? ' --all-rows' : ''} --target-org ${shellArg(target)} --json`,
  dataExportResume: (id: string) => `sf data export resume --job-id ${id} --json`,
  backupObjects: (target: string) => `sf api request rest ${data(target)}/sobjects --method GET --target-org ${shellArg(target)} --json`,
  backupCount: (target: string) => `sf api request rest ${data(target)}/composite/batch --method POST --body @counts.json --target-org ${shellArg(target)} --json`,
  backupStart: (target: string) => `sf data export bulk --query-file Account.soql --output-file data/Account.csv --result-format csv --wait 720 --target-org ${shellArg(target)} --json`,
  deployInventory: (project: string) => `cd ${project} && sf project generate manifest --source-dir force-app --output-dir "<temporary folder>" --name inventory.xml --json`,
  metadataTypes: (target: string) => `sf org list metadata-types --target-org ${shellArg(target)} --json`,
  metadataMembers: (target: string, type: string) => `sf org list metadata --metadata-type ${type} --target-org ${shellArg(target)} --json`,
  deployCompare: (target: string, project: string) => `cd ${project} && sf project retrieve start --manifest package.xml --target-metadata-dir org-copy --unzip --target-org ${shellArg(target)} --json && sf project convert mdapi --root-dir org-copy --output-dir org-source --json`,
  deployStart: (target: string, project: string, flags: string) => `cd ${project} && sf project deploy start --manifest package.xml --target-org ${shellArg(target)}${flags} --async --json`,
  deployStatus: (target: string, id: string, details: boolean) => `sf api request rest ${data(target)}/metadata/deployRequest/${id}${details ? '?includeDetails=true' : ''} --target-org ${shellArg(target)} --json`,
  deployTestFailures: (target: string) =>
    `sf data query --query "SELECT ApexClassId, ApexClass.Name, MethodName, Message, StackTrace, RunTime FROM ApexTestResult WHERE AsyncApexJobId = null AND ApexTestRunResultId = null AND Outcome IN ('Fail', 'CompileFail') AND TestTimestamp >= … ORDER BY TestTimestamp LIMIT 500" --target-org ${shellArg(target)} --json`,
  deployCancel: (target: string, id: string) => `sf api request rest ${data(target)}/metadata/deployRequest/${id} --method PATCH --body @cancel.json --target-org ${shellArg(target)} --json`,
  deployQuick: (target: string, id: string) => `sf project deploy quick --job-id ${id} --target-org ${shellArg(target)} --async --json`,
  deployHistory: (target: string) => `sf data query --query "SELECT Id, Status, Type, CheckOnly, … FROM DeployRequest ORDER BY CreatedDate DESC LIMIT 200" --target-org ${shellArg(target)} --use-tooling-api --json`,
  retrieve: (target: string, project: string, ignoreConflicts: boolean) => `cd ${project} && sf project retrieve start --manifest package.xml --target-org ${shellArg(target)}${ignoreConflicts ? ' --ignore-conflicts' : ''} --wait 30 --json`,
};

/** A button on a toast, like "Stop it and sign in". */
export interface ToastAction {
  label: string;
  run(): void;
}

export interface Actions {
  set(patch: Partial<State>): void;
  toast(msg: string, tone?: 'ok' | 'error', action?: ToastAction): void;
  refresh(): void;
  /** Reads the connection list again without status checks, after something added or removed an org. */
  reloadOrgs(): Promise<void>;
  openOrg(o: Org, page?: OpenPage, priv?: boolean): void;
  /** Copies a link that signs in to the org, for another browser or profile. The window never sees the link. */
  copyLoginLink(o: Org): void;
  setActive(username: string): void;
  checkOne(o: Org): void;
  /** With stopWaiting, an earlier sign-in still waiting on the port is stopped first. */
  relogin(usernames: string[], stopWaiting?: boolean): void;
  askRemove(usernames: string[]): void;
  doRemove(): void;
  /** Opens the dialog that deletes scratch orgs for good, not only their connections. */
  askDeleteScratch(usernames: string[]): void;
  /** Deletes scratch orgs in their Dev Hub, one at a time. Returns what went wrong, one line per org left. */
  deleteScratch(list: Org[], onNext: (o: Org) => void): Promise<string[]>;
  cleanUp(): void;
  openAdd(): void;
  startLogin(stopWaiting?: boolean): void;
  closeDialog(): void;
  openScratch(hubUsername?: string): void;
  setScratch(patch: Partial<ScratchForm>): void;
  toggleFeature(name: string): void;
  setFeatureNumber(name: string, n: number): void;
  addCustomFeature(): void;
  importScratchFile(text: string, name: string): void;
  createScratch(): void;
  saveAlias(): void;
  setCategory(o: Org, kind: 'prod' | 'dev'): void;
  /** Puts a connection in a family: under `parent` (a username), on its own (null), or back to automatic (undefined). */
  setFamily(o: Org, parent: string | null | undefined): void;
  /**
   * When grouping by org: asks connected production orgs which sandboxes they have,
   * for sandboxes the My Domain and username didn't place. Each org once a session.
   */
  findSandboxParents(): void;
  /** Links a project folder to a connection, or unlinks it with null. */
  setProjectFolder(o: Org, path: string | null): void;
  toggleDefault(o: Org): void;
  toggleHub(o: Org): void;
  updateSettings(patch: Partial<Settings>): void;
  checkUpdates(): void;
  runAppUpdate(): void;
  restartApp(): void;
  runCliUpdate(): void;
  installCli(): void;
  /** Downloads the installer in the browser and waits for sf to appear. */
  installInBrowser(): void;
  locateCli(): void;
  rescanCli(): void;
  finishFirstRun(): void;
  openUrl(url: string): void;
  toggleSelect(username: string): void;
  selectMany(usernames: string[], on: boolean): void;
  showView(view: View): void;
  /** Opens the Query page with this query in the editor, without running it. */
  openQuery(text: string, tooling: boolean): void;
  /** Runs a query on a connection. Throws the sf error so the Query page can show it. */
  runQuery(o: Org, query: string, tooling: boolean, allRows: boolean): Promise<Ran>;
  cancelQuery(): void;
  listObjects(o: Org): Promise<string[]>;
  describeObject(o: Org, name: string, tooling: boolean): Promise<ObjectInfo>;
  /** Runs a GraphQL query. The result is the HTTP status and the response body. */
  runGraphql(o: Org, query: string): Promise<Ran>;
  cancelGraphql(): void;
  /**
   * Runs anonymous Apex. A compile error or exception is a result too, with success false.
   * On a production org the core asks for a confirmation first: it fails with kind
   * 'production' until `confirmed` names that org.
   */
  runApex(o: Org, code: string, confirmed: string | null): Promise<Ran>;
  cancelApex(): void;
  /**
   * Runs one of the Debug Logs or Apex Tests calls on a connection, by its username.
   * `quiet` leaves the last-command line alone, for calls that repeat (a run's progress).
   */
  tool(o: Org, line: string, call: (b: Backend, target: string) => Promise<Ran>, quiet?: boolean): Promise<Ran>;
  /** Runs a call that needs no connection (Code Analyzer, plugin installs) and shows it as the last command. */
  track(line: string, call: (b: Backend) => Promise<Ran>): Promise<Ran>;
  /** Saves a file in Downloads. Returns the file name, or null if it failed (a toast says why). */
  saveFile(name: string, ext: SaveKind, content: string): Promise<string | null>;
  /** Saves a PNG picture (base64) in Downloads. Returns the file name, or null if it failed. */
  savePng(name: string, data: string): Promise<string | null>;
  /** Saves a table as an Excel workbook in Downloads. Returns the file name, or null if it failed. */
  saveXlsx(name: string, sheet: string, columns: string[], rows: Cell[][]): Promise<string | null>;
  revealSaved(): void;
  /** Opens the Export dialog for these connections, or all of them. */
  openExport(usernames?: string[]): void;
  setExport(patch: Partial<ExportForm>): void;
  doExport(): void;
  /** Reads a connections file the person picked and opens the Import dialog. */
  openImport(file: File): void;
  setImport(patch: Partial<ImportForm>): void;
  unlockImport(): void;
  toggleImportRow(username: string): void;
  doImport(): void;
  /** Signs in to a connection from the file in the browser, for one without a sign-in. */
  importSignIn(username: string, stopWaiting?: boolean): void;
  cancelImportSignIn(): void;
  /** Saves a query or script under a name, or updates one. Throws the error, so the form can show it. */
  saveSnippet(draft: SnippetDraft): Promise<Snippet>;
  /** Throws the error, so the form can show it. */
  renameSnippet(id: string, name: string): Promise<Snippet>;
  deleteSnippet(id: string): Promise<void>;
  /** Opens a saved item in its page's editor. */
  openSnippet(snippet: Snippet): void;
  /** Shows a page and asks it to do something there, like run all tests. */
  askPage(ask: PageAsk): void;
}

interface Store {
  s: State;
  act: Actions;
  native: boolean;
}

const StoreContext = createContext<Store | null>(null);

export function useStore(): Store {
  const v = useContext(StoreContext);
  if (!v) throw new Error('useStore outside StoreProvider');
  return v;
}

/** Runs `handle` once for each request made of the page `view` (see askPage), as soon as that page shows. */
export function useRequest(view: View, handle: (r: PageRequest) => void) {
  const { s, act } = useStore();
  const r = s.request;
  const showing = s.view === view;
  const done = useRef(0);
  const fn = useRef(handle);
  fn.current = handle;
  useEffect(() => {
    if (!r || r.view !== view || !showing || r.n <= done.current) return;
    done.current = r.n;
    act.set({ request: null });
    fn.current(r);
  }, [r, view, showing, act]);
}

function newer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [s, setS] = useState<State>(initial);
  const [native, setNative] = useState(false);
  const ref = useRef(s);
  ref.current = s;
  const be = useRef<Backend | null>(null);
  const appUpdate = useRef<AppUpdate | null>(null);
  const toastId = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listSeq = useRef(0);
  const requestN = useRef(0);
  /** Production orgs already asked for their sandboxes this session. */
  const askedSandboxes = useRef(new Set<string>());
  /** True while the first-run screen looks for sf after a browser download. */
  const watchingCli = useRef(false);

  const set = useCallback((patch: Partial<State> | ((s: State) => Partial<State>)) => {
    setS((prev) => ({ ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) }));
  }, []);

  const act = useMemo<Actions>(() => {
    const b = () => be.current!;
    const now = () => Date.now();

    const toast = (msg: string, tone: 'ok' | 'error' = 'ok', action?: ToastAction) => {
      const id = ++toastId.current;
      set({ toast: { msg, tone, id, action } });
      if (toastTimer.current) clearTimeout(toastTimer.current);
      // One with a button stays long enough to read and press.
      toastTimer.current = setTimeout(() => set((p) => (p.toast?.id === id ? { toast: null } : {})), action ? 15000 : tone === 'error' ? 7000 : 3400);
    };

    const started = (command: string) => set({ last: { command, ms: 0, ok: true, at: now(), running: true } });
    const record = (r: Ran) => set({ last: { command: r.command, ms: r.ms, ok: true, at: now() } });
    const failed = (command: string, e: unknown) => {
      set({ last: { command, ms: 0, ok: false, at: now(), cancelled: isSfError(e) && e.kind === 'cancelled' } });
      if (isSfError(e) && e.kind === 'notFound') {
        set({ firstRun: 'missing', cli: null });
      }
    };

    const find = (username: string) => ref.current.orgs.find((o) => o.username === username) ?? null;

    const saveSettings = (next: Settings) => {
      set({ settings: next });
      b()
        .settingsSet(next)
        .catch((e) => toast(`Couldn't save settings: ${errorText(e)}`, 'error'));
    };

    const patchSettings = (patch: Partial<Settings>) => {
      const was = ref.current.settings;
      const next = { ...was, ...patch };
      // Every way a connection becomes the active one comes through here.
      if (next.activeUsername && next.activeUsername !== was.activeUsername) {
        next.recentConnections = recentAfterSwitch(next.recentConnections, was.activeUsername, next.activeUsername);
      }
      saveSettings(next);
    };

    /** Loads the org list. A quick pass first (no status checks), then a full one. */
    const loadOrgs = async (checkStatus: boolean) => {
      const seq = ++listSeq.current;
      const apply = (r: Ran) => {
        if (seq !== listSeq.current) return;
        const st = ref.current;
        let fresh = normalizeOrgs(r.result, st.settings, now());
        if (!checkStatus || st.refreshing) fresh = mergeKnownStatus(fresh, st.orgs);
        const names = new Set(fresh.map((o) => o.username));
        const selected = Object.fromEntries(Object.entries(st.selected).filter(([u]) => names.has(u)));
        set({ orgs: fresh, loaded: true, listError: null, selected, inspect: st.inspect && names.has(st.inspect) ? st.inspect : null });
      };
      try {
        if (!checkStatus || !ref.current.loaded) {
          started(`${cmd.list} --skip-connection-status`);
          const quick = await b().orgList(false);
          record(quick);
          apply(quick);
        }
        if (!checkStatus) return;
        set({ refreshing: true });
        started(cmd.list);
        const full = await b().orgList(true);
        record(full);
        set({ refreshing: false });
        apply(full);
      } catch (e) {
        set({ refreshing: false, loaded: true });
        failed(cmd.list, e);
        if (!(isSfError(e) && e.kind === 'notFound')) {
          set({ listError: errorText(e) });
          toast(`Couldn't load connections: ${errorText(e)}`, 'error');
        }
      }
    };

    /** Notes that sfDesk just used a connection. `opened` puts it with the recent ones too. */
    const touch = (username: string, opened = false) => {
      const { lastUsed, recentConnections } = ref.current.settings;
      patchSettings({ lastUsed: { ...lastUsed, [username]: now() }, ...(opened ? { recentConnections: recentAfterUse(recentConnections, username) } : {}) });
      set((p) => ({ orgs: p.orgs.map((o) => (o.username === username ? { ...o, lastUsedMs: now() } : o)) }));
    };

    /** Runs an sf command that ends a connection for each org, one at a time, and drops the ones that worked from the list. */
    const endAll = async (list: Org[], lineOf: (o: Org) => string, call: (o: Org) => Promise<Ran>, onError?: (o: Org) => Promise<void>) => {
      const gone: Org[] = [];
      const errors: string[] = [];
      for (const o of list) {
        const line = lineOf(o);
        started(line);
        try {
          record(await call(o));
          gone.push(o);
        } catch (e) {
          failed(line, e);
          errors.push(`${o.name}: ${errorText(e)}`);
          await onError?.(o);
        }
      }
      const names = new Set(gone.map((o) => o.username));
      const st = ref.current;
      const lostActive = !!st.settings.activeUsername && names.has(st.settings.activeUsername);
      if (lostActive) patchSettings({ activeUsername: null });
      set((p) => ({
        orgs: p.orgs.filter((o) => !names.has(o.username)),
        selected: Object.fromEntries(Object.entries(p.selected).filter(([u]) => !names.has(u))),
        inspect: p.inspect && names.has(p.inspect) ? null : p.inspect,
      }));
      return { gone, errors, lostActive };
    };

    /** Signs out of each org on this computer only. */
    const logoutAll = (list: Org[]) => endAll(list, cmd.logout, (o) => b().orgLogout(o.target));

    /** sf stops using an org as the default before it deletes the org, so a delete that failed puts it back, unless another org is the default by now. */
    const restoreDefault = async (o: Org) => {
      if (!o.isDefault) return;
      try {
        const fresh = normalizeOrgs((await b().orgList(false)).result, ref.current.settings, now());
        const still = fresh.find((x) => x.username === o.username);
        if (still && !fresh.some((x) => x.isDefault)) await b().configDefault('org', still.target);
      } catch {
        // The delete that failed is what the dialog tells about.
      }
    };

    const markStatus = (username: string, status: Org['status'], label?: string) =>
      set((p) => ({ orgs: p.orgs.map((o) => (o.username === username ? { ...o, status, statusLabel: label ?? STATUS[status].label, signedIn: status === 'connected' } : o)) }));

    const showView = (view: View) => {
      set({ view, pop: null });
      try {
        localStorage.setItem(VIEW_KEY, view);
      } catch {
        /* storage can be unavailable */
      }
    };

    const askPage = (ask: PageAsk) => {
      showView(ask.view);
      set({ request: { ...ask, n: ++requestN.current } });
    };

    /**
     * Opens Salesforce's installer link in the browser, then looks for sf until it
     * answers or the person leaves this screen: every 4 seconds for the first
     * 30 minutes, then every 30 seconds (on macOS each look starts a login shell).
     */
    const downloadInBrowser = (file: string) => {
      b()
        .openUrl(INSTALLER_BASE + file)
        .catch((e) => toast(errorText(e), 'error'));
      if (watchingCli.current) return;
      watchingCli.current = true;
      const slowAfter = now() + 30 * 60 * 1000;
      const look = async () => {
        if (ref.current.firstRun !== 'browser') {
          watchingCli.current = false;
          return;
        }
        try {
          const info = await b().cliRescan();
          // A version means sf ran, not just that the installer has put sf.cmd down yet.
          if (info.found && info.version && ref.current.firstRun === 'browser') {
            watchingCli.current = false;
            set({ cli: info, firstRun: 'done', installStep: 4, installError: null, cliUpd: { state: 'idle' } });
            return;
          }
        } catch {
          /* keep looking */
        }
        setTimeout(look, now() < slowAfter ? 4000 : 30000);
      };
      setTimeout(look, 4000);
    };

    const autoUpdateCheck = async () => {
      let last = 0;
      try {
        last = Number(localStorage.getItem(UPDATE_CHECK_KEY) ?? 0);
      } catch {
        /* storage can be unavailable */
      }
      if (now() - last < 24 * 3600 * 1000) return;
      try {
        localStorage.setItem(UPDATE_CHECK_KEY, String(now()));
      } catch {
        /* fine */
      }
      if (!b().appFromStore) {
        try {
          const u = await b().appCheckUpdate();
          appUpdate.current = u;
          if (u) set({ appUpd: { state: 'available', version: u.version } });
        } catch {
          /* quiet: a daily check shouldn't nag */
        }
      }
      const cli = ref.current.cli;
      if (cli?.version) {
        try {
          const latest = await b().cliLatest();
          if (newer(latest, cli.version)) set({ cliUpd: { state: 'available', latest } });
        } catch {
          /* quiet */
        }
      }
    };

    return {
      set,
      toast,

      async refresh() {
        askedSandboxes.current.clear();
        await loadOrgs(true);
      },

      async reloadOrgs() {
        await loadOrgs(false);
      },

      async openOrg(o, page = startPage(o), priv = false) {
        const line = cmd.open(o, page, priv);
        started(line);
        const where = { setup: 'Setup', health: 'Health Check', deploys: 'Deployment Status', sandboxes: 'Sandboxes', home: null, landing: null }[page];
        toast(where ? `Opening ${where} in ${o.name}` : priv ? `Opening ${o.name} in a private window` : `Opening ${o.name} in your browser`);
        try {
          record(await b().orgOpen(o.target, page, priv));
          touch(o.username, true);
        } catch (e) {
          failed(line, e);
          toast(`Couldn't open ${o.name}: ${errorText(e)}`, 'error');
        }
      },

      async copyLoginLink(o) {
        const line = cmd.loginLink(o);
        started(line);
        toast(`Getting a login link for ${o.name}`);
        try {
          const r = await b().orgCopyLink(o.target, startPage(o));
          record(r);
          touch(o.username, true);
          const once = (r.result as { once?: boolean } | null)?.once;
          // An older sf puts the session itself in the link, so it can be used again and again.
          toast(`Copied a login link for ${o.name}. ${once ? 'It works once and signs in as you.' : 'It signs in as you until your session ends, so don’t share it.'}`);
        } catch (e) {
          failed(line, e);
          toast(`Couldn't copy a login link for ${o.name}: ${errorText(e)}`, 'error');
        }
      },

      setActive(username) {
        const o = find(username);
        if (!o) return;
        patchSettings({ activeUsername: username });
        set({ pop: null });
        toast(`${o.name} is now the active connection`);
      },

      async checkOne(o) {
        const line = cmd.display(o);
        set((p) => ({ checking: [...p.checking, o.username] }));
        started(line);
        try {
          const r = await b().orgDisplay(o.target);
          record(r);
          const st = statusFromDisplay(r.result);
          const status = st.status === 'unknown' ? 'connected' : st.status;
          markStatus(o.username, status, st.label);
          toast(`${o.name}: ${st.label ?? STATUS[status].label}`);
        } catch (e) {
          failed(line, e);
          const msg = errorText(e);
          const st = statusFromDisplay({ connectedStatus: (isSfError(e) && e.name) || msg });
          markStatus(o.username, st.status === 'unknown' ? 'relogin' : st.status, st.label);
          toast(`${o.name}: ${msg}`, 'error');
        } finally {
          set((p) => ({ checking: p.checking.filter((u) => u !== o.username) }));
        }
      },

      async relogin(usernames, stopWaiting = false) {
        const list = usernames.map(find).filter((o): o is Org => !!o && o.kind !== 'scratch');
        if (!list.length) {
          toast('Scratch orgs sign in through their Dev Hub, so there is nothing to do here.');
          return;
        }
        set((p) => ({ signing: [...p.signing, ...list.map((o) => o.username)] }));
        let ok = 0;
        for (const [i, o] of list.entries()) {
          const url = o.instanceUrl;
          const line = cmd.login(url, o.alias);
          started(line);
          try {
            record(await b().orgLoginWeb(url, o.alias, false, stopWaiting));
            ok++;
            markStatus(o.username, 'connected');
            touch(o.username);
          } catch (e) {
            failed(line, e);
            if (isSfError(e) && e.kind === 'portBusy') {
              // The rest would fail the same way.
              const rest = list.slice(i).map((x) => x.username);
              set((p) => ({ signing: p.signing.filter((u) => !rest.includes(u)) }));
              toast(errorText(e), 'error', canStopSignIn(e) ? { label: 'Stop it and sign in', run: () => act.relogin(rest, true) } : undefined);
              break;
            }
            if (!(isSfError(e) && e.kind === 'cancelled')) toast(`${o.name}: ${errorText(e)}`, 'error');
          } finally {
            set((p) => ({ signing: p.signing.filter((u) => u !== o.username) }));
          }
        }
        if (ok) toast(ok === 1 && list.length === 1 ? `${list[0].name} is connected again` : `${plural(ok, 'connection is', 'connections are')} connected again`);
      },

      askRemove(usernames) {
        if (usernames.length) set({ dialog: 'remove', removeTargets: usernames, pop: null });
      },

      async doRemove() {
        const list = ref.current.removeTargets.map(find).filter((o): o is Org => !!o);
        set({ removing: true });
        const { gone, errors, lostActive } = await logoutAll(list);
        set({ removing: false, dialog: null });
        if (errors.length) toast(errors.length === 1 ? `Couldn't remove ${errors[0]}` : `Couldn't remove ${errors.length} connections. ${errors[0]}`, 'error');
        else if (gone.length) toast(`Removed ${nameList(gone.map((o) => o.name))}` + (lostActive ? '. Pick a new active connection.' : ''));
      },

      askDeleteScratch(usernames) {
        if (usernames.length) set({ dialog: 'deleteScratch', removeTargets: usernames, pop: null });
      },

      async deleteScratch(list, onNext) {
        const { gone, errors, lostActive } = await endAll(
          list,
          (o) => cmd.deleteScratch(o.username),
          (o) => {
            onNext(o);
            return b().orgDeleteScratch(o.username);
          },
          restoreDefault,
        );
        if (gone.length) toast(`Deleted ${nameList(gone.map((o) => o.name))}` + (lostActive ? '. Pick a new active connection.' : ''));
        return errors;
      },

      async cleanUp() {
        const list = ref.current.orgs.filter((o) => o.status === 'expired');
        if (!list.length || ref.current.cleaning) return;
        set({ cleaning: true });
        const { gone, errors, lostActive } = await logoutAll(list);
        set({ cleaning: false });
        if (errors.length) {
          toast(`Couldn't remove ${errors.length === 1 ? errors[0] : `${errors.length} expired scratch orgs. ${errors[0]}`}`, 'error');
        } else if (gone.length) {
          const what = gone.length === 1 ? 'expired scratch org' : `${gone.length} expired scratch orgs:`;
          toast(`Removed ${what} ${nameList(gone.map((o) => o.name))}` + (lostActive ? '. Pick a new active connection.' : ''));
        }
      },

      openScratch(hubUsername) {
        const hubs = devHubs(ref.current.orgs);
        const hub = hubs.find((o) => o.username === hubUsername) ?? hubs.find((o) => o.isDevHubDefault) ?? hubs[0];
        set({ dialog: 'scratch', pop: null, sc: { ...NEW_SCRATCH, hub: hub?.username ?? '' } });
      },

      setScratch(patch) {
        set((p) => ({ sc: { ...p.sc, ...patch } }));
      },

      toggleFeature(name) {
        set((p) => {
          if (chosen(p.sc.features, name.split(':')[0])) return { sc: { ...p.sc, error: null, features: withoutFeature(p.sc.features, name) } };
          // A feature that takes a number starts at 1; the list shows a box to change it.
          const entry = !name.includes(':') && findFeature(name)?.number ? `${name}:1` : name;
          return { sc: { ...p.sc, error: null, features: withFeature(p.sc.features, entry) } };
        });
      },

      setFeatureNumber(name, n) {
        if (!Number.isInteger(n) || n < 1 || n > 999_999_999) return;
        set((p) => ({ sc: { ...p.sc, features: withFeature(p.sc.features, `${name}:${n}`) } }));
      },

      addCustomFeature() {
        const name = canonicalFeature(ref.current.sc.custom);
        if (!name) return;
        const problem = featureProblem(name);
        if (problem) {
          set((p) => ({ sc: { ...p.sc, error: problem } }));
          return;
        }
        set((p) => ({ sc: { ...p.sc, custom: '', error: null, features: withFeature(p.sc.features, name) } }));
      },

      importScratchFile(text, name) {
        try {
          const r = parseScratchDef(text, name);
          set((p) => ({ sc: { ...p.sc, file: r.file, edition: r.edition ?? p.sc.edition, features: r.features, error: null } }));
        } catch (e) {
          set((p) => ({ sc: { ...p.sc, error: e instanceof Error ? e.message : String(e) } }));
        }
      },

      async createScratch() {
        const f = ref.current.sc;
        const hub = find(f.hub);
        if (!hub) {
          set((p) => ({ sc: { ...p.sc, error: 'Choose the Dev Hub to create it from.' } }));
          return;
        }
        const alias = slug(f.alias) || null;
        const days = Math.min(30, Math.max(1, Math.round(f.days) || 7));
        const definition = buildDefinition(f.file, f.edition, f.features);
        const line = cmd.scratch(hub.target, alias, days, f.setDefault, f.file?.name ?? null);
        set((p) => ({ sc: { ...p.sc, phase: 'creating', error: null, days } }));
        started(line);
        try {
          const r = await b().orgCreateScratch(hub.target, alias, days, definition, f.setDefault);
          record(r);
          const username = String((r.result as { username?: string } | null)?.username ?? '');
          await loadOrgs(false);
          set((p) => ({ dialog: null, filter: 'all', query: '', inspect: username || null, aliasDraft: null, sc: { ...p.sc, phase: 'form' } }));
          if (username) touch(username);
          const o = username ? find(username) : null;
          toast(`Created ${o?.name ?? alias ?? 'your scratch org'}. It lasts ${plural(days, 'day', 'days')}.`);
        } catch (e) {
          failed(line, e);
          const cancelled = isSfError(e) && e.kind === 'cancelled';
          set((p) => ({ sc: { ...p.sc, phase: 'form', error: cancelled ? null : errorText(e) } }));
          if (cancelled) toast('Stopped waiting. If Salesforce still finishes it, it will be listed in your Dev Hub.');
        }
      },

      openAdd() {
        set({ dialog: 'add', pop: null, addPhase: 'form', addEnv: 'prod', addAlias: '', addDomain: '', addDefault: false, addError: null, addStop: false });
      },

      async startLogin(stopWaiting = false) {
        const st = ref.current;
        const url = addInstanceUrl(st.addEnv, st.addDomain);
        if (!validInstanceUrl(url)) {
          set({ addError: 'Enter your My Domain address, like https://yourcompany.my.salesforce.com' });
          return;
        }
        const alias = slug(st.addAlias) || null;
        const line = cmd.login(url, alias, st.addDefault);
        set({ addPhase: 'waiting', addError: null, addStop: false });
        started(line);
        try {
          const r = await b().orgLoginWeb(url, alias, st.addDefault, stopWaiting);
          record(r);
          const username = String((r.result as { username?: string } | null)?.username ?? '');
          const hadActive = !!ref.current.settings.activeUsername;
          if (!hadActive && username) patchSettings({ activeUsername: username });
          await loadOrgs(false);
          // The sign-in just worked, so there is no need to wait for a status check.
          if (username) markStatus(username, 'connected');
          set({ dialog: null, filter: 'all', query: '', inspect: username || null, aliasDraft: null });
          const o = username ? find(username) : null;
          toast(`Connected to ${o?.name ?? alias ?? 'your org'}${!hadActive && username ? '. It is now your active connection.' : ''}`);
          if (username) touch(username);
        } catch (e) {
          failed(line, e);
          if (isSfError(e) && e.kind === 'cancelled') return;
          set({ addPhase: 'form', addError: errorText(e), addStop: canStopSignIn(e) });
        }
      },

      closeDialog() {
        const st = ref.current;
        if (st.dialog === 'add' && st.addPhase === 'waiting') b().orgLoginCancel().catch(() => {});
        if (st.dialog === 'scratch' && st.sc.phase === 'creating') b().orgCreateScratchCancel().catch(() => {});
        if (st.dialog === 'export') {
          if (st.xp.phase === 'saving') return;
          set({ xp: NEW_EXPORT });
        }
        if (st.dialog === 'import') {
          if (st.im.phase === 'importing') return;
          if (st.im.rows.some((r) => r.state === 'working')) b().orgLoginCancel().catch(() => {});
          b().connectionsClose().catch(() => {});
          set({ im: NEW_IMPORT });
        }
        set({ dialog: null });
      },

      async saveAlias() {
        const st = ref.current;
        const o = st.inspect ? find(st.inspect) : null;
        const v = slug(st.aliasDraft);
        if (!o || !v || v === o.alias) return;
        try {
          const old = removableAlias(o);
          const r = await b().aliasSet(v, o.username, old);
          record(r);
          set((p) => ({ aliasDraft: null, orgs: p.orgs.map((x) => (x.username === o.username ? { ...x, alias: v, name: v, target: v } : x)) }));
          toast(
            o.alias && !old
              ? `Renamed ${o.name} to ${v}. sfDesk can't remove the old name, so run sf alias unset ${shellArg(o.alias)} in Terminal.`
              : `Renamed ${o.name} to ${v}`,
          );
        } catch (e) {
          failed(`sf alias set ${v}=${o.username}`, e);
          toast(`Couldn't rename: ${errorText(e)}`, 'error');
        }
      },

      setProjectFolder(o, path) {
        const projects = { ...ref.current.settings.projects };
        if (path) projects[o.username] = path;
        else delete projects[o.username];
        patchSettings({ projects });
      },

      setCategory(o, kind) {
        const categories = { ...ref.current.settings.categories };
        if (kind === o.detectedKind) delete categories[o.username];
        else categories[o.username] = kind;
        patchSettings({ categories });
        set((p) => ({ orgs: p.orgs.map((x) => (x.username === o.username ? { ...x, kind } : x)) }));
        toast(`${o.name} moved to ${kind === 'dev' ? 'Developer orgs' : 'Production'}`);
      },

      setFamily(o, parent) {
        const orgFamilies = { ...ref.current.settings.orgFamilies };
        if (parent === undefined) delete orgFamilies[o.username];
        else orgFamilies[o.username] = parent ?? '';
        patchSettings({ orgFamilies });
        const head = parent ? find(parent) : null;
        toast(parent === undefined ? `${o.name} is grouped automatically again` : head ? `${o.name} now groups with ${head.name}` : `${o.name} is now on its own`);
      },

      async findSandboxParents() {
        const st = ref.current;
        if (st.settings.groupBy !== 'org') return;
        const placed = (o: Org) => {
          const l = linkOf(o, st.orgs, st.settings.orgFamilies, st.sandboxLinks);
          return l.via === 'manual' || (!!l.parent && !/^(domain|hub):/.test(l.parent));
        };
        if (!st.orgs.some((o) => o.kind === 'sandbox' && o.orgId && !placed(o))) return;
        // Developer Edition orgs have no sandboxes, unless the person filed a production org there.
        const asked = askedSandboxes.current;
        const prods = st.orgs.filter((o) => (o.kind === 'prod' || o.detectedKind === 'prod') && !asked.has(o.username) && !['expired', 'relogin', 'down', 'signing'].includes(o.status));
        await Promise.all(
          prods.map(async (p) => {
            asked.add(p.username);
            try {
              const r = await b().orgSandboxes(p.target);
              record(r);
              const ids = parseSandboxes(r.result);
              if (ids.length) set((prev) => ({ sandboxLinks: { ...prev.sandboxLinks, ...Object.fromEntries(ids.map((id) => [id, p.username])) } }));
            } catch {
              // Quiet: the user may not be allowed to see sandboxes, or the org isn't reachable now.
            }
          }),
        );
      },

      async toggleDefault(o) {
        const on = !o.isDefault;
        const line = cmd.setDefault(on ? o : null);
        started(line);
        try {
          record(await b().configDefault('org', on ? o.target : null));
          set((p) => ({ orgs: p.orgs.map((x) => ({ ...x, isDefault: x.username === o.username ? on : on ? false : x.isDefault })) }));
          toast(on ? `sf in Terminal now uses ${o.name} by default` : 'sf in Terminal has no default org now');
        } catch (e) {
          failed(line, e);
          toast(`Couldn't change the default: ${errorText(e)}`, 'error');
        }
      },

      async toggleHub(o) {
        const on = !o.isDevHubDefault;
        const line = cmd.setHub(on ? o : null);
        started(line);
        try {
          record(await b().configDefault('devhub', on ? o.target : null));
          set((p) => ({ orgs: p.orgs.map((x) => ({ ...x, isDevHubDefault: x.username === o.username ? on : on ? false : x.isDevHubDefault })) }));
          toast(on ? `${o.name} is now the default Dev Hub` : 'No default Dev Hub now');
        } catch (e) {
          failed(line, e);
          toast(`Couldn't change the Dev Hub: ${errorText(e)}`, 'error');
        }
      },

      updateSettings(patch) {
        patchSettings(patch);
        // Hiding the page you are on goes back to Connections.
        if (patch.showPackages === false && ref.current.view === 'packages') showView('connections');
      },

      async checkUpdates() {
        set({ pop: 'upd' });
        const st = ref.current;
        const appBusy = ['downloading', 'ready', 'restarting'].includes(st.appUpd.state);
        const cliBusy = st.cliUpd.state === 'updating';
        if (b().appFromStore) {
          set({ appUpd: { state: 'store' } });
        } else if (!appBusy) {
          set({ appUpd: { state: 'checking' } });
          b()
            .appCheckUpdate()
            .then((u) => {
              appUpdate.current = u;
              set({ appUpd: u ? { state: 'available', version: u.version } : { state: 'current' } });
            })
            .catch((e) => set({ appUpd: { state: 'error', error: errorText(e) } }));
        }
        if (!cliBusy) {
          set({ cliUpd: { state: 'checking' } });
          try {
            const info = await b().cliRescan();
            set({ cli: info });
            if (!info.found) {
              set({ cliUpd: { state: 'idle' }, firstRun: 'missing' });
              return;
            }
            // After the rescan: where to ask depends on how sf was installed.
            const latest = await b().cliLatest();
            set({ cliUpd: info.version && newer(latest, info.version) ? { state: 'available', latest } : { state: 'current', latest } });
          } catch (e) {
            set({ cliUpd: { state: 'error', error: errorText(e), detail: errorDetail(e), failed: 'check' } });
          }
        }
        try {
          localStorage.setItem(UPDATE_CHECK_KEY, String(now()));
        } catch {
          /* fine */
        }
      },

      async runAppUpdate() {
        const u = appUpdate.current;
        if (!u) return;
        set({ appUpd: { state: 'downloading', version: u.version, pct: 0 } });
        try {
          await u.install((pct) => set({ appUpd: { state: 'downloading', version: u.version, pct } }));
          set({ appUpd: { state: 'ready', version: u.version } });
        } catch (e) {
          set({ appUpd: { state: 'error', error: errorText(e) } });
        }
      },

      async restartApp() {
        const v = ref.current.appUpd.version;
        set({ appUpd: { state: 'restarting', version: v } });
        try {
          await b().appRestart();
          // Only the browser preview gets here; the real app restarts.
          const ver = await b().appVersion();
          set({ appVersion: ver, appUpd: { state: 'current' } });
          toast(`sfDesk restarted on version ${ver}`);
        } catch (e) {
          set({ appUpd: { state: 'error', error: errorText(e) } });
        }
      },

      async runCliUpdate() {
        const latest = ref.current.cliUpd.latest;
        set({ cliUpd: { state: 'updating', latest } });
        const line = ref.current.cli?.npmInstall ? 'npm install --global @salesforce/cli@latest' : 'sf update stable';
        started(line);
        try {
          record(await b().cliUpdate());
          const info = await b().cliRescan();
          set({ cli: info, cliUpd: { state: 'current', latest } });
          toast(`Salesforce CLI is now version ${info.version ?? latest}`);
        } catch (e) {
          failed(line, e);
          set({ cliUpd: { state: 'error', latest, error: errorText(e), failed: 'update' } });
        }
      },

      async installCli() {
        set({ firstRun: 'installing', installStep: 0, installError: null, installDetail: undefined });
        let reached = 0;
        try {
          const info = await b().cliInstall((step) => {
            reached = step;
            set({ installStep: step });
          });
          set({ cli: info, firstRun: 'done', installStep: 4, cliUpd: { state: 'idle' } });
        } catch (e) {
          const file = ref.current.cli?.installer;
          // A network that refuses sfDesk's own download (a proxy, or a site that
          // turns away non-browsers) usually still lets the browser download it.
          if (reached === 0 && file) {
            set({ firstRun: 'browser', installError: errorText(e), installDetail: errorDetail(e) });
            downloadInBrowser(file);
            return;
          }
          set({ firstRun: 'missing', installError: errorText(e), installDetail: errorDetail(e) });
        }
      },

      installInBrowser() {
        const file = ref.current.cli?.installer;
        if (!file) return;
        set({ firstRun: 'browser' });
        downloadInBrowser(file);
      },

      async locateCli() {
        const path = ref.current.locatePath.trim();
        if (!path) {
          set({ locateError: 'Paste the full path to sf, for example /usr/local/bin/sf' });
          return;
        }
        try {
          const info = await b().cliLocate(path);
          if (!info.found) {
            set({ locateError: "That didn't work. Check the path and try again." });
            return;
          }
          set({ cli: info, firstRun: 'found', locateError: null });
        } catch (e) {
          set({ locateError: errorText(e) });
        }
      },

      async rescanCli() {
        set({ firstRun: 'checking', installError: null, installDetail: undefined });
        try {
          const info = await b().cliRescan();
          set({ cli: info, firstRun: info.found ? 'found' : 'missing' });
        } catch (e) {
          set({ firstRun: 'missing', installError: errorText(e), installDetail: errorDetail(e) });
        }
      },

      async finishFirstRun() {
        set({ firstRun: null, loaded: false, orgs: [] });
        await loadOrgs(true);
        autoUpdateCheck();
      },

      openUrl(url) {
        b()
          .openUrl(url)
          .catch((e) => toast(errorText(e), 'error'));
      },

      toggleSelect(username) {
        set((p) => {
          const next = { ...p.selected };
          if (next[username]) delete next[username];
          else next[username] = true;
          return { selected: next };
        });
      },

      selectMany(usernames, on) {
        set((p) => {
          const next = { ...p.selected };
          for (const u of usernames) {
            if (on) next[u] = true;
            else delete next[u];
          }
          return { selected: next };
        });
      },

      showView,

      openQuery(text, tooling) {
        set({ queryRequest: { text, tooling } });
        showView('query');
      },

      async runQuery(o, query, tooling, allRows) {
        const line = cmd.query(o.target, query, tooling, allRows);
        started(line);
        try {
          const r = await b().dataQuery(o.target, query, tooling, allRows);
          record(r);
          touch(o.username);
          return r;
        } catch (e) {
          failed(line, e);
          throw e;
        }
      },

      cancelQuery() {
        b()
          .dataQueryCancel()
          .catch(() => {});
      },

      async listObjects(o) {
        const line = cmd.objects(o.target);
        started(line);
        try {
          const r = await b().sobjectList(o.target);
          record(r);
          return Array.isArray(r.result) ? r.result.filter((x): x is string => typeof x === 'string') : [];
        } catch (e) {
          failed(line, e);
          throw e;
        }
      },

      async describeObject(o, name, tooling) {
        const line = cmd.describe(o.target, name, tooling);
        started(line);
        try {
          const r = await b().sobjectDescribe(o.target, name, tooling);
          record(r);
          const info = r.result as Partial<ObjectInfo> | null;
          return {
            name: info?.name ?? name,
            label: info?.label,
            labelPlural: info?.labelPlural,
            queryable: info?.queryable,
            custom: info?.custom,
            keyPrefix: typeof info?.keyPrefix === 'string' ? info.keyPrefix : undefined,
            createable: info?.createable,
            updateable: info?.updateable,
            deletable: info?.deletable,
            fields: Array.isArray(info?.fields) ? info.fields : [],
            childRelationships: Array.isArray(info?.childRelationships) ? info.childRelationships : [],
            customSetting: info?.customSetting === true,
            recordTypeInfos: Array.isArray(info?.recordTypeInfos) ? info.recordTypeInfos : [],
          };
        } catch (e) {
          failed(line, e);
          throw e;
        }
      },

      async runGraphql(o, query) {
        const line = cmd.graphql(o.target);
        started(line);
        try {
          const r = await b().graphqlQuery(o.target, query);
          record(r);
          touch(o.username);
          return r;
        } catch (e) {
          failed(line, e);
          throw e;
        }
      },

      cancelGraphql() {
        b()
          .graphqlCancel()
          .catch(() => {});
      },

      async runApex(o, code, confirmed) {
        // The username, unlike an alias, always means the same org, so the core's
        // production check can't be pointed at a different org.
        const line = cmd.apex(o.username);
        started(line);
        try {
          const r = await b().apexRun(o.username, code, confirmed);
          record(r);
          touch(o.username);
          return r;
        } catch (e) {
          if (isSfError(e) && e.kind === 'production') set({ last: null });
          else failed(line, e);
          throw e;
        }
      },

      async tool(o, line, call, quiet) {
        if (!quiet) started(line);
        try {
          const r = await call(b(), o.username);
          const api = /services\/data\/v(\d+\.\d+)/.exec(r.command)?.[1];
          if (api) apiSeen.set(o.target, api);
          if (!quiet) {
            record(r);
            touch(o.username);
          }
          return r;
        } catch (e) {
          // A production check isn't a failure: the page asks, then runs it again.
          if (isSfError(e) && e.kind === 'production') {
            if (!quiet) set({ last: null });
          } else if (!quiet || (isSfError(e) && e.kind === 'notFound')) failed(line, e);
          throw e;
        }
      },

      async track(line, call) {
        started(line);
        try {
          const r = await call(b());
          record(r);
          return r;
        } catch (e) {
          failed(line, e);
          throw e;
        }
      },

      cancelApex() {
        b()
          .apexCancel()
          .catch(() => {});
      },

      async saveFile(name, ext, content) {
        try {
          const file = await b().saveFile(name, ext, content);
          toast(`Saved ${file} in Downloads`);
          return file;
        } catch (e) {
          toast(`Couldn't save: ${errorText(e)}`, 'error');
          return null;
        }
      },

      async savePng(name, data) {
        try {
          const file = await b().savePng(name, data);
          toast(`Saved ${file} in Downloads`);
          return file;
        } catch (e) {
          toast(`Couldn't save: ${errorText(e)}`, 'error');
          return null;
        }
      },

      async saveXlsx(name, sheet, columns, rows) {
        try {
          const file = await b().saveXlsx(name, sheet, columns, rows);
          toast(`Saved ${file} in Downloads`);
          return file;
        } catch (e) {
          toast(`Couldn't save: ${errorText(e)}`, 'error');
          return null;
        }
      },

      revealSaved() {
        b()
          .revealSaved()
          .catch((e) => toast(errorText(e), 'error'));
      },

      openExport(usernames = []) {
        set({ dialog: 'export', pop: null, xp: { ...NEW_EXPORT, usernames } });
      },

      setExport(patch) {
        set((p) => ({ xp: { ...p.xp, ...patch } }));
      },

      async doExport() {
        const st = ref.current;
        const f = st.xp;
        const list = exportable(st.orgs, f.usernames, f.withSignIns);
        const setXp = (patch: Partial<ExportForm>) => set((p) => ({ xp: { ...p.xp, ...patch } }));
        if (!list.length) {
          setXp({ error: 'There are no connections to export here.' });
          return;
        }
        let password: string | null = null;
        if (f.withSignIns) {
          // The same characters typed on a Mac and on Windows give the same password.
          const pw = f.password.normalize('NFC');
          const problem = passwordProblem(pw, f.confirm.normalize('NFC'));
          if (problem) {
            setXp({ error: problem });
            return;
          }
          password = pw;
        }
        setXp({ phase: 'saving', error: null });
        if (password) started(list.length === 1 ? cmd.signIn(list[0].target) : `${cmd.signIn(list[0].target)}   (one per connection)`);
        try {
          const result = await b().connectionsExport(transferName(f.withSignIns, new Date()), list.map(toTransfer), password);
          if (password) set((p) => ({ last: p.last && { ...p.last, running: false, at: now() } }));
          setXp({ phase: 'done', result, password: '', confirm: '' });
        } catch (e) {
          if (password) failed(cmd.signIn(list[0].target), e);
          setXp({ phase: 'form', error: errorText(e) });
        }
      },

      async openImport(file) {
        if (file.size > MAX_FILE) {
          toast('This file is too big to be an sfDesk connections file.', 'error');
          return;
        }
        let content: string;
        try {
          content = await file.text();
        } catch (e) {
          toast(`Couldn't read ${file.name}: ${errorText(e)}`, 'error');
          return;
        }
        set({ dialog: 'import', pop: null, im: { ...NEW_IMPORT, fileName: file.name, content } });
        try {
          const r = await b().connectionsOpen(content, null);
          if (r.locked) set((p) => ({ im: { ...p.im, phase: 'unlock', locked: true } }));
          else set((p) => ({ im: { ...p.im, phase: 'choose', rows: importRows(r.connections, ref.current.orgs) } }));
        } catch (e) {
          set({ dialog: null, im: NEW_IMPORT });
          toast(errorText(e), 'error');
        }
      },

      setImport(patch) {
        set((p) => ({ im: { ...p.im, ...patch } }));
      },

      async unlockImport() {
        const st = ref.current.im;
        const password = st.password.normalize('NFC');
        if (!password || st.phase !== 'unlock') return;
        set((p) => ({ im: { ...p.im, phase: 'unlocking', error: null } }));
        try {
          const r = await b().connectionsOpen(st.content, password);
          set((p) => ({ im: { ...p.im, phase: 'choose', password: '', rows: importRows(r.connections, ref.current.orgs) } }));
        } catch (e) {
          set((p) => ({ im: { ...p.im, phase: 'unlock', error: errorText(e) } }));
        }
      },

      toggleImportRow(username) {
        set((p) => ({ im: { ...p.im, rows: p.im.rows.map((r) => (r.username === username && r.hasSignIn && r.state !== 'added' ? { ...r, pick: !r.pick } : r)) } }));
      },

      async doImport() {
        const rows = ref.current.im.rows.filter((r) => r.pick && r.hasSignIn && r.state !== 'added');
        if (!rows.length || ref.current.im.phase !== 'choose') return;
        const patchRow = (username: string, patch: Partial<ImportRow>) =>
          set((p) => ({ im: { ...p.im, rows: p.im.rows.map((r) => (r.username === username ? { ...r, ...patch } : r)) } }));
        set((p) => ({ im: { ...p.im, phase: 'importing' } }));
        const added: string[] = [];
        for (const r of rows) {
          patchRow(r.username, { state: 'working', error: null });
          const line = cmd.importOne(r.saveAs);
          started(line);
          try {
            record(await b().connectionsImport(r.username, r.saveAs));
            added.push(r.username);
            patchRow(r.username, { state: 'added', pick: false });
          } catch (e) {
            failed(line, e);
            // An expired or revoked sign-in won't work on a second try; the browser can still sign in.
            const stale = /refresh.?token|expired|invalid_grant/i.test(errorText(e));
            patchRow(r.username, { state: 'failed', pick: false, error: stale ? 'The sign-in in the file no longer works. Sign in in the browser instead.' : errorText(e) });
          }
        }
        if (added.length) {
          await loadOrgs(false);
          added.forEach((u) => markStatus(u, 'connected'));
          if (!ref.current.settings.activeUsername) patchSettings({ activeUsername: added[0] });
        }
        set((p) => ({ im: { ...p.im, phase: 'choose' } }));
        const failedCount = rows.length - added.length;
        if (added.length) toast(`Added ${plural(added.length, 'connection', 'connections')}${failedCount ? `. ${failedCount} couldn't be added.` : ''}`, failedCount ? 'error' : 'ok');
      },

      cancelImportSignIn() {
        b()
          .orgLoginCancel()
          .catch(() => {});
      },

      async importSignIn(username, stopWaiting = false) {
        const r = ref.current.im.rows.find((x) => x.username === username);
        if (!r || ref.current.im.phase !== 'choose' || ref.current.im.rows.some((x) => x.state === 'working')) return;
        const patchRow = (patch: Partial<ImportRow>) => set((p) => ({ im: { ...p.im, rows: p.im.rows.map((x) => (x.username === username ? { ...x, ...patch } : x)) } }));
        patchRow({ state: 'working', error: null, stopWaiting: false });
        const line = cmd.login(r.instanceUrl, r.saveAs);
        started(line);
        try {
          const res = await b().orgLoginWeb(r.instanceUrl, r.saveAs, false, stopWaiting);
          record(res);
          patchRow({ state: 'added' });
          const signedIn = String((res.result as { username?: string } | null)?.username ?? '');
          await loadOrgs(false);
          if (signedIn) {
            markStatus(signedIn, 'connected');
            if (!ref.current.settings.activeUsername) patchSettings({ activeUsername: signedIn });
          }
        } catch (e) {
          failed(line, e);
          if (isSfError(e) && e.kind === 'cancelled') patchRow({ state: 'idle' });
          else patchRow({ state: 'failed', error: errorText(e), stopWaiting: canStopSignIn(e) });
        }
      },

      async saveSnippet(draft) {
        const saved = await b().snippetSave(draft);
        set((p) => ({ snippets: withSnippet(p.snippets, saved) }));
        toast(draft.id ? `Updated “${saved.name}”` : `Saved “${saved.name}”`);
        return saved;
      },

      async renameSnippet(id, name) {
        const saved = await b().snippetRename(id, name);
        set((p) => ({ snippets: withSnippet(p.snippets, saved) }));
        return saved;
      },

      async deleteSnippet(id) {
        const gone = ref.current.snippets.find((x) => x.id === id);
        try {
          await b().snippetDelete(id);
          set((p) => ({ snippets: p.snippets.filter((x) => x.id !== id) }));
          if (gone) toast(`Deleted “${gone.name}”`);
        } catch (e) {
          toast(`Couldn’t delete: ${errorText(e)}`, 'error');
        }
      },

      openSnippet(snippet) {
        askPage({ what: 'snippet', view: SNIPPET_KINDS[snippet.kind].view, snippet });
      },

      askPage,

      // Used once at start.
      async boot() {
        be.current = await getBackend();
        setNative(be.current.native);
        const [settings, appVersion] = await Promise.all([b().settingsGet().catch(() => DEFAULT_SETTINGS), b().appVersion().catch(() => '')]);
        // The Store updates its copy itself, so there is nothing to check (and the
        // Updates popover shouldn't sit on "Checking…" when the CLI row opens it).
        const fromStore = b().appFromStore;
        set({ settings, appVersion, fromStore, ...(fromStore ? { appUpd: { state: 'store' as const } } : {}), booted: true, firstRun: 'checking' });
        b()
          .snippetsList()
          .then((snippets) => set({ snippets }))
          .catch(() => {});
        // macOS draws the window buttons after the first paint, so measure once more a moment later.
        const measure = () =>
          b()
            .windowButtons()
            .then((v) => v && set({ buttons: v }))
            .catch(() => {});
        measure();
        setTimeout(measure, 800);
        let info: CliInfo;
        try {
          info = await b().cliInfo();
        } catch (e) {
          set({ firstRun: 'missing', installError: errorText(e), installDetail: errorDetail(e) });
          return;
        }
        set({ cli: info });
        if (!info.found) {
          set({ firstRun: 'missing' });
          return;
        }
        set({ firstRun: null });
        await loadOrgs(true);
        if (ref.current.settings.autoUpdateCheck) autoUpdateCheck();
      },
    } as Actions & { boot(): Promise<void> };
  }, [set]);

  useEffect(() => {
    (act as Actions & { boot(): Promise<void> }).boot();
  }, [act]);

  const value = useMemo(() => ({ s, act, native }), [s, act, native]);
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

/** The status to show right now, including in-flight checks and sign-ins. */
export function liveStatus(s: State, o: Org): { status: Org['status']; label: string } {
  if (s.signing.includes(o.username)) return { status: 'signing', label: STATUS.signing.label };
  if (s.checking.includes(o.username) || (s.refreshing && o.kind !== 'scratch' && o.status !== 'expired')) {
    return { status: 'checking', label: STATUS.checking.label };
  }
  return { status: o.status, label: o.statusLabel };
}

/** The active connection's project folder (set in its details on Connections), if it has one. */
export function useLinkedProject(): string | null {
  const { s } = useStore();
  const u = s.settings.activeUsername;
  return u ? (s.settings.projects[u] ?? null) : null;
}
