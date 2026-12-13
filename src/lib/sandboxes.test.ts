import { describe, expect, it } from 'vitest';
import {
  aliasProblem,
  cantHaveSandboxes,
  classProblem,
  connectionOf,
  copiedAt,
  duration,
  endedCopies,
  nameProblem,
  normalizeCopy,
  normalizeSandboxes,
  phaseOf,
  productionOf,
  productionOrgs,
  progressOf,
  refreshEvery,
  refreshWait,
  sandboxCmd,
  sectionOf,
  sortSandboxesBy,
  statusLabel,
  suggestAlias,
  templateChoices,
  templateIdProblem,
  templateLabel,
  typeLabel,
  withStarted,
  type Sandbox,
} from './sandboxes';
import { DAY } from './orgs';
import type { Kind, Org } from './types';

function org(username: string, kind: Kind, host: string, extra: Partial<Org> = {}): Org {
  return {
    username,
    alias: null,
    name: extra.alias ?? username,
    target: username,
    orgId: '',
    instanceUrl: `https://${host}`,
    instanceHost: host,
    kind,
    detectedKind: kind,
    sub: '',
    status: 'connected',
    statusLabel: 'Connected',
    signedIn: true,
    lastUsedMs: null,
    isDefault: false,
    isDevHubDefault: false,
    isDevHub: false,
    auth: 'Browser sign-in',
    expirationDate: null,
    devHubUsername: null,
    tracksSource: false,
    ...extra,
  };
}

const prod = org('admin@acme.com', 'prod', 'acme.my.salesforce.com', { alias: 'acme-prod', orgId: '00D5j00000A1cmEEAR' });

const info = (id: string, name: string, type: string, extra: Record<string, unknown> = {}) => ({ id, name, type, description: null, autoActivate: true, apexClassId: null, sourceId: null, historyDays: 0, copyChatter: false, created: '2026-10-01T10:00:00.000+0000', ...extra });
const copy = (id: string, sandboxId: string, name: string, status: string, extra: Record<string, unknown> = {}) => ({ id, sandboxId, name, type: null, status, progress: status === 'Completed' ? 100 : 0, orgId: null, started: '2026-10-01T10:00:00.000+0000', ended: null, activated: null, created: '2026-10-01T10:00:00.000+0000', sourceId: null, ...extra });

const sample = {
  sandboxes: [info('0GQ1', 'UAT', 'PARTIAL', { description: 'User testing', templateId: '1ps5j0000000AbCAAK' }), info('0GQ2', 'dev1', 'DEVELOPER'), info('0GQ3', 'QA', 'DEVELOPER_PRO'), info('0GQ4', 'training', 'DEVELOPER_PRO', { autoActivate: false }), info('0GQ5', 'hotfix', 'DEVELOPER', { sourceId: '0GQ2' }), info('0GQ9', 'old', 'DEVELOPER')],
  copies: [
    copy('0GR1', '0GQ1', 'UAT', 'Completed', { orgId: '00D7a00000UatXY', ended: '2026-11-20T12:00:00.000+0000', activated: '2026-11-20T12:00:00.000+0000', started: '2026-11-20T09:00:00.000+0000', created: '2026-11-20T09:00:00.000+0000' }),
    copy('0GR2', '0GQ2', 'dev1', 'Completed', { orgId: '00D7a00000Dev1Q', ended: '2026-11-01T11:00:00.000+0000' }),
    // QA: an old copy, and a refresh under way.
    copy('0GR3', '0GQ3', 'QA', 'Completed', { orgId: '00D7a00000QaOld', ended: '2026-10-01T11:00:00.000+0000' }),
    copy('0GR4', '0GQ3', 'QA', 'Processing', { progress: 46, started: '2026-12-07T08:00:00.000+0000', created: '2026-12-07T08:00:00.000+0000' }),
    copy('0GR5', '0GQ4', 'training', 'Pending Activation', { progress: 100, orgId: '00D7a00000TrnNw' }),
    copy('0GR6', '0GQ5', 'hotfix', 'Pending'),
    // A sandbox Salesforce is deleting, still in Setup.
    copy('0GR7', '0GQ9', 'old', 'Deleting', { orgId: '00D7a00000OldSb' }),
    // Ones that are gone from Setup: deleted, and deleted long ago yet still marked Deleting.
    copy('0GR8', '0GQ8', 'gone', 'Deleted'),
    copy('0GRB', '0GQA', 'ghost', 'Deleting', { orgId: '00D7a00000Ghost' }),
  ],
};

