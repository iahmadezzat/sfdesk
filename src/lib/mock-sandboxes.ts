// The pretend Salesforce CLI's sandboxes, for the browser preview: acme-prod's
// sandboxes, with copies that move along while the page is open. New copies
// started in the preview take about a minute.
//
// ?sandboxes=stopped adds a copy Salesforce stopped.

import type { Backend } from './backend';
import { DAY } from './orgs';
import type { RawOrg } from './orgs';
import type { Ran } from './types';

export interface SandboxMockOrg extends RawOrg {
  username: string;
  health: string;
}

interface Host {
  orgs(): SandboxMockOrg[];
  setOrgs(next: SandboxMockOrg[]): void;
  find(target: string): SandboxMockOrg;
  fail(message: string, name?: string): never;
}

interface Info {
  id: string;
  name: string;
  type: string;
  description: string | null;
  autoActivate: boolean;
  sourceId: string | null;
  historyDays: number;
  copyChatter: boolean;
  created: string;
  templateId: string | null;
  /** The connection name sf gives it when it signs in (from --alias). */
  alias: string | null;
}

interface Proc {
  id: string;
  sandboxId: string;
  name: string;
  type: string;
  /** Set for copies that are done, or stopped. */
  status: string | null;
  /** When the pretend copy began, and how fast it moves (percent per second). */
  begin: number;
  from: number;
  rate: number;
  /** The first seconds of a new copy wait in the queue. */
  queued: number;
  orgId: string | null;
  started: string;
  ended: string | null;
  activated: string | null;
  autoActivate: boolean;
  sourceId: string | null;
  /** Activating or discarding, until then. */
  until?: number;
  then?: 'activated' | 'discarded' | 'deleted';
}

type SandboxCalls = Pick<Backend, 'sandboxList' | 'sandboxTemplates' | 'sandboxCreate' | 'sandboxRefresh' | 'sandboxSignIn' | 'sandboxActivate' | 'sandboxDelete' | 'sandboxNotify'>;

const PROD = 'admin@acme.example';
const iso = (ms: number) => new Date(ms).toISOString().replace('Z', '+0000');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let serial = 0;
const id = (prefix: string) => `${prefix}5j00000${String(++serial).padStart(4, '0')}AbCAK`.slice(0, 18);
const orgIdFor = (name: string) => `00D7a00000${name.slice(0, 4).padEnd(4, 'X')}${String(++serial).padStart(2, '0')}EA2`.slice(0, 18);

