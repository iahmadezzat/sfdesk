// A pretend Salesforce CLI for running the UI in a plain browser
// (`npm run dev`, screenshots, design work). Nothing here ships in the app's
// behaviour: the Tauri build talks to the real sf through the Rust core.
//
// URL switches for previews:
//   ?firstrun=1  start with no Salesforce CLI installed
//   ?empty=1     start with no connections
//   ?theme=dark|light|colorful  &accent=grape  &platform=mac|windows
//   ?group=org|type|none  how Connections groups the list
//   ?rail=1      start with the sidebar folded to icons
//   ?npm=blocked  an npm install of the CLI on a network that blocks npm
//   ?checked=1   list connections with their status already checked

import type { Backend } from './backend';
import { mockDescribe, mockObjects, mockPrefixes, mockQuery } from './mock-query';
import { mockDeleteRecords, mockGetRecord, mockUpdateRecord, withEdits, withoutDeleted, type MockEdits } from './mock-records';
import { mockApex, mockGraphql } from './mock-scripts';
import { mockSnippets } from './mock-snippets';
import { classId, COVERED, FAILURES, mockLines, mockLogBody, mockCode, mockLogs, mockSource, mockSpecialUsers, mockUsers, ORG_ONLY, TEST_CLASSES, triggerId, type MockLog } from './mock-devtools';
import { mockHealth } from './mock-health';
import { mockJobs, type MockJobs } from './mock-jobs';
import { mockCoverageShift, mockLicenses, mockLimits, mockOverview, mockPackages, mockWallet } from './mock-orginfo';
import { mockPools, poolSeedOrgs } from './mock-pools';
import { mockSandboxes } from './mock-sandboxes';
import { mockUsersCalls } from './mock-users';
import { MOCK_BACKUP_FOLDER, mockBackupCalls } from './mock-backup';
import { mockOrgCopyCalls } from './mock-orgcopy';
import { mockTerminalCalls } from './mock-terminal';
import { isTerminalStyle, type TerminalStyleKey } from './terminal-styles';
import { runLine } from './analyzer';
import { shellArg } from './shell';
import { mockBuildList, mockBuildReport, mockInstallReport, mockPackageList, mockPromote, mockStartBuild, mockStartInstall, mockVersions } from './mock-packages';
import { MOCK_HOME, MOCK_PROJECT, mockProject, mockRules, mockManyResults, mockRunResults, mockSource as mockAnalyzerSource } from './mock-analyzer';
import { MOCK_CONTACTS, MOCK_PICKED, mockAbort, mockCheck, mockCloseFile, mockFinishExport, mockJob, mockOpenFile, mockResults, mockStartExport, mockStartImport } from './mock-dataio';
import { mockCancelDeploy, mockCancelSeeded, mockCompare, mockCompareClose, mockCompareFile, mockDeployStatus, mockHistory, mockInventory, mockManifestList, mockManifestRead, mockMembers, mockQuickDeploy, mockRetrieve, mockSourceRead, mockSourceSave, mockStartDeploy, mockTestFailuresSince, mockTypes } from './mock-deploy';
import { DAY, linkCommand, openCommand, type RawOrg } from './orgs';
import { oneLine, parseSelect } from './soql';
import type { ImportItem } from './transfer';
import { DEFAULT_SETTINGS, type CliInfo, type Ran, type SfError, type Settings } from './types';
import { isCodeTheme, type CodeThemeKey } from './code-themes';
import { detectPlatform } from '../theme/tokens';

const LATEST_CLI = '2.159.7';
const APP_VERSION = '0.1.0';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** How many times the file picker opened, so it can offer a different file each time. */
let picks = 0;

const params = () => new URLSearchParams(window.location.search);