const list = normalizeSandboxes(sample);
const byName = (n: string) => list.find((x) => x.name === n) as Sandbox;

describe('reading sandboxes', () => {
  it('puts each copy under its sandbox, newest first', () => {
    expect(list.map((x) => x.name)).toEqual(['hotfix', 'old', 'QA', 'training', 'dev1', 'UAT']);
    const qa = byName('QA');
    expect(qa.copies.map((c) => c.id)).toEqual(['0GR4', '0GR3']);
    expect(qa.latest?.id).toBe('0GR4');
    expect(qa.current?.id).toBe('0GR3');
    expect(qa.refresh).toBe(true);
    expect(qa.phase).toBe('copying');
    expect(byName('hotfix').sourceName).toBe('dev1');
    expect(byName('hotfix').refresh).toBe(false);
  });

  it('lists the sandboxes Setup lists, and none that are gone', () => {
    expect(byName('old').phase).toBe('deleting');
    expect(list.some((x) => x.name === 'gone')).toBe(false);
    // Salesforce can leave a copy of a long-deleted sandbox marked Deleting for good.
    expect(list.some((x) => x.name === 'ghost')).toBe(false);
    expect(byName('UAT').templateId).toBe('1ps5j0000000AbCAAK');
  });

  it('reads odd values safely', () => {
    expect(normalizeSandboxes(null)).toEqual([]);
    expect(normalizeCopy({ id: '0GR1', progress: '12' }).progress).toBe(12);
    expect(normalizeCopy({ id: '0GR1', progress: 'x' }).progress).toBeNull();
  });

  it('knows each phase', () => {
    expect(phaseOf('Completed')).toBe('ready');
    expect(phaseOf('Pending')).toBe('queued');
    expect(phaseOf('Sampling')).toBe('copying');
    expect(phaseOf('Pending Activation')).toBe('activate');
    expect(phaseOf('Activating')).toBe('activating');
    expect(phaseOf('Discarding')).toBe('discarding');
    expect(phaseOf('Stopped')).toBe('stopped');
    expect(phaseOf('Deleting')).toBe('deleting');
    expect(phaseOf('Something new')).toBe('unknown');
  });

  it('sorts working ones first, then the ones waiting for the person', () => {
    expect(sectionOf(byName('QA'))).toBe('working');
    expect(sectionOf(byName('training'))).toBe('waiting');
    expect(sectionOf(byName('UAT'))).toBe('rest');
  });
});