export function mockSandboxes(host: Host): SandboxCalls {
  const now = Date.now();
  const params = new URLSearchParams(window.location.search);
  const stoppedOne = params.get('sandboxes') === 'stopped';
  // ?templates=unlisted: Salesforce won't list the org's sandbox templates.
  const unlisted = params.get('templates') === 'unlisted';
  const templates = [
    { id: '1ps5j0000000AbCAAK', name: 'Sales sample', description: 'Accounts, contacts, opportunities and quotes' },
    { id: '1ps5j0000000AbDAAK', name: 'Service sample', description: 'Cases, entitlements and knowledge' },
    { id: '1ps5j0000000AbEAAK', name: 'Config only', description: null },
  ];
  const info = (name: string, type: string, daysOld: number, extra: Partial<Info> = {}): Info => ({
    id: id('0GQ'),
    name,
    type,
    description: null,
    autoActivate: true,
    sourceId: null,
    historyDays: 0,
    copyChatter: false,
    created: iso(now - daysOld * DAY),
    templateId: null,
    alias: null,
    ...extra,
  });
  const done = (i: Info, daysAgo: number, hours: number, orgId: string, extra: Partial<Proc> = {}): Proc => {
    const end = now - daysAgo * DAY;
    return { id: id('0GR'), sandboxId: i.id, name: i.name, type: i.type, status: 'Completed', begin: 0, from: 100, rate: 0, queued: 0, orgId, started: iso(end - hours * 3_600_000), ended: iso(end), activated: null, autoActivate: true, sourceId: null, ...extra };
  };
  const running = (i: Info, minutesAgo: number, from: number, rate: number, extra: Partial<Proc> = {}): Proc => ({
    id: id('0GR'),
    sandboxId: i.id,
    name: i.name,
    type: i.type,
    status: null,
    begin: Date.now(),
    from,
    rate,
    queued: 0,
    orgId: null,
    started: iso(now - minutesAgo * 60_000),
    ended: null,
    activated: null,
    autoActivate: true,
    sourceId: null,
    ...extra,
  });

  const uat = info('UAT', 'PARTIAL', 210, { description: 'User acceptance testing with sample data', templateId: templates[0].id });
  const dev1 = info('dev1', 'DEVELOPER', 41, { description: 'Checkout redesign' });
  const full = info('full', 'FULL', 400, { description: 'Release rehearsal and performance tests', historyDays: 30 });
  const qa = info('QA', 'DEVELOPER_PRO', 95, { description: 'Integration tests for the ERP sync' });
  const hotfix = info('hotfix', 'DEVELOPER', 0, { description: 'Fix for the invoice rounding bug', alias: 'acme-hotfix' });
  const training = info('training', 'DEVELOPER_PRO', 300, { description: 'New starter training', autoActivate: false });
  const perf = info('perf', 'FULL', 3, { description: 'Load testing' });

  let infos: Info[] = [uat, dev1, full, qa, hotfix, training, ...(stoppedOne ? [perf] : [])];
  let procs: Proc[] = [
    done(uat, 210, 5, '00D7a00000UatAAEA1'),
    done(uat, 12, 4, '00D7a00000UatXYEA2'),
    done(dev1, 41, 0.6, '00D7a00000Dev1QEAS'),
    done(full, 400, 30, '00D7a00000FullPEA1'),
    done(full, 20, 26, '00D7a00000FullQEA3'),
    done(qa, 95, 1.1, '00D7a00000QaOldEA1'),
    running(qa, 38, 46, 1 / 3),
    running(hotfix, 6, 12, 0.4),
    done(training, 300, 0.9, '00D7a00000TrnOldE1'),
    done(training, 0.08, 0.8, '00D7a00000TrnNewE2', { status: 'Pending Activation', autoActivate: false }),
    ...(stoppedOne ? [done(perf, 0.2, 3, '', { status: 'Stopped', ended: null, orgId: null })] : []),
    // Deleted long ago, yet Salesforce still marks its copy Deleting. Setup doesn't list it.
    done(info('oldpoc', 'DEVELOPER', 500), 480, 0.7, '00D7a00000OldPEA1', { status: 'Deleting' }),
  ];

  /** Moves the pretend copies along to now. */
  const tick = () => {
    const t = Date.now();
    for (const p of procs) {
      if (p.until && t >= p.until) {
        if (p.then === 'activated') {
          p.status = 'Completed';
          p.activated = iso(t);
        } else if (p.then === 'discarded' || p.then === 'deleted') p.status = 'Deleted';
        p.until = undefined;
        p.then = undefined;
      }
      if (p.status !== null) continue;
      const pct = p.from + ((t - p.begin) / 1000) * p.rate;
      if (pct >= 100) {
        p.status = p.autoActivate ? 'Completed' : 'Pending Activation';
        p.ended = iso(t);
        p.orgId = orgIdFor(p.name);
      }
    }
  };
  const statusOf = (p: Proc) => {
    if (p.status !== null) return p.status;
    return (Date.now() - p.begin) / 1000 < p.queued ? 'Pending' : 'Processing';
  };
  const progressOf = (p: Proc) => {
    const s = statusOf(p);
    if (s === 'Completed' || s === 'Pending Activation') return 100;
    if (s === 'Pending') return 0;
    if (p.status !== null) return null;
    const queuedFor = Math.min(p.queued, (Date.now() - p.begin) / 1000);
    return Math.min(99, Math.floor(p.from + ((Date.now() - p.begin) / 1000 - queuedFor) * p.rate));
  };
  const copyOf = (p: Proc) => ({
    id: p.id,
    sandboxId: p.sandboxId,
    name: p.name,
    type: p.type,
    status: statusOf(p),
    progress: progressOf(p),
    orgId: p.orgId || null,
    started: p.started,
    ended: p.ended,
    activated: p.activated,
    created: p.started,
    sourceId: p.sourceId,
  });
  const prodOnly = (target: string) => {
    const o = host.find(target);
    const host_ = String(o.instanceUrl ?? '');
    if (o.isSandbox || /scratch|develop|trailblaze/.test(host_)) host.fail("sObject type 'SandboxInfo' is not supported. If you are attempting to use a custom object, be sure to append the '__c' after the entity name.", 'INVALID_TYPE');
    return o;
  };
  const mine = (target: string) => prodOnly(target).username === PROD;
  const named = (name: string) => infos.find((i) => i.name.toLowerCase() === name.toLowerCase());
  const ran = (command: string, ms: number, result: unknown): Ran => ({ command, ms, result });

  return {
    async sandboxList(target) {
      await wait(700);
      const ok = mine(target);
      tick();
      const live = ok ? procs.filter((p) => p.status !== 'Deleted' || Date.now() - Date.parse(p.started) < DAY) : [];
      return ran(`sf data query --query "SELECT Id, SandboxName, LicenseType, Description, … FROM SandboxInfo" --target-org ${target} --use-tooling-api --json`, 700, {
        sandboxes: ok ? infos.map(({ alias: _, ...i }) => ({ ...i, apexClassId: null })) : [],
        copies: live.map(copyOf),
      });
    },
    async sandboxTemplates(target) {
      await wait(500);
      const ok = mine(target);
      const line = (tooling: boolean) => `sf data query --query "SELECT Id, Name, Description FROM PartitionLevelScheme ORDER BY Name LIMIT 500" --target-org ${target}${tooling ? ' --use-tooling-api' : ''} --json`;
      if (!ok || unlisted) return ran(line(false), 500, { listed: false, templates: [], message: "sObject type 'PartitionLevelScheme' is not supported." });
      return ran(line(true), 500, { listed: true, templates });
    },
    async sandboxCreate(input) {
      await wait(1600);
      if (!mine(input.target)) host.fail("You don't have any sandbox licenses left.", 'LIMIT_EXCEEDED');
      if (named(input.name)) host.fail(`INVALID_INPUT: A sandbox named ${input.name} already exists.`);
      const source = input.source ? (named(input.source) ?? host.fail(`We can't find a sandbox called ${input.source}.`)) : null;
      const type = source ? source.type : (input.licenseType ?? 'Developer').toUpperCase();
      if (type === 'PARTIAL' && !source && !input.templateId) host.fail('A Partial Copy sandbox needs a sandbox template, which picks the records it copies.');
      if (type === 'FULL' && infos.filter((i) => i.type === 'FULL').length >= 2) host.fail('LIMIT_EXCEEDED: There are no Full sandbox licenses left in this org.');
      const i = info(input.name, type, 0, { description: input.description, sourceId: source?.id ?? null, alias: input.alias, templateId: source ? source.templateId : input.templateId });
      infos = [...infos, i];
      const p: Proc = { ...running(i, 0, 0, 2), begin: Date.now(), queued: 5, started: iso(Date.now()), sourceId: source?.id ?? null };
      procs = [p, ...procs];
      const flags = `${source ? ` --source-sandbox-name ${source.name}` : ` --license-type ${input.licenseType}`}${input.description || input.apexClass || input.templateId || input.historyDays || input.copyChatter ? ' --definition-file sandbox-def.json' : ''}${input.alias ? ` --alias ${input.alias}` : ''}`;
      return ran(`sf org create sandbox --name ${input.name}${flags} --target-org ${input.target} --async --no-prompt --json`, 1600, { ...copyOf(p), status: 'Pending', progress: 0 });
    },
    async sandboxRefresh(input) {
      await wait(1500);
      mine(input.target);
      const i = named(input.name) ?? host.fail(`We can't find a sandbox called ${input.name}.`);
      const source = input.source ? (named(input.source) ?? host.fail(`We can't find a sandbox called ${input.source}.`)) : null;
      if (procs.some((p) => p.sandboxId === i.id && (p.status === null || p.until))) host.fail(`${i.name} is already being copied.`);
      const p: Proc = { ...running(i, 0, 0, 2.5), begin: Date.now(), queued: 4, started: iso(Date.now()), autoActivate: input.autoActivate, sourceId: source?.id ?? i.sourceId };
      procs = [p, ...procs.filter((x) => !(x.sandboxId === i.id && x.status === 'Pending Activation'))];
      return ran(`sf org refresh sandbox --name ${i.name}${source ? ` --source-sandbox-name ${source.name}` : ''}${input.autoActivate ? '' : ' --no-auto-activate'} --target-org ${input.target} --async --no-prompt --json`, 1500, { ...copyOf(p), status: 'Pending', progress: 0 });
    },
    async sandboxSignIn(target, name) {
      await wait(2200);
      const prod = prodOnly(target);
      tick();
      const i = named(name) ?? host.fail(`We can't find a SandboxProcess for the sandbox ${name}.`);
      const latest = procs.find((p) => p.sandboxId === i.id && p.status !== 'Deleted');
      const command = `sf org resume sandbox --name ${i.name} --target-org ${target} --json`;
      if (!latest || statusOf(latest) !== 'Completed') return ran(command, 2200, { done: false, username: null, status: latest ? statusOf(latest) : null, message: 'The sandbox creation has not completed.' });
      const username = `${prod.username}.${i.name.toLowerCase()}`;
      const existing = host.orgs().find((o) => o.username === username);
      const org: SandboxMockOrg = {
        username,
        alias: existing?.alias ?? i.alias ?? null,
        orgId: latest.orgId ?? orgIdFor(i.name),
        instanceUrl: `https://acme--${i.name.toLowerCase()}.sandbox.my.salesforce.com`,
        isSandbox: true,
        health: 'Connected',
        lastUsed: new Date().toISOString(),
      };
      host.setOrgs([...host.orgs().filter((o) => o.username !== username), org]);
      return ran(command, 2200, { done: true, username, status: 'Completed', message: null });
    },
    async sandboxActivate(target, copyId, activate) {
      await wait(900);
      mine(target);
      const p = procs.find((x) => x.id === copyId) ?? host.fail('That copy isn’t there any more.');
      if (p.status !== 'Pending Activation') host.fail(`INVALID_STATUS: The copy is ${statusOf(p)}, not waiting to be activated.`);
      p.status = activate ? 'Activating' : 'Discarding';
      p.until = Date.now() + (activate ? 7000 : 4000);
      p.then = activate ? 'activated' : 'discarded';
      return ran(`sf data update record --sobject SandboxProcess --record-id ${copyId} --values RefreshAction=${activate ? 'ACTIVATE' : 'DISCARD'} --use-tooling-api --target-org ${target} --json`, 900, { success: true });
    },
    async sandboxDelete(target, sid) {
      await wait(1100);
      mine(target);
      const i = infos.find((x) => x.id === sid) ?? host.fail('That sandbox isn’t there any more.');
      infos = infos.filter((x) => x !== i);
      const latest = procs.find((p) => p.sandboxId === i.id && p.status !== 'Deleted');
      if (latest) {
        latest.status = 'Deleting';
        latest.until = Date.now() + 9000;
        latest.then = 'deleted';
      }
      return ran(`sf data delete record --sobject SandboxInfo --record-id ${sid} --use-tooling-api --target-org ${target} --json`, 1100, { id: sid, success: true });
    },
    sandboxNotify: async () => {},
  };
}