function day(offset: number): string {
  const d = new Date(Date.now() + offset * DAY);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function ago(days: number): string {
  return new Date(Date.now() - days * DAY).toISOString();
}

interface MockOrg extends RawOrg {
  username: string;
  scratch?: boolean;
  /** What a status check reports. */
  health: string;
}

function seed(): MockOrg[] {
  return [
    { username: 'admin@acme.example', alias: 'acme-prod', orgId: '00D5j00000A1cmEEAR', instanceUrl: 'https://acme.my.salesforce.com', health: 'Connected', isDefaultUsername: true, lastUsed: ago(0.09) },
    { username: 'devhub@acme.example', alias: 'devhub', orgId: '00D5j00000HubAcEAQ', instanceUrl: 'https://acme-hub.my.salesforce.com', health: 'Connected', isDevHub: true, isDefaultDevHubUsername: true, usesJwt: true, lastUsed: ago(1.1) },
    { username: 'admin@acme.example.uat', alias: 'acme-uat', orgId: '00D7a00000UatXYEA2', instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com', isSandbox: true, health: 'Connected', lastUsed: ago(1.3) },
    { username: 'admin@acme.example.dev1', alias: 'acme-dev1', orgId: '00D7a00000Dev1QEAS', instanceUrl: 'https://acme--dev1.sandbox.my.salesforce.com', isSandbox: true, health: 'RefreshTokenAuthError', lastUsed: ago(12) },
    // Made before acme renamed its My Domain, by another user: only acme-prod's SandboxProcess links it.
    { username: 'release@acme.example.full', alias: 'acme-full', orgId: '00D7a00000FullQEA3', instanceUrl: 'https://acmecorp--full.sandbox.my.salesforce.com', isSandbox: true, health: 'Connected', lastUsed: ago(3) },
    { username: 'test-x7ak2lqm@example.com', alias: 'feature-cart', orgId: '00DDn00000Cart1EAB', instanceUrl: 'https://ruby-flow-4821.scratch.my.salesforce.com', scratch: true, status: 'Active', expirationDate: day(2), devHubUsername: 'devhub@acme.example', health: 'Connected', lastUsed: ago(0.13) },
    { username: 'test-p9qd1vzr@example.com', alias: 'feature-login', orgId: '00DDn00000Logn2EAC', instanceUrl: 'https://calm-sea-1180.scratch.my.salesforce.com', scratch: true, status: 'Active', expirationDate: day(-9), devHubUsername: 'devhub@acme.example', health: 'Connected', lastUsed: ago(10) },
    { username: 'test-kd82mwye@example.com', alias: 'pkg-smoke', orgId: '00DDn00000Smok3EAD', instanceUrl: 'https://bold-pine-7713.scratch.my.salesforce.com', scratch: true, status: 'Active', expirationDate: day(-16), devHubUsername: 'devhub@acme.example', health: 'Connected', lastUsed: ago(17) },
    { username: 'me@my-dev-ed.example', alias: 'my-dev-ed', orgId: '00D8d00000DevEdEAA', instanceUrl: 'https://my-dev-ed.develop.my.salesforce.com', health: 'Connected', lastUsed: ago(143) },
    { username: 'learner@playground.example', alias: 'trailhead-pg', orgId: '00D8d00000TrlPgEAB', instanceUrl: 'https://curious-fox-3x9k.trailblaze.my.salesforce.com', health: 'Down (Maintenance)', lastUsed: ago(4) },
    { username: 'demo@partner-demo.example', alias: 'partner-demo', orgId: '00D3k00000PdemEEAQ', instanceUrl: 'https://partner-demo.my.salesforce.com', health: 'Connected', lastUsed: ago(210) },
    ...poolSeedOrgs(day, ago),
  ];
}

/** What the preview finds in a locked connections file, once unlocked with MOCK_PASSWORD. */
const MOCK_PASSWORD = 'correct horse battery';
function lockedSample(): ImportItem[] {
  const c = (username: string, alias: string | null, instanceUrl: string, kind: ImportItem['kind'], hasSignIn = true): ImportItem => ({ username, alias, instanceUrl, kind, hasSignIn });
  return [
    c('admin@acme.example', 'acme-prod', 'https://acme.my.salesforce.com', 'prod'),
    c('admin@acme.example.uat', 'acme-uat', 'https://acme--uat.sandbox.my.salesforce.com', 'sandbox'),
    c('ahmad@globex.example', 'globex-prod', 'https://globex.my.salesforce.com', 'prod'),
    c('ahmad@globex.example.staging', 'globex-staging', 'https://globex--staging.sandbox.my.salesforce.com', 'sandbox'),
    c('hub@globex.example', 'devhub', 'https://globex-hub.my.salesforce.com', 'prod'),
    c('expired@globex.example.qa', 'globex-qa', 'https://globex--qa.sandbox.my.salesforce.com', 'sandbox'),
    c('ci@globex.example', 'globex-ci', 'https://globex.my.salesforce.com', 'prod', false),
  ];
}

function fail(message: string, name = 'Error'): never {
  const e: SfError = { kind: 'command', message, name };
  throw e;
}

/** One of sfDesk's own requests failed: advice to show, and the technical text behind it. */
function failNetwork(message: string, detail: string): never {
  const e: SfError = { kind: 'network', message, name: null, detail };
  throw e;
}

export function mockBackend(): Backend {
  const p = params();
  let cli: CliInfo = p.get('firstrun')
    ? { found: false, path: null, version: null, node: null, npmInstall: false, installer: /Mac/i.test(navigator.userAgent) || p.get('platform') === 'mac' ? 'sf-arm64.pkg' : 'sf-x64.exe' }
    : { found: true, path: '/usr/local/bin/sf', version: '2.157.4', node: '22.23.5', npmInstall: p.get('npm') === 'blocked', installer: 'sf-arm64.pkg' };
  let orgs: MockOrg[] = p.get('empty') ? [] : seed();
  let settings: Settings = {
    ...DEFAULT_SETTINGS,
    // ?active=acme-full starts with that connection active (by alias or username).
    activeUsername: orgs.length ? (orgs.find((o) => o.alias === p.get('active') || o.username === p.get('active'))?.username ?? 'admin@acme.example') : null,
    // Earlier picks, so the picker has recent connections to show.
    recentConnections: ['admin@acme.example.uat', 'test-x7ak2lqm@example.com', 'devhub@acme.example'],
    theme: (p.get('theme') as Settings['theme']) || DEFAULT_SETTINGS.theme,
    accent: (p.get('accent') as Settings['accent']) || DEFAULT_SETTINGS.accent,
    showCommands: p.get('cmds') === '1',
    codeTheme: isCodeTheme(p.get('code')) ? (p.get('code') as CodeThemeKey) : DEFAULT_SETTINGS.codeTheme,
    // ?style=dracula: the terminal's own style.
    terminal: { ...DEFAULT_SETTINGS.terminal, ...(isTerminalStyle(p.get('style')) ? { style: p.get('style') as TerminalStyleKey } : {}) },
    groupBy: (['type', 'org', 'none'] as const).find((g) => g === p.get('group')) ?? DEFAULT_SETTINGS.groupBy,
    sidebarCollapsed: p.get('rail') === '1',
  };
  let appVersion = APP_VERSION;
  let loginCancelled = false;
  // ?port=signin or ?port=app: port 1717 is taken by an earlier sign-in, or by another app.
  let portHeld = p.get('port');
  let importing: ImportItem[] = [];
  let scratchCancelled = false;
  let queryCancelled = false;
  // Records deleted from the Query page, per connection.
  const deletedRecords = new Map<string, Set<string>>();
  const deletedOf = (o: MockOrg) => {
    if (!deletedRecords.has(o.username)) deletedRecords.set(o.username, new Set());
    return deletedRecords.get(o.username) as Set<string>;
  };
  let deleteStopped = false;
  /** Project files added to .forceignore this session. */
  const ignoredFiles = new Set<string>();
  let analyzerInstalled = false;
  let buildChecks = 0;
  let reportChecks = 0;
  let compareStop = false;
  let retrieveStop = false;
  /** Waits like sf would, and stops with "Cancelled." when `stopped` says so. */
  const waitOr = async (ms: number, stopped: () => boolean) => {
    for (let t = 0; t < ms; t += 100) {
      await wait(100);
      if (stopped()) {
        const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
        throw e;
      }
    }
  };
  let analyzerStop = false;
  // Fields changed in the record viewer, per connection.
  const recordEdits = new Map<string, MockEdits>();
  const editsOf = (o: MockOrg) => {
    if (!recordEdits.has(o.username)) recordEdits.set(o.username, new Map());
    return recordEdits.get(o.username) as MockEdits;
  };

  // Debug logs, trace flags and test runs, per connection.
  const logs = new Map<string, MockLog[]>();
  const logsOf = (o: MockOrg) => {
    if (!logs.has(o.username)) logs.set(o.username, mockLogs(o.username));
    return logs.get(o.username) as MockLog[];
  };
  const traces = new Map<string, { id: string; entityId: string; kind: string; name: string; detail: string; start: string; expires: string; level: string }[]>();
  const tracesOf = (o: MockOrg) => {
    if (!traces.has(o.username)) {
      const u = mockUsers(o.username);
      const now = Date.now();
      traces.set(o.username, [
        { id: '7tf5j00000Trc01AAC', entityId: u[1].id, kind: 'user', name: u[1].name, detail: u[1].username, start: new Date(now - 18 * 60_000).toISOString(), expires: new Date(now + 42 * 60_000).toISOString(), level: 'sfDesk_Standard' },
        { id: '7tf5j00000Trc02AAC', entityId: u[4].id, kind: 'user', name: u[4].name, detail: u[4].username, start: new Date(now - 30 * 3_600_000).toISOString(), expires: new Date(now - 6 * 3_600_000).toISOString(), level: 'SFDC_DevConsole' },
      ]);
    }
    return traces.get(o.username) as { id: string; entityId: string; kind: string; name: string; detail: string; start: string; expires: string; level: string }[];
  };
  const runs = new Map<string, { classes: string[]; started: number; aborted: number | null; user: string }>([
    // The two earlier runs the history lists, so they open like real ones.
    ['7075j00000Past1AAA', { classes: TEST_CLASSES.map((c) => c.name), started: Date.now() - 3 * 3_600_000, aborted: null, user: '' }],
    ['7075j00000Past2AAA', { classes: ['AccountRollupBatchTest', 'BillingCalloutTest', 'OpportunityServiceTest'], started: Date.now() - 26 * 3_600_000, aborted: null, user: '' }],
  ]);
  /** Where a pretend run is: each class takes a moment, a few at a time. */
  const runState = (runId: string) => {
    const r = runs.get(runId) ?? fail('That test run isn\u2019t in this org.');
    const elapsed = Date.now() - r.started;
    const queue = r.classes.map((name, i) => {
      const begins = 900 + Math.floor(i / 3) * 1700;
      const ends = begins + 1500 + (i % 3) * 350;
      const stopped = r.aborted !== null && r.aborted < r.started + ends;
      const status = stopped && (r.aborted as number) < r.started + begins ? 'Aborted' : elapsed >= ends && !stopped ? (name === 'BillingCalloutTest' || name === 'OpportunityServiceTest' ? 'Failed' : 'Completed') : stopped ? 'Aborted' : elapsed >= begins ? 'Processing' : 'Queued';
      return { classId: classId(name), class: name, status, detail: status === 'Failed' ? '(1/' + (TEST_CLASSES.find((c) => c.name === name)?.methods.length ?? 1) + ') failed' : '' };
    });
    const results = queue
      .filter((q) => q.status === 'Completed' || q.status === 'Failed')
      .flatMap((q) =>
        (TEST_CLASSES.find((c) => c.name === q.class)?.methods ?? []).map((m, j) => {
          const f = FAILURES[`${q.class}.${m}`];
          return { class: q.class, method: m, outcome: f ? 'Fail' : 'Pass', runTime: 40 + ((q.class.length * 37 + j * 211) % 1900), message: f?.message ?? null, stackTrace: f?.stack ?? null };
        }),
      );
    return { queue, results, run: r };
  };
  // Apex and scheduled jobs, per connection.
  const jobs = new Map<string, MockJobs>();
  const jobsOf = (o: MockOrg) => {
    if (!jobs.has(o.username)) jobs.set(o.username, mockJobs());
    return jobs.get(o.username) as MockJobs;
  };
  const coverageItems = () => [...COVERED, ...ORG_ONLY].map((c) => ({ ...c, id: c.trigger ? triggerId(c.name) : classId(c.name) }));

  const ran = async (command: string, ms: number, result: unknown = null): Promise<Ran> => {
    await wait(ms);
    return { command, ms, result };
  };
  const needCli = () => {
    if (!cli.found) {
      const e: SfError = { kind: 'notFound', message: 'The Salesforce CLI was not found on this computer.', name: null };
      throw e;
    }
  };
  const find = (target: string) => orgs.find((o) => o.alias === target || o.username === target) ?? fail(`No authorization information found for ${target}.`, 'NamedOrgNotFoundError');
  /** Queries need a working sign-in, like the real org would. */
  const signedIn = (target: string) => {
    const o = find(target);
    if (o.scratch && o.expirationDate && o.expirationDate < day(0)) fail(`The org ${target} has expired. Scratch orgs can't be used after they expire.`, 'ScratchOrgExpiredError');
    if (o.health === 'RefreshTokenAuthError') fail('Error authenticating with the refresh token due to: expired access/refresh token', 'RefreshTokenAuthError');
    if (o.health.startsWith('Down')) fail('Unable to connect to the org: the instance is down for maintenance.', 'MaintenanceError');
    return o;
  };
  const touch = (o: MockOrg) => {
    o.lastUsed = new Date().toISOString();
  };
  const pools = mockPools({ orgs: () => orgs, setOrgs: (next) => (orgs = next), find, day, fail });
  const sandboxes = mockSandboxes({ orgs: () => orgs, setOrgs: (next) => (orgs = next), find, fail });
  /** Like the core: the org's own type decides, not the category picked in sfDesk. */
  const productionCheck = async (o: MockOrg, confirmed: string | null, message: string) => {
    const host = String(o.instanceUrl ?? '').toLowerCase();
    const orgId = String(o.orgId ?? '');
    const production = !o.scratch && !o.isSandbox && !/\.(develop|trailblaze)\./.test(host);
    if (production && confirmed !== orgId) {
      await wait(300);
      const e: SfError = {
        kind: 'production',
        message,
        name: null,
        production: { confirm: orgId, orgId, orgName: o.alias === 'partner-demo' ? 'Partner Demo Co' : 'Acme Inc', edition: 'Enterprise Edition' },
      };
      throw e;
    }
  };
  const listResult = (check: boolean) => {
    const strip = ({ health, scratch, ...rest }: MockOrg): RawOrg => ({ ...rest, connectedStatus: check ? health : 'Unknown' });
    const non = orgs.filter((o) => !o.scratch).map(strip);
    const scr = orgs.filter((o) => o.scratch).map((o) => strip(o));
    return { other: [], sandboxes: non.filter((o) => o.isSandbox), nonScratchOrgs: non, devHubs: non.filter((o) => o.isDevHub), scratchOrgs: scr };
  };

  const backupCalls = mockBackupCalls({
    signedIn: (target) => {
      needCli();
      return signedIn(target);
    },
    productionCheck: (o, confirmed, message) => productionCheck(o as MockOrg, confirmed, message),
    ran,
    fail,
  });
  const orgCopyCalls = mockOrgCopyCalls({
    signedIn: (target) => {
      needCli();
      return signedIn(target);
    },
    productionCheck: (o, confirmed, message) => productionCheck(o as MockOrg, confirmed, message),
    fail,
  });
  const { userRecord, userSave, ...userCalls } = mockUsersCalls({
    signedIn: (target) => {
      needCli();
      return signedIn(target);
    },
    productionCheck: (o, confirmed, message) => productionCheck(o as MockOrg, confirmed, message),
    ran,
    fail,
  });

  return {
    native: false,
    // ?store=1: the Microsoft Store copy.
    appFromStore: p.get('store') === '1',
    appVersion: async () => appVersion,
    async appCheckUpdate() {
      await wait(700);
      if (appVersion === '0.2.0') return null;
      return {
        version: '0.2.0',
        async install(onProgress) {
          for (const pct of [10, 35, 60, 85, 100]) {
            await wait(350);
            onProgress(pct);
          }
          appVersion = '0.2.0';
        },
      };
    },
    appRestart: async () => {
      await wait(800);
    },
    setWindowTheme: async () => {},
    openUrl: async (url) => {
      window.open(url, '_blank', 'noopener');
    },

    cliInfo: async () => {
      await wait(500);
      return cli;
    },
    cliRescan: async () => {
      await wait(500);
      return cli;
    },
    async cliLocate(path) {
      await wait(500);
      if (!/(^|[\\/])sf(\.cmd|\.exe)?$/i.test(path.trim())) fail('That file is not the Salesforce CLI. Pick the file named sf (sf.cmd on Windows).');
      cli = { found: true, path: path.trim(), version: '2.157.4', node: '22.23.5', npmInstall: false, installer: cli.installer };
      return cli;
    },
    cliLatest: async () => {
      await wait(600);
      if (p.get('npm') === 'blocked') {
        failNetwork("Couldn't check for a new version. This network may be blocking npm. Try another network, or ask your IT team to allow registry.npmjs.org.", 'io: invalid peer certificate: UnknownIssuer');
      }
      return LATEST_CLI;
    },
    async cliUpdate() {
      needCli();
      const r = await ran('sf update stable', 2600);
      cli = { ...cli, version: LATEST_CLI };
      return r;
    },
    async cliInstall(onStep) {
      // ?firstrun=1&download=blocked: Salesforce's site refuses sfDesk's own download,
      // as a Microsoft Store tester saw. The installer then "arrives" 6 s after the browser opens.
      if (p.get('download') === 'blocked') {
        onStep(0);
        await wait(600);
        setTimeout(() => {
          cli = { found: true, path: 'C:\\Program Files\\sf\\bin\\sf.cmd', version: LATEST_CLI, node: '22.23.5', npmInstall: false, installer: cli.installer };
        }, 6000);
        failNetwork("The download failed. This network may be blocking Salesforce's download site. Try another network, or ask your IT team to allow developer.salesforce.com.", 'http status: 403');
      }
      for (const [step, ms] of [[0, 300], [1, 1400], [2, 1200], [3, 1700]] as const) {
        onStep(step);
        await wait(ms);
      }
      cli = { found: true, path: '/usr/local/bin/sf', version: LATEST_CLI, node: '22.23.5', npmInstall: false, installer: cli.installer };
      onStep(4);
      await wait(300);
      return cli;
    },

    async orgList(check) {
      needCli();
      const cmd = `sf org list --all --json${check ? '' : ' --skip-connection-status'}`;
      return ran(cmd, check ? 1600 : 350, listResult(check || p.get('checked') === '1'));
    },
    async orgDisplay(target) {
      needCli();
      const o = find(target);
      return ran(`sf org display --target-org ${target} --json`, 1100, { username: o.username, alias: o.alias, connectedStatus: o.health, status: o.status });
    },
    async orgOpen(target, page, privateWindow, recordId) {
      needCli();
      const o = find(target);
      const cmd = page === 'record' ? `sf org open --target-org ${target} --path /${recordId ?? fail('Pick a record to open.')}${privateWindow ? ' --private' : ''}` : openCommand(target, page, privateWindow);
      touch(o);
      return ran(`${cmd} --json`, 1200, { orgId: o.orgId, username: o.username });
    },
    async orgCopyLink(target, page) {
      needCli();
      const o = find(target);
      const r = await ran(`${linkCommand(target, page)} --json`, 1200, { orgId: o.orgId, username: o.username, once: true });
      touch(o);
      // A made-up link. The browser may refuse the clipboard this long after the click; the app's core isn't bound by that.
      await navigator.clipboard?.writeText('https://example.my.salesforce.com/secur/frontdoor.jsp?otp=sample').catch(() => {});
      return r;
    },
    async orgLoginWeb(instanceUrl, alias, setDefault, stopWaiting = false) {
      needCli();
      let cmd = `sf org login web --instance-url ${instanceUrl}`;
      if (alias) cmd += ` --alias ${alias}`;
      if (setDefault) cmd += ' --set-default';
      loginCancelled = false;
      if (portHeld === 'signin' && stopWaiting) portHeld = null;
      if (portHeld === 'signin' || portHeld === 'app') {
        await wait(900);
        const signIn = portHeld === 'signin';
        const e: SfError = {
          kind: 'portBusy',
          message: signIn
            ? 'Another Salesforce sign-in is still waiting for the browser (process 4821), so port 1717 is taken. Only one sign-in can wait at a time.'
            : 'Port 1717 is taken by Docker (process 77). Salesforce sign-in needs that port, so quit Docker and try again.',
          name: null,
          portBusy: { port: 1717, holder: signIn ? { pid: 4821, app: 'node', signIn } : { pid: 77, app: 'Docker', signIn } },
        };
        throw e;
      }
      await wait(2600);
      if (loginCancelled) {
        const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
        throw e;
      }
      const sandbox = /test\.salesforce\.com|\.sandbox\./.test(instanceUrl);
      const existing = orgs.find((o) => o.alias === alias && alias);
      if (existing) {
        existing.health = 'Connected';
        touch(existing);
        return ran(`${cmd} --json`, 0, { username: existing.username, orgId: existing.orgId, instanceUrl: existing.instanceUrl });
      }
      const n = Date.now().toString(36).slice(-4);
      const o: MockOrg = {
        username: sandbox ? `you.${n}@acme.example.qa` : `you.${n}@acme.example`,
        alias: alias ?? null,
        orgId: `00D9b00000${n.toUpperCase()}EAA`,
        instanceUrl: sandbox ? 'https://acme--qa.sandbox.my.salesforce.com' : 'https://acme.my.salesforce.com',
        isSandbox: sandbox,
        health: 'Connected',
        lastUsed: new Date().toISOString(),
      };
      if (setDefault) orgs.forEach((x) => (x.isDefaultUsername = false));
      o.isDefaultUsername = setDefault;
      orgs = [o, ...orgs];
      return ran(`${cmd} --json`, 0, { username: o.username, orgId: o.orgId, instanceUrl: o.instanceUrl });
    },
    orgLoginCancel: async () => {
      loginCancelled = true;
    },
    async orgCreateScratch(hub, alias, days, definition, setDefault) {
      needCli();
      const h = find(hub);
      if (!h.isDevHub) fail(`${hub} is not a Dev Hub. Turn on Dev Hub in its Setup first.`, 'NotADevHubError');
      let cmd = `sf org create scratch --target-dev-hub ${hub} --definition-file scratch-def.json --duration-days ${days} --wait 15`;
      if (alias) cmd += ` --alias ${alias}`;
      if (setDefault) cmd += ' --set-default';
      scratchCancelled = false;
      await wait(4200);
      if (scratchCancelled) {
        const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
        throw e;
      }
      const feats = Array.isArray(definition.features) ? (definition.features as string[]) : [];
      if (feats.some((f) => /^fail/i.test(f))) fail(`The feature ${feats.find((f) => /^fail/i.test(f))} isn't available for this edition.`, 'ScratchOrgInfoError');
      const n = Date.now().toString(36).slice(-6);
      const o: MockOrg = {
        username: `test-${n}@example.com`,
        alias: alias ?? null,
        orgId: `00DDn00000${n.toUpperCase().slice(0, 4)}EAZ`,
        instanceUrl: `https://new-${n}.scratch.my.salesforce.com`,
        scratch: true,
        status: 'Active',
        expirationDate: day(days),
        devHubUsername: h.username,
        health: 'Connected',
        lastUsed: new Date().toISOString(),
      };
      if (setDefault) orgs.forEach((x) => (x.isDefaultUsername = false));
      o.isDefaultUsername = setDefault;
      orgs = [...orgs, o];
      return ran(`${cmd} --json`, 0, { username: o.username, orgId: o.orgId });
    },
    orgCreateScratchCancel: async () => {
      scratchCancelled = true;
    },
    async orgLogout(target) {
      needCli();
      const o = find(target);
      orgs = orgs.filter((x) => x !== o);
      return ran(`sf org logout --target-org ${target} --no-prompt --json`, 700);
    },
    async orgDeleteScratch(username) {
      needCli();
      const o = find(username);
      if (!o.scratch) fail(`Unable to find a scratch org with username ${username}.`, 'error.unknownScratch');
      await new Promise((r) => setTimeout(r, 900));
      orgs = orgs.filter((x) => x !== o);
      return ran(`sf org delete scratch --target-org ${username} --no-prompt --json`, 900);
    },
    async aliasSet(alias, username, oldAlias) {
      needCli();
      const o = find(username);
      o.alias = alias;
      return ran(`sf alias set ${alias}=${username} --json${oldAlias ? `  ·  sf alias unset ${oldAlias} --json` : ''}`, 900);
    },
    async configDefault(kind, target) {
      needCli();
      const key = kind === 'org' ? 'target-org' : 'target-dev-hub';
      const flag = kind === 'org' ? 'isDefaultUsername' : 'isDefaultDevHubUsername';
      const o = target ? find(target) : null;
      orgs.forEach((x) => (x[flag] = x === o));
      return ran(target ? `sf config set ${key}=${target} --global --json` : `sf config unset ${key} --global --json`, 600);
    },

    async dataQuery(target, query, tooling, allRows) {
      needCli();
      const o = signedIn(target);
      const q = oneLine(query);
      const cmd = `sf data query --query ${shellArg(q)} --target-org ${target}${tooling ? ' --use-tooling-api' : ''}${allRows ? ' --all-rows' : ''} --json`;
      queryCancelled = false;
      const ms = 500 + Math.round(Math.random() * 700);
      await wait(ms);
      if (queryCancelled) {
        const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
        throw e;
      }
      touch(o);
      return { command: cmd, ms, result: tooling ? mockQuery(q, tooling) : withEdits(withoutDeleted(mockQuery(q, tooling), deletedOf(o)), editsOf(o)) };
    },
    dataQueryCancel: async () => {
      queryCancelled = true;
    },
    async sobjectList(target) {
      needCli();
      signedIn(target);
      return ran(`sf sobject list --sobject all --target-org ${target} --json`, 700, mockObjects());
    },
    async sobjectDescribe(target, name, tooling) {
      needCli();
      signedIn(target);
      const cmd = `sf sobject describe --sobject ${name} --target-org ${target}${tooling ? ' --use-tooling-api' : ''} --json`;
      await wait(450);
      return { command: cmd, ms: 450, result: mockDescribe(name, tooling) };
    },
    async graphqlQuery(target, query) {
      needCli();
      signedIn(target);
      queryCancelled = false;
      const ms = 400 + Math.round(Math.random() * 500);
      await wait(ms);
      if (queryCancelled) {
        const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
        throw e;
      }
      return { command: `sf api request graphql --body query.graphql --target-org ${target} --json`, ms, result: mockGraphql(query) };
    },
    graphqlCancel: async () => {
      queryCancelled = true;
    },
    async apexRun(target, code, confirmed) {
      needCli();
      const o = signedIn(target);
      await productionCheck(o, confirmed, 'This is a production org. Apex runs for real there.');
      queryCancelled = false;
      const ms = 700 + Math.round(Math.random() * 900);
      await wait(ms);
      if (queryCancelled) {
        const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
        throw e;
      }
      touch(o);
      return { command: `sf apex run --file script.apex --target-org ${target} --debug-level DETAIL --json`, ms, result: mockApex(code, o.username) };
    },
    apexCancel: async () => {
      queryCancelled = true;
    },
    async logsList(target, limit) {
      needCli();
      const o = signedIn(target);
      const all = logsOf(o);
      const bytes = all.reduce((n, l) => n + l.size, 0) + 214_000_000;
      return ran(`sf data query --query "SELECT Id, LogUserId, LogUser.Name, Operation, Request, Application, Status, DurationMilliseconds, LogLength, StartTime, Location FROM ApexLog ORDER BY StartTime DESC LIMIT ${limit}" --target-org ${target} --use-tooling-api --json`, 900, {
        logs: all.slice(0, limit),
        total: all.length,
        bytes,
      });
    },
    async logBody(target, id) {
      needCli();
      const o = signedIn(target);
      const l = logsOf(o).find((x) => x.id === id) ?? fail('No log found with that id.');
      return ran(`sf apex get log --log-id ${id} --target-org ${target} --json`, 700, { log: mockLogBody(l) });
    },
    async logsDelete(target, ids) {
      needCli();
      const o = signedIn(target);
      const gone = new Set(ids);
      logs.set(o.username, logsOf(o).filter((l) => !gone.has(l.id)));
      return ran(`sf api request rest "services/data/v68.0/composite/sobjects?ids=${ids.slice(0, 2).join(',')}…" --method DELETE --body @empty.txt --target-org ${target} --json`, 600 + ids.length * 8, { deleted: ids, failed: [] });
    },
    async recordsDelete(target, ids, confirmed, onProgress) {
      needCli();
      const o = signedIn(target);
      await productionCheck(o, confirmed, 'This is a production org. Deleting removes real data there.');
      deleteStopped = false;
      const started = Date.now();
      const result = await mockDeleteRecords(deletedOf(o), ids, onProgress, () => deleteStopped);
      const requests = Math.ceil(ids.length / 200);
      return {
        command: `sf api request rest "services/data/v68.0/composite/sobjects?ids=${ids[0]}${ids.length > 1 ? ',…' : ''}&allOrNone=false" --method DELETE --body @empty.txt --target-org ${target} --json${requests > 1 ? `   (${requests} requests of up to 200 records)` : ''}`,
        ms: Date.now() - started,
        result,
      };
    },
    recordsDeleteStop: async () => {
      deleteStopped = true;
    },
    async recordGet(target, object, id, tooling) {
      needCli();
      const o = signedIn(target);
      const cmd = `sf data get record --sobject ${object} --record-id ${id} --target-org ${target}${tooling ? ' --use-tooling-api' : ''} --json`;
      const ms = 350 + Math.round(Math.random() * 400);
      await wait(ms);
      touch(o);
      // The Users page's people are User records too.
      const user = !tooling && object.toLowerCase() === 'user' ? userRecord(target, id) : null;
      return { command: cmd, ms, result: user ?? mockGetRecord(object, id, tooling, deletedOf(o), editsOf(o)) };
    },
    async recordUpdate(target, object, id, values, lookups, confirmed) {
      needCli();
      const o = signedIn(target);
      await productionCheck(o, confirmed, 'This is a production org. Changes are saved for real there.');
      const ms = 500 + Math.round(Math.random() * 500);
      await wait(ms);
      const result = (object.toLowerCase() === 'user' ? userSave(target, id, values) : null) ?? mockUpdateRecord(object, id, values, lookups, deletedOf(o), editsOf(o));
      touch(o);
      return { command: `sf api request rest services/data/v68.0/sobjects/${object}/${id} --method PATCH --body @record.json --target-org ${target} --json`, ms, result };
    },
    async sobjectPrefixes(target, tooling) {
      needCli();
      signedIn(target);
      return ran(`sf api request rest services/data/v68.0/${tooling ? 'tooling/' : ''}sobjects --method GET --target-org ${target} --json`, 650, mockPrefixes(tooling));
    },
    async traceList(target) {
      needCli();
      const o = signedIn(target);
      return ran(`sf data query --query "SELECT Id, TracedEntityId, LogType, StartDate, ExpirationDate, DebugLevelId FROM TraceFlag WHERE LogType IN ('USER_DEBUG', 'CLASS_TRACING') ORDER BY ExpirationDate DESC" --target-org ${target} --use-tooling-api --json`, 600, tracesOf(o));
    },
    async traceStart(target, entityId, minutes, level) {
      needCli();
      const o = signedIn(target);
      const code = /^01[pq]/.test(entityId);
      const user = mockUsers(o.username).find((x) => x.id === entityId);
      const special = mockSpecialUsers(o.username).find((x) => x.id === entityId);
      const found = code ? [...mockCode('class', ''), ...mockCode('trigger', '')].find((c) => c.id === entityId) : null;
      const entity = user
        ? { kind: special?.kind ?? 'user', name: user.name, detail: user.username }
        : special
          ? { kind: special.kind, name: special.name, detail: special.username }
          : found
            ? { kind: entityId.startsWith('01q') ? 'trigger' : 'class', name: found.name, detail: found.namespace || found.object }
            : fail('That isn\u2019t in this org.');
      const list = tracesOf(o);
      const now = Date.now();
      const name = level === 'debug' ? 'sfDesk_DebugOnly' : level === 'finest' ? 'sfDesk_Everything' : 'sfDesk_Standard';
      const existing = list.find((f) => f.entityId === entityId);
      const flag = { id: existing?.id ?? `7tf5j00000Trc${String(list.length + 1).padStart(2, '0')}AAC`, entityId, ...entity, start: new Date(now).toISOString(), expires: new Date(now + minutes * 60_000).toISOString(), level: name };
      traces.set(o.username, [flag, ...list.filter((f) => f.entityId !== entityId)]);
      return ran(`sf data ${existing ? 'update' : 'create'} record --sobject TraceFlag --values "…" --use-tooling-api --target-org ${target} --json`, 1100, { id: flag.id, expires: flag.expires });
    },
    async traceStop(target, id) {
      needCli();
      const o = signedIn(target);
      traces.set(o.username, tracesOf(o).filter((f) => f.id !== id));
      return ran(`sf data delete record --sobject TraceFlag --record-id ${id} --use-tooling-api --target-org ${target} --json`, 600, { id, success: true });
    },
    async usersFind(target, search) {
      needCli();
      const o = signedIn(target);
      const q = search.trim().toLowerCase();
      const list = mockUsers(o.username).filter((u) => !q || u.name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q));
      return ran(`sf data query --query "SELECT Id, Name, Username, Profile.Name, LastLoginDate FROM User WHERE IsActive = true …" --target-org ${target} --json`, 450, list);
    },
    async traceSpecial(target) {
      needCli();
      const o = signedIn(target);
      return ran(`sf data query --query "SELECT Id, Name, Username, UserType, Alias FROM User WHERE UserType IN ('AutomatedProcess', 'CloudIntegrationUser') …" --target-org ${target} --json`, 500, o.username.includes('dev') ? mockSpecialUsers(o.username).slice(0, 1) : mockSpecialUsers(o.username));
    },
    async codeFind(target, kind, search) {
      needCli();
      signedIn(target);
      return ran(`sf data query --query "SELECT Id, Name, NamespacePrefix FROM ${kind === 'class' ? 'ApexClass' : 'ApexTrigger'} …" --target-org ${target} --json`, 450, mockCode(kind, search));
    },
    async testClasses(target) {
      needCli();
      signedIn(target);
      return ran(`sf data query --query "SELECT Id, Name, Body FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name" --target-org ${target} --use-tooling-api --json`, 1400, {
        classes: TEST_CLASSES.map((c) => ({ id: classId(c.name), name: c.name, methods: c.methods.length })),
        allClasses: 61,
      });
    },
    async testRun(target, classes, all) {
      needCli();
      const o = signedIn(target);
      const names = all ? TEST_CLASSES.map((c) => c.name) : classes;
      if (!names.length) fail('Pick the test classes to run.');
      const runId = `7075j00000Run${String(runs.size + 1).padStart(2, '0')}AAA`.slice(0, 18);
      runs.set(runId, { classes: names, started: Date.now(), aborted: null, user: o.username });
      return ran(`sf apex run test --target-org ${target} --test-level ${all ? 'RunLocalTests' : `RunSpecifiedTests ${names.map((n) => `--class-names ${n}`).join(' ')}`} --code-coverage --json`, 1200, { testRunId: runId });
    },
    async testProgress(target, runId) {
      needCli();
      signedIn(target);
      const { queue, results } = runState(runId);
      return ran(`sf data query --query "SELECT Id, ApexClassId, ApexClass.Name, Status, ExtendedStatus FROM ApexTestQueueItem WHERE ParentJobId = '${runId}'" --target-org ${target} --json`, 500, { queue, results });
    },
    async testResult(target, runId) {
      needCli();
      signedIn(target);
      const { queue, results, run } = runState(runId);
      const ran_ = new Set(queue.filter((q) => q.status !== 'Aborted').map((q) => q.class.replace(/Test$/, '')));
      const coverage = COVERED.filter((c) => [...ran_].some((r) => c.name.startsWith(r) || r.startsWith(c.name.replace(/Controller$|Handler$/, '')))).map((c) => {
        const cid = c.trigger ? triggerId(c.name) : classId(c.name);
        const lines = mockLines(mockSource(c.name, !!c.trigger), c.pct);
        const map: Record<string, number> = {};
        lines.covered.forEach((n) => (map[n] = 1));
        lines.uncovered.forEach((n) => (map[n] = 0));
        const total = lines.covered.length + lines.uncovered.length;
        return { id: cid, name: c.name, totalLines: total, totalCovered: lines.covered.length, coveredPercent: Math.floor((lines.covered.length / total) * 100), lines: map };
      });
      const failing = results.filter((r) => r.outcome === 'Fail').length;
      const totalLines = coverage.reduce((n, c) => n + c.totalLines, 0);
      const coveredLines = coverage.reduce((n, c) => n + c.totalCovered, 0);
      const exec = results.reduce((n, r) => n + r.runTime, 0);
      return ran(`sf apex get test --test-run-id ${runId} --code-coverage --target-org ${target} --json`, 1500, {
        summary: {
          outcome: failing ? 'Failed' : 'Passed',
          testsRan: results.length,
          passing: results.length - failing,
          failing,
          skipped: 0,
          passRate: `${results.length ? Math.round(((results.length - failing) / results.length) * 100) : 0}%`,
          failRate: `${results.length ? Math.round((failing / results.length) * 100) : 0}%`,
          testStartTime: new Date(run.started).toISOString(),
          testExecutionTime: `${exec} ms`,
          testTotalTime: `${exec + 4100} ms`,
          commandTime: '812 ms',
          orgWideCoverage: '78%',
          testRunCoverage: `${totalLines ? Math.round((coveredLines / totalLines) * 100) : 0}%`,
          testRunId: runId,
          username: run.user,
        },
        tests: results,
        coverage,
      });
    },
    async testAbort(target, runId) {
      needCli();
      signedIn(target);
      const r = runs.get(runId) ?? fail('That test run isn\u2019t in this org.');
      r.aborted = Date.now();
      return ran(`sf apex run --file stop-test-run.apex --target-org ${target} --json`, 900, { success: true, compiled: true });
    },
    async testRuns(target) {
      needCli();
      const o = signedIn(target);
      const now = Date.now();
      const past = [
        { id: '7075j00000Past1AAA', start: new Date(now - 3 * 3_600_000).toISOString(), end: new Date(now - 3 * 3_600_000 + 412_000).toISOString(), status: 'Completed', classes: 12, classesDone: 12, methods: 38, methodsDone: 38, failed: 0, testTime: 41_200, allTests: true, user: 'Alex Morgan' },
        { id: '7075j00000Past2AAA', start: new Date(now - 26 * 3_600_000).toISOString(), end: new Date(now - 26 * 3_600_000 + 96_000).toISOString(), status: 'Completed', classes: 3, classesDone: 3, methods: 11, methodsDone: 11, failed: 2, testTime: 9_800, allTests: false, user: 'Maya Chen' },
      ];
      const mine = [...runs.entries()].filter(([, r]) => r.user === o.username).map(([rid, r]) => {
        const st = runState(rid);
        const done = st.queue.every((q) => ['Completed', 'Failed', 'Aborted'].includes(q.status));
        return { id: rid, start: new Date(r.started).toISOString(), end: done ? new Date().toISOString() : null, status: done ? (r.aborted ? 'Aborted' : 'Completed') : 'Processing', classes: r.classes.length, classesDone: st.queue.filter((q) => ['Completed', 'Failed', 'Aborted'].includes(q.status)).length, methods: st.results.length, methodsDone: st.results.length, failed: st.results.filter((x) => x.outcome === 'Fail').length, testTime: null, allTests: r.classes.length === TEST_CLASSES.length, user: 'Alex Morgan' };
      });
      return ran(`sf data query --query "SELECT AsyncApexJobId, StartTime, … FROM ApexTestRunResult ORDER BY StartTime DESC LIMIT 25" --target-org ${target} --json`, 700, [...mine.reverse(), ...past]);
    },
    async coverageList(target) {
      needCli();
      const o = signedIn(target);
      const shifted = mockCoverageShift<ReturnType<typeof coverageItems>[number]>(o, coverageItems(), (name, pct) => ({ name, pct, total: 0, id: classId(name) }));
      return ran(`sf data query --query "SELECT ApexClassOrTriggerId, ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate" --target-org ${target} --use-tooling-api --json`, 1100, {
        orgWide: shifted.orgWide,
        items: shifted.items.map((c) => {
          const lines = mockLines(mockSource(c.name, !!c.trigger), c.pct);
          return { id: c.id, name: c.name, trigger: !!c.trigger, covered: lines.covered.length, uncovered: lines.uncovered.length };
        }),
      });
    },
    async coverageDetail(target, cid) {
      needCli();
      signedIn(target);
      const c = coverageItems().find((x) => x.id === cid) ?? fail('That class isn\u2019t in the org any more.');
      const body = mockSource(c.name, !!c.trigger);
      const lines = mockLines(body, c.pct);
      return ran(`sf data query --query "SELECT Coverage FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId = '${cid}'" --target-org ${target} --use-tooling-api --json`, 800, { name: c.name, body, ...lines });
    },
    async jobsList(target) {
      needCli();
      const o = signedIn(target);
      return ran(
        `sf data query --query "SELECT Id, ApexClassId, ApexClass.Name, … FROM AsyncApexJob WHERE JobType IN ('BatchApex', 'Queueable', 'Future') AND Status IN ('Completed', 'Failed', 'Aborted') ORDER BY CreatedDate DESC LIMIT 500" --target-org ${target} --json`,
        1100,
        jobsOf(o).list(),
      );
    },
    async jobsAbort(target, ids, confirmed) {
      needCli();
      const o = signedIn(target);
      await productionCheck(o, confirmed, 'This org is production. Confirm to stop jobs there.');
      return ran(`sf apex run --file abort-jobs.apex --target-org ${target} --json`, 1400, jobsOf(o).abort(ids));
    },
    async orgOverview(target) {
      needCli();
      const o = signedIn(target);
      return ran(`sf data query --query "SELECT Id, Name, OrganizationType, InstanceName, IsSandbox, … FROM Organization" --target-org ${target} --json`, 900, mockOverview(o));
    },
    async orgSandboxes(target) {
      needCli();
      const o = signedIn(target);
      // What acme's production org lists in SandboxProcess.
      const mine = o.username === 'admin@acme.example' ? orgs.filter((x) => x.isSandbox && /acme/.test(String(x.instanceUrl))) : [];
      const records = mine.map((x) => ({ SandboxName: x.username.split('.').pop(), SandboxOrganization: String(x.orgId).slice(0, 15), Status: 'Completed' }));
      return ran(`sf data query --query "SELECT SandboxName, SandboxOrganization, Status FROM SandboxProcess ORDER BY CreatedDate DESC LIMIT 2000" --target-org ${target} --use-tooling-api --json`, 800, { records });
    },
    async orgLimits(target) {
      needCli();
      const o = signedIn(target);
      return ran(`sf org list limits --target-org ${target} --json`, 1200, pools.limits(o.username, mockLimits(o)));
    },
    async orgLicenses(target) {
      needCli();
      const o = signedIn(target);
      return ran(`sf data query --query "SELECT Id, Name, Status, TotalLicenses, UsedLicenses FROM UserLicense ORDER BY Name" --target-org ${target} --json`, 1000, mockLicenses(o));
    },
    async orgPackages(target) {
      needCli();
      const o = signedIn(target);
      return ran(`sf package installed list --target-org ${target} --json`, 1300, mockPackages(o));
    },
    async orgWallet(target) {
      needCli();
      const o = signedIn(target);
      return ran(`sf api request rest services/data/v68.0/actions/standard/computeConsumption --method POST --body @inputs.json --target-org ${target} --json`, 1400, mockWallet(o));
    },
    async orgHealth(target) {
      needCli();
      const o = signedIn(target);
      return ran(`sf data query --query "SELECT Score, CustomBaselineId FROM SecurityHealthCheck" --target-org ${target} --use-tooling-api --json`, 2200, mockHealth(o));
    },
    async saveFile(name, ext, content) {
      // The preview downloads the file the way a browser does.
      const file = `${name.replace(/[^A-Za-z0-9 ._-]/g, '-').slice(0, 80) || 'sfdesk'}.${ext}`;
      const type = ext === 'csv' ? 'text/csv' : ext === 'json' ? 'application/json' : ext === 'svg' ? 'image/svg+xml' : 'text/plain';
      const url = URL.createObjectURL(new Blob([content], { type }));
      const a = document.createElement('a');
      a.href = url;
      a.download = file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return file;
    },
    async savePng(name, data) {
      const file = `${name.replace(/[^A-Za-z0-9 ._-]/g, '-').slice(0, 80) || 'sfdesk'}.png`;
      const a = document.createElement('a');
      a.href = `data:image/png;base64,${data}`;
      a.download = file;
      a.click();
      return file;
    },
    // The preview can't write workbooks; the app does that in its Rust core.
    saveXlsx: async (name) => `${name.replace(/[^A-Za-z0-9 ._-]/g, '-').slice(0, 80) || 'sfdesk'}.xlsx`,
    revealSaved: async () => {},
    windowButtons: async () => null,

    async connectionsExport(name, connections, password) {
      await wait(password ? 1800 : 300);
      const jwt = new Set(orgs.filter((o) => o.usesJwt).map((o) => o.username));
      const withoutSignIn = password ? connections.filter((c) => jwt.has(c.username)).map((c) => c.username) : [];
      return { file: `${name.replace(/[^A-Za-z0-9 ._-]/g, '-').slice(0, 80) || 'sfdesk'}.json`, withoutSignIn, leftOut: [] };
    },
    async connectionsOpen(content, password) {
      await wait(password ? 900 : 150);
      let file: { format?: string; version?: number; connections?: ImportItem[]; locked?: unknown };
      try {
        file = JSON.parse(content);
      } catch {
        return fail("This isn't an sfDesk connections file.");
      }
      if (file.format !== 'sfdesk-connections' || !(file.connections || file.locked)) fail("This isn't an sfDesk connections file.");
      if (file.locked) {
        if (password === null) return { locked: true, connections: [] };
        if (password !== MOCK_PASSWORD) fail("That password doesn't open this file.");
        importing = lockedSample();
      } else {
        importing = (file.connections ?? []).map((c) => ({ ...c, hasSignIn: false }));
      }
      return { locked: false, connections: importing };
    },
    async connectionsImport(username, alias) {
      needCli();
      const it = importing.find((c) => c.username === username && c.hasSignIn) ?? fail('This connection has no sign-in in the file. Sign in to it in the browser.');
      const cmd = `sf org login sfdx-url --sfdx-url-file sign-in.txt${alias ? ` --alias ${alias}` : ''} --json`;
      await wait(1100);
      if (username.startsWith('expired@')) fail('Error authenticating with the refresh token due to: expired access/refresh token', 'RefreshTokenAuthError');
      const existing = orgs.find((o) => o.username === username);
      if (existing) {
        existing.health = 'Connected';
        return ran(cmd, 0, { username, orgId: existing.orgId, instanceUrl: existing.instanceUrl });
      }
      const o: MockOrg = {
        username,
        alias: alias ?? null,
        orgId: `00D9b00000${Math.random().toString(36).slice(2, 6).toUpperCase()}EAA`,
        instanceUrl: it.instanceUrl,
        isSandbox: it.kind === 'sandbox',
        health: 'Connected',
        lastUsed: new Date().toISOString(),
      };
      orgs = [o, ...orgs];
      return ran(cmd, 0, { username, orgId: o.orgId, instanceUrl: o.instanceUrl });
    },
    connectionsClose: async () => {
      importing = [];
    },

    settingsGet: async () => settings,
    async settingsSet(s) {
      settings = { ...s, sfPath: settings.sfPath };
      return settings;
    },

    ...mockSnippets(),
    ...pools.calls,
    ...sandboxes,
    ...userCalls,
    ...backupCalls,
    ...orgCopyCalls,
    ...mockTerminalCalls(MOCK_HOME, detectPlatform() === 'windows'),

    homeDir: async () => MOCK_HOME,
    async pickFolder(title) {
      await wait(300);
      return /backup/i.test(title) ? MOCK_BACKUP_FOLDER : MOCK_PROJECT;
    },
    onFileDrop: async () => () => {},
    async projectInspect(path) {
      await wait(250);
      if (!path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(path)) fail('Enter the full path of your project folder, like /Users/you/my-project.');
      if (/missing|nope/i.test(path)) fail("That folder doesn't exist.");
      return mockProject(path);
    },
    async analyzerTools() {
      await wait(400);
      const p = params().get('analyzer');
      return { plugin: p === 'missing' && !analyzerInstalled ? null : '5.16.0', java: p === 'nojava' ? null : '21.0.2', python: p === 'nojava' ? '3.9.6' : '3.12.1' };
    },
    async analyzerInstall() {
      await wait(2200);
      analyzerInstalled = true;
      return { command: 'sf plugins install @salesforce/plugin-code-analyzer', ms: 2200, result: null };
    },
    async analyzerRun(input) {
      needCli();
      analyzerStop = false;
      const engines = new Set(input.selectors.map((x) => x.split(':')[0]));
      const command = runLine(input);
      for (let i = 0; i < 12; i++) {
        await wait(250);
        if (analyzerStop) {
          const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
          throw e;
        }
      }
      if (input.selectors.some((x) => /Nope/.test(x))) fail("Rule selector 'Nope' didn't match any rules.");
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '');
      const name = input.workspace.split(/[\\/]/).filter(Boolean).pop();
      return { command, ms: 3000, result: { results: params().get('analyzer') === 'many' ? mockManyResults(mockRunResults(engines, input.includeFixes, input.includeSuggestions)) : mockRunResults(engines, input.includeFixes, input.includeSuggestions), reports: input.reports.map((r) => `Code Analyzer ${name} ${stamp}.${r}`), workspace: input.workspace, skipped: params().get('analyzer') === 'skipped' ? [{ path: 'output/import-regression/fixtures/stale-link.json', why: 'missing' }] : [] } };
    },
    analyzerCancel: async () => {
      analyzerStop = true;
    },
    async analyzerRules(workspace) {
      await wait(900);
      return { command: `cd ${workspace} && sf code-analyzer rules --workspace . --rule-selector all --output-file rules.json`, ms: 900, result: mockRules() };
    },
    analyzerRulesCancel: async () => {},
    async analyzerSource(_workspace, file, from, to) {
      await wait(120);
      return mockAnalyzerSource(file, from, to);
    },
    analyzerOpenFile: async () => {},
    analyzerOpenReport: async () => {},

    async packageList(hub) {
      const h = find(hub);
      await wait(600);
      if (!h.isDevHub) fail(`${hub} is not a Dev Hub.`, 'NotADevHubError');
      return { command: `sf package list --target-dev-hub ${hub} --verbose --json`, ms: 600, result: h.username === 'devhub@acme.example' ? mockPackageList() : [] };
    },
    async packageVersions(hub, packageId) {
      await wait(700);
      return { command: `sf package version list --target-dev-hub ${hub} --packages ${packageId} --verbose --json`, ms: 700, result: mockVersions(packageId) };
    },
    async packageBuilds(hub) {
      await wait(300);
      // ?builds=flaky: every other check fails, like a connection dropping for a moment.
      if (params().get('builds') === 'flaky' && ++buildChecks % 2 === 0) fail('Socket closed before the connection was established');
      return { command: `sf package version create list --target-dev-hub ${hub} --created-last-days 7 --json`, ms: 300, result: find(hub).username === 'devhub@acme.example' ? mockBuildList() : [] };
    },
    async packageBuildReport(hub, id) {
      await wait(250);
      // ?builds=flaky: the first try of each pair fails too.
      if (params().get('builds') === 'flaky' && ++reportChecks % 2 === 1) fail('Socket closed before the connection was established');
      return { command: `sf package version create report --package-create-request-id ${id} --target-dev-hub ${hub} --json`, ms: 250, result: mockBuildReport(id) };
    },
    async packageBuild(input) {
      await wait(1200);
      if (input.skipValidation && input.codeCoverage) fail('Code coverage needs validation. Turn one of them off.');
      const flags = [input.key ? '--installation-key <installation key>' : '--installation-key-bypass', input.versionNumber && `--version-number ${input.versionNumber}`, input.tag && `--tag ${input.tag}`, input.codeCoverage && '--code-coverage', input.skipValidation && '--skip-validation', input.asyncValidation && '--async-validation'].filter(Boolean).join(' ');
      return {
        command: `cd ${input.project} && sf package version create --package ${input.packageId} ${flags} --target-dev-hub ${input.hub} --wait 0 --json`,
        ms: 1200,
        result: mockStartBuild(input.packageId, input.versionNumber, { tag: input.tag, branch: input.branch, coverage: input.codeCoverage, skip: input.skipValidation, name: input.versionName, description: input.versionDescription }),
      };
    },
    async packagePromote(hub, versionId) {
      await wait(1500);
      if (!mockPromote(versionId)) fail('No package version found with that ID.');
      return { command: `sf package version promote --package ${versionId} --target-dev-hub ${hub} --no-prompt --json`, ms: 1500, result: { id: versionId, success: true } };
    },
    async packageCreate(input) {
      await wait(1400);
      return { command: `cd ${input.project} && sf package create --name "${input.name}" --package-type ${input.kind} --path ${input.path} --target-dev-hub ${input.hub} --json`, ms: 1400, result: { Id: '0Ho5j000000CaZzCAK' } };
    },
    async packageInstall(input) {
      const o = find(input.target);
      await productionCheck(o, input.confirmed, 'This is a production org. Installing changes it for everyone.');
      await wait(1500);
      return { command: `sf package install --package ${input.version} --target-org ${input.target} --security-type ${input.security} --upgrade-type ${input.upgrade} --apex-compile ${input.compile} --wait 0 --no-prompt --json`, ms: 1500, result: mockStartInstall(input.version) };
    },
    async packageInstallReport(target, id) {
      await wait(400);
      return { command: `sf package install report --request-id ${id} --target-org ${target} --json`, ms: 400, result: mockInstallReport(id) };
    },
    async packageProject(project) {
      await wait(150);
      const p = mockProject(project).sfdx!;
      return { packageDirectories: p.packageDirectories, packageAliases: p.packageAliases };
    },

    async dataFilePick() {
      await wait(300);
      // The sample workbook, then the bigger CSV file, in turn.
      return picks++ % 2 ? MOCK_CONTACTS : MOCK_PICKED;
    },
    async dataFileOpen(path) {
      await wait(350);
      return mockOpenFile(path);
    },
    async dataFileClose() {
      mockCloseFile();
    },
    async dataImportCheck(plan) {
      await wait(180);
      return mockCheck(plan);
    },
    async dataImportStart(target, check, confirmed) {
      const o = find(target);
      await productionCheck(o, confirmed, 'This is a production org. Loading changes real data there.');
      await wait(1200);
      const started = mockStartImport(check);
      const job = mockJob(started.jobId);
      const cmd = job.operation === 'insert' ? 'import' : job.operation === 'hardDelete' ? 'delete' : job.operation;
      return { command: `sf data ${cmd} bulk --file records.csv --sobject ${job.object} --wait 0 --line-ending LF --target-org ${target} --json`, ms: 1200, result: started };
    },
    async dataJob(target, id, query) {
      await wait(250);
      return { command: `sf api request rest services/data/v68.0/jobs/${query ? 'query' : 'ingest'}/${id} --target-org ${target} --json`, ms: 250, result: mockJob(id) };
    },
    async dataJobAbort(target, id, query) {
      await wait(400);
      return { command: `sf api request rest services/data/v68.0/jobs/${query ? 'query' : 'ingest'}/${id} --method PATCH --body @abort.json --target-org ${target} --json`, ms: 400, result: mockAbort(id) };
    },
    async dataImportResults(target, id) {
      await wait(700);
      return { command: `sf data bulk results --job-id ${id} --target-org ${target} --json`, ms: 700, result: mockResults(id) };
    },
    async dataResultsSave(_which, format, name) {
      await wait(250);
      return `${name}.${format}`;
    },
    async dataExportStart(input) {
      await wait(900);
      const object = parseSelect(input.query)?.object ?? 'Account';
      const ext = input.format;
      const jobId = mockStartExport(object, input.name, ext);
      return { command: `sf data export bulk --query-file export.soql --output-file "${input.name}.${ext === 'json' ? 'json' : 'csv'}" --result-format ${ext === 'json' ? 'json' : 'csv'} --wait 0${input.allRows ? ' --all-rows' : ''} --target-org ${input.target} --json`, ms: 900, result: { jobId } };
    },
    async dataExportFinish(id) {
      await wait(1100);
      return { command: `sf data export resume --job-id ${id} --json`, ms: 1100, result: mockFinishExport(id) };
    },

    async deployInventory(project) {
      needCli();
      // A project with a file in the wrong folder, as sf reports it.
      const stray = `${project}/force-app/main/default/objectTranslations/AccountName__c.fieldTranslation-meta.xml`;
      if (/broken/i.test(project) && !ignoredFiles.has(stray)) {
        await wait(700);
        fail(`Unexpected child metadata [${stray}] found for parent type [CustomObjectTranslation]`, 'TypeInferenceError');
      }
      return ran(`cd ${project} && sf project generate manifest --source-dir force-app --source-dir utils --output-dir "<temporary folder>" --name inventory.xml --json`, 900, mockInventory());
    },
    async deploySourceRead(_project, kind, name) {
      await wait(200);
      return mockSourceRead(kind, name) ?? fail(`${name} isn't in the project. Retrieve it first to edit it here.`);
    },
    async deploySourceSave(_project, file, text, base) {
      await wait(250);
      return mockSourceSave(file, text, base) ?? fail('That isn’t an Apex class or trigger in the project.');
    },
    async deployIgnoreFile(project, file) {
      await wait(150);
      const full = file.startsWith('/') ? file : `${project}/${file}`;
      const added = !ignoredFiles.has(full);
      ignoredFiles.add(full);
      return { added, line: full.slice(project.length + 1) };
    },
    async manifestList() {
      await wait(120);
      return mockManifestList();
    },
    async manifestRead(_project, file) {
      await wait(150);
      return mockManifestRead(file);
    },
    async manifestSave(_project, file, items, _version, replace) {
      await wait(200);
      if (!items.length) fail('Pick at least one item.');
      if (!replace && mockManifestList().includes(file)) return { saved: false, exists: true };
      return { saved: true, exists: false, path: file };
    },
    async metadataTypes(target) {
      signedIn(target);
      return ran(`sf org list metadata-types --target-org ${target} --json`, 800, mockTypes());
    },
    async metadataMembers(target, type) {
      const o = signedIn(target);
      return ran(`sf org list metadata --metadata-type ${type} --target-org ${target} --json`, 450, mockMembers(o.username, type));
    },
    async deployCompare(input) {
      const o = signedIn(input.target);
      compareStop = false;
      await waitOr(2400, () => compareStop);
      const lines = [
        `cd ${input.project}`,
        `sf project retrieve start --manifest package.xml --target-metadata-dir org-copy --unzip --target-org ${input.target} --json`,
        'sf project convert mdapi --root-dir org-copy --output-dir org-source --json',
        ...(input.direction === 'deploy' ? [`sf project deploy preview --manifest package.xml --target-org ${input.target}${input.tracks ? '' : ' --ignore-conflicts'} --json`] : []),
      ];
      touch(o);
      return { command: lines.join(' && '), ms: 2400, result: mockCompare(o.username, input.items, input.direction) };
    },
    deployCompareCancel: async () => {
      compareStop = true;
    },
    deployCompareClose: async () => {
      mockCompareClose();
    },
    async deployCompareFile(id, index) {
      await wait(80);
      return mockCompareFile(id, index);
    },
    async deployStart(input) {
      const o = signedIn(input.target);
      if (!input.checkOnly) await productionCheck(o, input.confirmed, 'This is a production org. Deploying changes it for everyone.');
      if (input.testLevel === 'RunSpecifiedTests' && !input.tests.length) fail('Name at least one test class to run.');
      await wait(900);
      const flags = [input.testLevel && `--test-level ${input.testLevel}`, ...input.tests.map((t) => `--tests ${t}`), input.checkOnly && '--dry-run', input.ignoreWarnings && '--ignore-warnings', input.ignoreConflicts && '--ignore-conflicts'].filter(Boolean).join(' ');
      touch(o);
      return { command: `cd ${input.project} && sf project deploy start --manifest package.xml --target-org ${input.target}${flags ? ` ${flags}` : ''} --async --json`, ms: 900, result: mockStartDeploy(o.username, 'Alex Morgan', input.items, input.checkOnly, input.testLevel, input.tests) };
    },
    async deployStatus(target, id, details) {
      const o = find(target);
      await wait(details ? 450 : 200);
      return { command: `sf api request rest services/data/v68.0/metadata/deployRequest/${id}${details ? '?includeDetails=true' : ''} --target-org ${target} --json`, ms: 200, result: mockDeployStatus(o.username, id, details) };
    },
    async deployTestFailures(target, since) {
      const o = find(target);
      await wait(350);
      return {
        command: `sf data query --query "SELECT ApexClassId, ApexClass.Name, MethodName, Message, StackTrace, RunTime FROM ApexTestResult WHERE AsyncApexJobId = null AND ApexTestRunResultId = null AND Outcome IN ('Fail', 'CompileFail') AND TestTimestamp >= … ORDER BY TestTimestamp LIMIT 500" --target-org ${target} --json`,
        ms: 350,
        result: mockTestFailuresSince(o.username, since),
      };
    },
    async deployCancel(target, id) {
      const o = find(target);
      await wait(400);
      mockCancelDeploy(id);
      mockCancelSeeded(o.username, id);
      return { command: `sf api request rest services/data/v68.0/metadata/deployRequest/${id} --method PATCH --body @cancel.json --target-org ${target} --json`, ms: 400, result: mockDeployStatus(o.username, id, false) };
    },
    async deployQuick(target, id, confirmed) {
      const o = signedIn(target);
      await productionCheck(o, confirmed, 'This is a production org. Deploying changes it for everyone.');
      await wait(700);
      return { command: `sf project deploy quick --job-id ${id} --target-org ${target} --async --json`, ms: 700, result: mockQuickDeploy(o.username, 'Alex Morgan', id) };
    },
    async deployHistory(target) {
      const o = signedIn(target);
      return ran(
        `sf data query --query "SELECT Id, Status, Type, ChangeSetName, CheckOnly, … FROM DeployRequest ORDER BY CreatedDate DESC LIMIT 200" --target-org ${target} --use-tooling-api --json`,
        700,
        mockHistory(o.username),
      );
    },
    async retrieveStart(input) {
      const o = signedIn(input.target);
      retrieveStop = false;
      await waitOr(2200, () => retrieveStop);
      touch(o);
      return { command: `cd ${input.project} && sf project retrieve start --manifest package.xml --target-org ${input.target}${input.ignoreConflicts ? ' --ignore-conflicts' : ''} --wait 30 --json`, ms: 2200, result: mockRetrieve(o.username, input.items) };
    },
    retrieveCancel: async () => {
      retrieveStop = true;
    },
  };
}