describe('what the page shows', () => {
  it('labels status, by creation or refresh', () => {
    expect(statusLabel(byName('QA'))).toEqual({ label: 'Refreshing', tone: 'amber' });
    expect(statusLabel(byName('hotfix'))).toEqual({ label: 'Queued', tone: 'slate' });
    expect(statusLabel(byName('training')).label).toBe('Ready to activate');
    expect(statusLabel(byName('UAT')).label).toBe('Ready');
  });

  it('gives progress only while copying', () => {
    expect(progressOf(byName('QA'))).toBeCloseTo(0.46);
    expect(progressOf(byName('hotfix'))).toBe(0);
    expect(progressOf(byName('UAT'))).toBeNull();
  });

  it('names types and lengths of time', () => {
    expect(typeLabel('DEVELOPER_PRO')).toBe('Developer Pro');
    expect(typeLabel('Developer Pro')).toBe('Developer Pro');
    expect(typeLabel('FULL_PLUS')).toBe('Scale');
    expect(typeLabel('MYSTERY_BOX')).toBe('Mystery box');
    expect(duration(30_000)).toBe('under a minute');
    expect(duration(25 * 60_000)).toBe('25 min');
    expect(duration(85 * 60_000)).toBe('1 h 25 min');
    expect(duration(DAY + 4 * 3_600_000)).toBe('1 day 4 h');
    expect(refreshEvery(1)).toBe('Refresh once a day');
    expect(refreshEvery(29)).toBe('Refresh every 29 days');
  });

  it('warns when a refresh comes before Salesforce usually allows it', () => {
    const uat = byName('UAT');
    const copied = copiedAt(uat) as number;
    expect(copied).toBe(Date.parse('2026-11-20T12:00:00.000Z'));
    expect(refreshWait(uat, copied + DAY)).toBe(copied + 5 * DAY);
    expect(refreshWait(uat, copied + 6 * DAY)).toBeNull();
    expect(refreshWait(byName('hotfix'), Date.now())).toBeNull();
  });
});

describe('sorting by a column', () => {
  const names = (sort: Parameters<typeof sortSandboxesBy>[1], connection?: (sb: Sandbox) => string | null) => sortSandboxesBy(list, sort, connection).map((x) => x.name);

  it('keeps the usual order with no sort', () => {
    expect(sortSandboxesBy(list, null)).toBe(list);
  });

  it('sorts by name, ignoring case', () => {
    expect(names({ key: 'name', dir: 'asc' })).toEqual(['dev1', 'hotfix', 'old', 'QA', 'training', 'UAT']);
    expect(names({ key: 'name', dir: 'desc' })).toEqual(['UAT', 'training', 'QA', 'old', 'hotfix', 'dev1']);
  });

  it('sorts types by size, not by name', () => {
    expect(names({ key: 'type', dir: 'asc' })).toEqual(['dev1', 'hotfix', 'old', 'QA', 'training', 'UAT']);
    // Ties stay A to Z whichever way the column sorts.
    expect(names({ key: 'type', dir: 'desc' })).toEqual(['UAT', 'QA', 'training', 'dev1', 'hotfix', 'old']);
  });

  it('sorts status with what waits for the person first, then copies under way, then ready ones', () => {
    expect(names({ key: 'status', dir: 'asc' })).toEqual(['training', 'hotfix', 'QA', 'old', 'dev1', 'UAT']);
    expect(names({ key: 'status', dir: 'desc' })).toEqual(['dev1', 'UAT', 'old', 'QA', 'hotfix', 'training']);
  });

  it('sorts by copy date, with sandboxes never copied last either way', () => {
    expect(names({ key: 'copied', dir: 'desc' })).toEqual(['UAT', 'dev1', 'QA', 'hotfix', 'old', 'training']);
    expect(names({ key: 'copied', dir: 'asc' })).toEqual(['QA', 'dev1', 'UAT', 'hotfix', 'old', 'training']);
  });

  it('sorts by connection name, with unconnected sandboxes last either way', () => {
    const conn = (sb: Sandbox) => ({ UAT: 'acme-uat', dev1: 'Dev One' })[sb.name] ?? null;
    expect(names({ key: 'connection', dir: 'asc' }, conn)).toEqual(['UAT', 'dev1', 'hotfix', 'old', 'QA', 'training']);
    expect(names({ key: 'connection', dir: 'desc' }, conn)).toEqual(['dev1', 'UAT', 'hotfix', 'old', 'QA', 'training']);
  });

  it('keeps Creating and Refreshing apart', () => {
    const fresh = normalizeSandboxes({ sandboxes: [info('0GQ1', 'b-new', 'DEVELOPER'), info('0GQ2', 'a-refresh', 'DEVELOPER'), info('0GQ3', 'c-new', 'DEVELOPER')], copies: [copy('0GR1', '0GQ1', 'b-new', 'Processing'), copy('0GR2', '0GQ2', 'a-refresh', 'Completed', { created: '2026-09-01T10:00:00.000+0000' }), copy('0GR3', '0GQ2', 'a-refresh', 'Processing'), copy('0GR4', '0GQ3', 'c-new', 'Processing')] });
    expect(sortSandboxesBy(fresh, { key: 'status', dir: 'asc' }).map((x) => statusLabel(x).label)).toEqual(['Creating', 'Creating', 'Refreshing']);
  });
});

