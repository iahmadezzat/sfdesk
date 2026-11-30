// A pretend Salesforce CLI for running the UI in a plain browser
// (`npm run dev`, screenshots, design work). Nothing here ships in the app's
// behaviour: the Tauri build talks to the real sf through the Rust core.
//
// URL switches for previews:
//   ?firstrun=1  start with no Salesforce CLI installed
//   ?empty=1     start with no connections
//   ?theme=dark|light|colorful  &accent=grape  &platform=mac|windows

import type { Backend } from './backend';
import { mockDescribe, mockObjects, mockQuery } from './mock-query';
import { mockApex, mockGraphql } from './mock-scripts';
import { DAY, type RawOrg } from './orgs';
import { oneLine } from './soql';
import type { ImportItem } from './transfer';
import { DEFAULT_SETTINGS, type CliInfo, type Ran, type SfError, type Settings } from './types';

const LATEST_CLI = '2.159.7';
const APP_VERSION = '0.1.0';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
    { username: 'test-x7ak2lqm@example.com', alias: 'feature-cart', orgId: '00DDn00000Cart1EAB', instanceUrl: 'https://ruby-flow-4821.scratch.my.salesforce.com', scratch: true, status: 'Active', expirationDate: day(2), devHubUsername: 'devhub@acme.example', health: 'Connected', lastUsed: ago(0.13) },
    { username: 'test-p9qd1vzr@example.com', alias: 'feature-login', orgId: '00DDn00000Logn2EAC', instanceUrl: 'https://calm-sea-1180.scratch.my.salesforce.com', scratch: true, status: 'Active', expirationDate: day(-9), devHubUsername: 'devhub@acme.example', health: 'Connected', lastUsed: ago(10) },
    { username: 'test-kd82mwye@example.com', alias: 'pkg-smoke', orgId: '00DDn00000Smok3EAD', instanceUrl: 'https://bold-pine-7713.scratch.my.salesforce.com', scratch: true, status: 'Active', expirationDate: day(-16), devHubUsername: 'devhub@acme.example', health: 'Connected', lastUsed: ago(17) },
    { username: 'me@my-dev-ed.example', alias: 'my-dev-ed', orgId: '00D8d00000DevEdEAA', instanceUrl: 'https://my-dev-ed.develop.my.salesforce.com', health: 'Connected', lastUsed: ago(143) },
    { username: 'learner@playground.example', alias: 'trailhead-pg', orgId: '00D8d00000TrlPgEAB', instanceUrl: 'https://curious-fox-3x9k.trailblaze.my.salesforce.com', health: 'Down (Maintenance)', lastUsed: ago(4) },
    { username: 'demo@partner-demo.example', alias: 'partner-demo', orgId: '00D3k00000PdemEEAQ', instanceUrl: 'https://partner-demo.my.salesforce.com', health: 'Connected', lastUsed: ago(210) },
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

export function mockBackend(): Backend {
  const p = params();
  let cli: CliInfo = p.get('firstrun')
    ? { found: false, path: null, version: null, node: null, npmInstall: false, installer: /Mac/i.test(navigator.userAgent) || p.get('platform') === 'mac' ? 'sf-arm64.pkg' : 'sf-x64.exe' }
    : { found: true, path: '/usr/local/bin/sf', version: '2.157.4', node: '22.23.5', npmInstall: false, installer: 'sf-arm64.pkg' };
  let orgs: MockOrg[] = p.get('empty') ? [] : seed();
  let settings: Settings = {
    ...DEFAULT_SETTINGS,
    activeUsername: orgs.length ? 'admin@acme.example' : null,
    theme: (p.get('theme') as Settings['theme']) || DEFAULT_SETTINGS.theme,
    accent: (p.get('accent') as Settings['accent']) || DEFAULT_SETTINGS.accent,
    showCommands: p.get('cmds') === '1',
  };
  let appVersion = APP_VERSION;
  let loginCancelled = false;
  let importing: ImportItem[] = [];
  let scratchCancelled = false;
  let queryCancelled = false;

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
  const listResult = (check: boolean) => {
    const strip = ({ health, scratch, ...rest }: MockOrg): RawOrg => ({ ...rest, connectedStatus: check ? health : 'Unknown' });
    const non = orgs.filter((o) => !o.scratch).map(strip);
    const scr = orgs.filter((o) => o.scratch).map((o) => strip(o));
    return { other: [], sandboxes: non.filter((o) => o.isSandbox), nonScratchOrgs: non, devHubs: non.filter((o) => o.isDevHub), scratchOrgs: scr };
  };

  return {
    native: false,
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
      return LATEST_CLI;
    },
    async cliUpdate() {
      needCli();
      const r = await ran('sf update stable', 2600);
      cli = { ...cli, version: LATEST_CLI };
      return r;
    },
    async cliInstall(onStep) {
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
      return ran(cmd, check ? 1600 : 350, listResult(check));
    },
    async orgDisplay(target) {
      needCli();
      const o = find(target);
      return ran(`sf org display --target-org ${target} --json`, 1100, { username: o.username, alias: o.alias, connectedStatus: o.health, status: o.status });
    },
    async orgOpen(target, page, privateWindow) {
      needCli();
      const o = find(target);
      let cmd = `sf org open --target-org ${target}`;
      if (page === 'setup') cmd += ' --path lightning/setup/SetupOneHome/home';
      if (privateWindow) cmd += ' --private';
      touch(o);
      return ran(`${cmd} --json`, 1200, { orgId: o.orgId, username: o.username });
    },
    async orgLoginWeb(instanceUrl, alias, setDefault) {
      needCli();
      let cmd = `sf org login web --instance-url ${instanceUrl}`;
      if (alias) cmd += ` --alias ${alias}`;
      if (setDefault) cmd += ' --set-default';
      loginCancelled = false;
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
      const cmd = `sf data query --query "${q.replace(/"/g, '\\"')}" --target-org ${target}${tooling ? ' --use-tooling-api' : ''}${allRows ? ' --all-rows' : ''} --json`;
      queryCancelled = false;
      const ms = 500 + Math.round(Math.random() * 700);
      await wait(ms);
      if (queryCancelled) {
        const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
        throw e;
      }
      touch(o);
      return { command: cmd, ms, result: mockQuery(q, tooling) };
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
      // Like the core: the org's own type decides, not the category picked in sfDesk.
      const host = String(o.instanceUrl ?? '').toLowerCase();
      const orgId = String(o.orgId ?? '');
      const production = !o.scratch && !o.isSandbox && !/\.(develop|trailblaze)\./.test(host);
      if (production && confirmed !== orgId) {
        await wait(300);
        const e: SfError = {
          kind: 'production',
          message: 'This is a production org. Apex runs for real there.',
          name: null,
          production: { confirm: orgId, orgId, orgName: o.alias === 'partner-demo' ? 'Partner Demo Co' : 'Acme Inc', edition: 'Enterprise Edition' },
        };
        throw e;
      }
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
    async saveFile(name, ext, content) {
      // The preview downloads the file the way a browser does.
      const file = `${name.replace(/[^A-Za-z0-9 ._-]/g, '-').slice(0, 80) || 'sfdesk'}.${ext}`;
      const type = ext === 'csv' ? 'text/csv' : ext === 'json' ? 'application/json' : 'text/plain';
      const url = URL.createObjectURL(new Blob([content], { type }));
      const a = document.createElement('a');
      a.href = url;
      a.download = file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  };
}