describe('connections', () => {
  it('finds a sandbox by its org ID, username or My Domain', () => {
    const uat = org('someone@acme.com.uat', 'sandbox', 'cs1.salesforce.com', { orgId: '00D7a00000UatXYEA2' });
    expect(connectionOf(byName('UAT'), prod, [prod, uat])).toEqual({ org: uat, outdated: false });
    const dev1 = org('admin@acme.com.dev1', 'sandbox', 'cs2.salesforce.com');
    expect(connectionOf(byName('dev1'), prod, [prod, dev1])?.org).toBe(dev1);
    const domain = org('other@acme.com.d1', 'sandbox', 'acme--dev1.sandbox.my.salesforce.com');
    expect(connectionOf(byName('dev1'), prod, [prod, domain])?.org).toBe(domain);
    expect(connectionOf(byName('dev1'), prod, [prod])).toBeNull();
  });

  it('says when a connection is to a copy from before the last refresh', () => {
    const refreshed = normalizeSandboxes({
      sandboxes: [info('0GQ3', 'QA', 'DEVELOPER_PRO')],
      copies: [copy('0GR4', '0GQ3', 'QA', 'Completed', { orgId: '00D7a00000QaNew', created: '2026-12-01T00:00:00.000+0000' }), copy('0GR3', '0GQ3', 'QA', 'Completed', { orgId: '00D7a00000QaOld' })],
    })[0];
    const old = org('admin@acme.com.qa', 'sandbox', 'cs3.salesforce.com', { orgId: '00D7a00000QaOldAAA' });
    expect(connectionOf(refreshed, prod, [prod, old])).toEqual({ org: old, outdated: true });
    // While the refresh runs, the old copy is still the one in use.
    expect(connectionOf(byName('QA'), prod, [prod, old])).toEqual({ org: old, outdated: false });
  });

  it('finds production orgs and the one a sandbox belongs to', () => {
    const dev = org('me@dev.example', 'dev', 'me-dev-ed.develop.my.salesforce.com');
    const sb = org('admin@acme.com.uat', 'sandbox', 'cs1.salesforce.com');
    const byDomain = org('x@y.com', 'sandbox', 'acme--uat.sandbox.my.salesforce.com');
    expect(productionOrgs([prod, dev, sb])).toEqual([prod]);
    expect(productionOf(sb, [prod])).toBe(prod);
    expect(productionOf(byDomain, [prod])).toBe(prod);
    expect(productionOf(prod, [prod])).toBeNull();
  });
});

describe('forms', () => {
  it('checks names', () => {
    expect(nameProblem('uat2', list)).toBeNull();
    expect(nameProblem('', list)).toMatch(/name/);
    expect(nameProblem('2uat', list)).toMatch(/letter/);
    expect(nameProblem('my uat', list)).toMatch(/letters and numbers/);
    expect(nameProblem('elevenchars', list)).toMatch(/10/);
    expect(nameProblem('uat', list)).toBe('There’s already a sandbox called UAT.');
    expect(classProblem('')).toBeNull();
    expect(classProblem('PrepareSandbox')).toBeNull();
    expect(classProblem('Prepare Sandbox')).not.toBeNull();
  });

  it('suggests a connection name that is free', () => {
    expect(suggestAlias(prod, 'UAT2', [prod])).toBe('acme-uat2');
    expect(suggestAlias(prod, 'uat2', [prod, { alias: 'acme-uat2' }])).toBe('acme-uat2-2');
    expect(suggestAlias({ alias: null, username: 'admin@globex.com' }, 'qa', [])).toBe('globex-qa');
    expect(suggestAlias(prod, ' ', [])).toBe('');
    expect(aliasProblem('acme-uat2', [prod])).toBeNull();
    expect(aliasProblem('acme-prod', [prod])).toMatch(/Another connection/);
    expect(aliasProblem('acme uat', [])).toMatch(/letters/);
    expect(aliasProblem('', [])).toBeNull();
  });

  it('spots orgs that have no sandboxes', () => {
    expect(cantHaveSandboxes("sObject type 'SandboxInfo' is not supported.")).toBe(true);
    expect(cantHaveSandboxes('INVALID_SESSION_ID')).toBe(false);
  });

  it('shows the commands people would type', () => {
    expect(sandboxCmd.create('acme-prod', { name: 'uat2', type: 'PARTIAL', source: null, alias: 'acme-uat2', definition: true })).toBe('sf org create sandbox --name uat2 --license-type Partial --definition-file sandbox-def.json --alias acme-uat2 --target-org acme-prod --async --no-prompt --json');
    expect(sandboxCmd.create('acme-prod', { name: 'uat2', type: null, source: 'UAT', alias: null, definition: false })).toBe('sf org create sandbox --name uat2 --source-sandbox-name UAT --target-org acme-prod --async --no-prompt --json');
    expect(sandboxCmd.refresh('acme-prod', 'QA', null, false)).toBe('sf org refresh sandbox --name QA --no-auto-activate --target-org acme-prod --async --no-prompt --json');
  });
});

describe('what a real org returns', () => {
  // Rows as a production org returned them for a new Developer sandbox (IDs changed):
  // Processing, then Activating at 95%, then Completed, with a 15-character org ID.
  const row = (status: string, progress: number, ended: string | null) => ({
    sandboxes: [{ id: '0GQ5j000000AbCdGAK', name: 'sfdtest', type: 'DEVELOPER', description: 'sfDesk test sandbox', autoActivate: false, apexClassId: null, sourceId: null, historyDays: 0, copyChatter: false, created: '2026-12-07T15:48:51.000+0000' }],
    copies: [{ id: '0GR5j000000AbCdGAK', sandboxId: '0GQ5j000000AbCdGAK', name: 'sfdtest', type: 'DEVELOPER', status, progress, orgId: '00D5j000000TstQ', started: '2026-12-07T15:48:51.000+0000', ended, activated: ended, created: '2026-12-07T15:48:51.000+0000', sourceId: null }],
  });
  const processing = normalizeSandboxes(row('Processing', 74, null));
  const activating = normalizeSandboxes(row('Activating', 95, '2026-12-07T16:14:35.000+0000'));
  const done = normalizeSandboxes(row('Completed', 100, '2026-12-07T16:14:35.000+0000'));

  it('follows a new sandbox to ready', () => {
    expect(statusLabel(processing[0]).label).toBe('Creating');
    expect(progressOf(processing[0])).toBeCloseTo(0.74);
    expect(activating[0].phase).toBe('activating');
    expect(sectionOf(activating[0])).toBe('working');
    expect(endedCopies(processing, activating)).toEqual([]);
    expect(endedCopies(activating, done).map((e) => e.outcome)).toEqual(['ready']);
  });

  it('matches the new connection by the first 15 characters of its org ID', () => {
    const conn = org('admin@acme.com.sfdtest', 'sandbox', 'acme--sfdtest.sandbox.my.salesforce.com', { orgId: '00D5j000000TstQAAS' });
    expect(connectionOf(done[0], prod, [prod, conn])).toEqual({ org: conn, outdated: false });
  });
});

describe('following copies', () => {
  it('tells which copies ended and how', () => {
    const after = normalizeSandboxes({
      sandboxes: sample.sandboxes.filter((i) => i.id !== '0GQ9'),
      copies: sample.copies.map((c) => (c.id === '0GR4' ? { ...c, status: 'Completed', progress: 100, orgId: '00D7a00000QaNew', ended: '2026-12-07T10:00:00.000+0000' } : c.id === '0GR6' ? { ...c, status: 'Stopped' } : c)).filter((c) => c.id !== '0GR7'),
    });
    expect(endedCopies(list, after).map((e) => [e.sandbox.name, e.outcome])).toEqual([
      ['hotfix', 'stopped'],
      ['old', 'deleted'],
      ['QA', 'ready'],
    ]);
    expect(endedCopies(list, list)).toEqual([]);
  });

  it('shows a copy sfDesk started before the next read has it', () => {
    const started = normalizeCopy({ id: '0GR9', sandboxId: '0GQ7', name: 'uat2', status: 'Pending', progress: 0, created: '2026-12-07T09:00:00.000+0000' });
    const next = withStarted(list, started, { name: 'uat2', type: 'DEVELOPER' });
    const row = next.find((x) => x.name === 'uat2') as Sandbox;
    expect(row.phase).toBe('queued');
    expect(row.id).toBe('0GQ7');
    expect(sectionOf(row)).toBe('working');
    // A refresh joins the sandbox's own row.
    const refresh = normalizeCopy({ id: '0GRA', sandboxId: '0GQ1', name: 'UAT', status: 'Pending', created: '2026-12-07T09:00:00.000+0000' });
    const uat = withStarted(list, refresh, { name: 'UAT', type: 'PARTIAL' }).find((x) => x.name === 'UAT') as Sandbox;
    expect(uat.refresh).toBe(true);
    expect(uat.current?.id).toBe('0GR1');
    expect(statusLabel(uat).label).toBe('Refresh queued');
  });
});

describe('sandbox templates', () => {
  it('lists the org’s templates with the sandboxes made from them', () => {
    const r = templateChoices(
      {
        listed: true,
        templates: [
          { id: '1ps5j0000000AbDAAK', name: 'Service sample', description: null },
          { id: '1ps5j0000000AbCAAK', name: 'Sales sample', description: 'Accounts and opportunities' },
        ],
      },
      list,
    );
    expect(r.listed).toBe(true);
    expect(r.templates.map((x) => [x.name, x.usedBy])).toEqual([
      ['Sales sample', ['UAT']],
      ['Service sample', []],
    ]);
  });

  it('still knows the templates sandboxes use when Salesforce won’t list them', () => {
    const r = templateChoices({ listed: false, templates: [] }, list);
    expect(r.listed).toBe(false);
    expect(r.templates).toEqual([{ id: '1ps5j0000000AbCAAK', name: null, description: null, usedBy: ['UAT'] }]);
    expect(templateLabel(r.templates[0])).toBe('The template UAT uses');
    expect(templateLabel({ id: 'x', name: null, description: null, usedBy: ['a', 'b', 'c'] })).toBe('The template a, b and others use');
    expect(templateChoices(null, []).templates).toEqual([]);
  });

  it('matches a 15-character template ID to its 18-character one', () => {
    const r = templateChoices({ listed: true, templates: [{ id: '1ps5j0000000AbC', name: 'Sales sample' }] }, list);
    expect(r.templates).toHaveLength(1);
    expect(r.templates[0].usedBy).toEqual(['UAT']);
  });

  it('checks a pasted template ID', () => {
    expect(templateIdProblem('')).toBeNull();
    expect(templateIdProblem('1ps5j0000000AbC')).toBeNull();
    expect(templateIdProblem('1ps5j0000000AbCAAK')).toBeNull();
    expect(templateIdProblem('1ps 5j')).toMatch(/15 or 18/);
  });
});
