import { describe, expect, it } from 'vitest';
import { canSignInAgain, connectionStatus, isLiveScratch, linkCommand, mergeKnownStatus, nameBreaks, nameList, noticeName, normalizeOrgs, openCommand, pickerGroups, relTime, recentAfterSwitch, recentAfterUse, recentOrgs, removableAlias, scratchDeleteBlock, slug, sortOrgs, startPage, targetFits, DAY } from './orgs';
import type { Org } from './types';

const NOW = new Date(2026, 10, 30, 12, 0, 0).getTime(); // Nov 30, 2026, local time
const settings = { categories: {}, lastUsed: {} };
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();

describe('connectionStatus', () => {
  it('maps the strings sf uses', () => {
    expect(connectionStatus('Connected').status).toBe('connected');
    expect(connectionStatus('Unknown').status).toBe('unknown');
    expect(connectionStatus(undefined).status).toBe('unknown');
    expect(connectionStatus('RefreshTokenAuthError').status).toBe('relogin');
    expect(connectionStatus('INVALID_SESSION_ID').status).toBe('relogin');
    expect(connectionStatus('expired access/refresh token').status).toBe('relogin');
    expect(connectionStatus('Down (Maintenance)')).toEqual({ status: 'down', label: 'Down for maintenance' });
    expect(connectionStatus('Bad Response').status).toBe('down');
    expect(connectionStatus('ENOTFOUND').status).toBe('down');
    expect(connectionStatus('Something new')).toEqual({ status: 'down', label: "Can't connect" });
  });
});

describe('normalizeOrgs', () => {
  const result = {
    nonScratchOrgs: [
      { username: 'admin@acme.example', alias: 'acme-prod', orgId: '00D1', instanceUrl: 'https://acme.my.salesforce.com', connectedStatus: 'Connected', isDefaultUsername: true, lastUsed: iso(0.1) },
      { username: 'hub@acme.example', alias: 'devhub', instanceUrl: 'https://acme-hub.my.salesforce.com', connectedStatus: 'Connected', isDevHub: true, isDefaultDevHubUsername: true, usesJwt: true, lastUsed: iso(1) },
      { username: 'admin@acme.example.uat', alias: 'acme-uat', instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com', isSandbox: true, connectedStatus: 'RefreshTokenAuthError', lastUsed: iso(12) },
      { username: 'me@dev.example', instanceUrl: 'https://me-dev-ed.develop.my.salesforce.com', connectedStatus: 'Connected', lastUsed: iso(143) },
      { username: 'learner@pg.example', alias: 'pg', instanceUrl: 'https://fox.trailblaze.my.salesforce.com', connectedStatus: 'Down (Maintenance)', lastUsed: iso(4) },
    ],
    scratchOrgs: [
      { username: 'test-a@example.com', alias: 'cart', instanceUrl: 'https://ruby.scratch.my.salesforce.com', status: 'Active', expirationDate: '2026-12-02', devHubUsername: 'hub@acme.example', isScratch: true },
      { username: 'test-b@example.com', alias: 'login', instanceUrl: 'https://calm.scratch.my.salesforce.com', status: 'Active', expirationDate: '2026-11-21', isScratch: true },
      { username: 'test-c@example.com', alias: 'later', status: 'Active', expirationDate: '2026-12-20', isScratch: true },
    ],
    // The same org again in another bucket must not show twice.
    devHubs: [{ username: 'hub@acme.example' }],
    other: [{ username: 'admin@acme.example' }],
  };
  const orgs = normalizeOrgs(result, settings, NOW);
  const by = (u: string) => orgs.find((o) => o.username === u)!;

  it('keeps one row per username', () => {
    expect(orgs).toHaveLength(8);
  });

  it('detects the kind from flags and domains', () => {
    expect(by('admin@acme.example').kind).toBe('prod');
    expect(by('admin@acme.example.uat').kind).toBe('sandbox');
    expect(by('me@dev.example').kind).toBe('dev');
    expect(by('learner@pg.example').kind).toBe('dev');
    expect(by('learner@pg.example').sub).toBe('Trailhead Playground');
    expect(by('test-a@example.com').kind).toBe('scratch');
  });

  it('derives status labels', () => {
    expect(by('admin@acme.example').status).toBe('connected');
    expect(by('admin@acme.example.uat').status).toBe('relogin');
    expect(by('me@dev.example')).toMatchObject({ status: 'stale', statusLabel: 'Unused 143 days' });
    expect(by('learner@pg.example')).toMatchObject({ status: 'down', statusLabel: 'Down for maintenance' });
    expect(by('test-a@example.com')).toMatchObject({ status: 'expiring', statusLabel: 'Expires in 2 days', sub: 'Expires Dec 2' });
    expect(by('test-b@example.com')).toMatchObject({ status: 'expired', sub: 'Expired Nov 21' });
    expect(by('test-c@example.com').status).toBe('connected');
  });

  it('reads defaults, Dev Hub and sign-in method', () => {
    expect(by('admin@acme.example').isDefault).toBe(true);
    expect(by('hub@acme.example')).toMatchObject({ isDevHub: true, isDevHubDefault: true, auth: 'JWT certificate', sub: 'Dev Hub enabled' });
    expect(by('test-a@example.com').auth).toBe('Created by a Dev Hub');
  });

  it('falls back to the username when there is no alias', () => {
    expect(by('me@dev.example')).toMatchObject({ name: 'me@dev.example', target: 'me@dev.example', alias: null });
  });

  it('reaches an org by a URL used as its name, and by username when the name has other symbols', () => {
    const url = 'https://mantrac--mantracdsc.sandbox.lightning.force.com/';
    const odd = normalizeOrgs(
      {
        nonScratchOrgs: [
          { username: 'admin@mantrac.example.dsc', alias: url, instanceUrl: 'https://mantrac--mantracdsc.sandbox.my.salesforce.com', isSandbox: true },
          { username: 'admin@acme.example.uat', alias: 'Acme (UAT)', instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com', isSandbox: true },
        ],
      },
      settings,
      NOW,
    );
    expect(odd[0]).toMatchObject({ name: url, target: url });
    expect(odd[1]).toMatchObject({ name: 'Acme (UAT)', target: 'admin@acme.example.uat' });
  });

  it('applies category overrides only to production and developer orgs', () => {
    const over = normalizeOrgs(result, { categories: { 'admin@acme.example': 'dev', 'admin@acme.example.uat': 'dev' }, lastUsed: {} }, NOW);
    expect(over.find((o) => o.username === 'admin@acme.example')).toMatchObject({ kind: 'dev', detectedKind: 'prod' });
    expect(over.find((o) => o.username === 'admin@acme.example.uat')!.kind).toBe('sandbox');
  });

  it('uses sfDesk’s own last-used time when it is newer', () => {
    const recent = normalizeOrgs(result, { categories: {}, lastUsed: { 'me@dev.example': NOW - 60_000 } }, NOW);
    expect(recent.find((o) => o.username === 'me@dev.example')!.status).toBe('connected');
  });

  it('handles empty and odd input', () => {
    expect(normalizeOrgs(null, settings, NOW)).toEqual([]);
    expect(normalizeOrgs({ nonScratchOrgs: [{ alias: 'no-username' }] }, settings, NOW)).toEqual([]);
  });

  it('offers signing in again only where it can help', () => {
    const orgs = normalizeOrgs(result, settings, NOW);
    const can = (u: string) => canSignInAgain(orgs.find((o) => o.username === u)!);
    expect(can('admin@acme.example')).toBe(false); // connected
    expect(can('me@dev.example')).toBe(false); // connected, only unused for a while
    expect(can('admin@acme.example.uat')).toBe(true); // needs sign-in
    expect(can('learner@pg.example')).toBe(true); // unreachable
    expect(can('test-b@example.com')).toBe(false); // scratch org
  });

  it('sorts by each column, with ties in name order', () => {
    const orgs = normalizeOrgs(result, settings, NOW);
    const names = (key: Parameters<typeof sortOrgs>[1]['key'], dir: 'asc' | 'desc') => sortOrgs(orgs, { key, dir }).map((o) => o.name);
    expect(names('name', 'asc').slice(0, 3)).toEqual(['acme-prod', 'acme-uat', 'cart']);
    expect(names('name', 'desc')[0]).toBe('pg');
    expect(names('status', 'asc').slice(0, 2)).toEqual(['acme-uat', 'login']);
    expect(names('used', 'desc')[0]).toBe('acme-prod');
    expect(names('type', 'asc')[0]).toBe('acme-prod');
    expect(names('type', 'desc').slice(-1)[0]).toBe('acme-prod');
  });
});

describe('mergeKnownStatus', () => {
  it('keeps a known status when the quick list has none', () => {
    const known = normalizeOrgs({ nonScratchOrgs: [{ username: 'a@x', connectedStatus: 'RefreshTokenAuthError' }] }, settings, NOW);
    const quick = normalizeOrgs({ nonScratchOrgs: [{ username: 'a@x' }] }, settings, NOW);
    expect(mergeKnownStatus(quick, known)[0].status).toBe('relogin');
  });
});

describe('helpers', () => {
  it('lists names for messages', () => {
    expect(nameList([])).toBe('');
    expect(nameList(['a'])).toBe('a');
    expect(nameList(['a', 'b'])).toBe('a and b');
    expect(nameList(['a', 'b', 'c'])).toBe('a, b and c');
    expect(nameList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c and 2 more');
  });

  it('slugs aliases', () => {
    expect(slug('  Acme UAT!  ')).toBe('Acme-UAT');
    expect(slug('--x')).toBe('x');
    expect(slug('')).toBe('');
  });

  it('formats relative times', () => {
    expect(relTime(NOW - 10_000, NOW)).toBe('Just now');
    expect(relTime(NOW - 5 * 60_000, NOW)).toBe('5 min ago');
    expect(relTime(NOW - 3 * 3_600_000, NOW)).toBe('3 hours ago');
    expect(relTime(NOW - 1.2 * DAY, NOW)).toBe('Yesterday');
    expect(relTime(NOW - 12 * DAY, NOW)).toBe('12 days ago');
    expect(relTime(new Date(2026, 6, 10).getTime(), NOW)).toBe('Jul 10');
    expect(relTime(new Date(2025, 6, 10).getTime(), NOW)).toBe('Jul 10, 2025');
    expect(relTime(null, NOW)).toBe('Never');
  });
});

describe('nameBreaks', () => {
  it('breaks names at natural points only', () => {
    expect(nameBreaks('MountainView3')).toEqual(['Mountain', 'View', '3']);
    expect(nameBreaks('acme-prod')).toEqual(['acme-', 'prod']);
    expect(nameBreaks('feature_cart.v2')).toEqual(['feature_', 'cart.', 'v', '2']);
    expect(nameBreaks('UAT')).toEqual(['UAT']);
    expect(nameBreaks('trailing-')).toEqual(['trailing-']);
    expect(nameBreaks('')).toEqual(['']);
  });
});

describe('the connection picker', () => {
  const org = (username: string, alias: string | null, kind: Org['kind'], statusLabel = 'Connected'): Org => ({
    username,
    alias,
    name: alias ?? username,
    target: alias ?? username,
    orgId: '00D',
    instanceUrl: 'https://x.my.salesforce.com',
    instanceHost: 'x.my.salesforce.com',
    kind,
    detectedKind: kind,
    sub: '',
    status: 'connected',
    statusLabel,
    signedIn: true,
    lastUsedMs: null,
    isDefault: false,
    isDevHubDefault: false,
    isDevHub: false,
    auth: 'web',
    expirationDate: null,
    devHubUsername: null,
    tracksSource: false,
  });
  const orgs = [
    org('admin@albaik.dev', 'ALBAIK Dev', 'sandbox'),
    org('admin@amwaj.com', 'Amwaj', 'prod'),
    org('admin@apexphi.com', 'Apexphi', 'prod'),
    org('admin@apexphi.com.test', 'ApexphiTest', 'sandbox'),
    org('me@devops.example', 'DevOpsCenter', 'dev', 'Needs sign-in'),
    org('lh@lh.example', null, 'prod'),
  ];
  const names = (q: string) => pickerGroups(orgs, q).flatMap((g) => g.rows.map((r) => r.org.name));

  it('keeps every connection in order when nothing is typed', () => {
    expect(names('')).toEqual(orgs.map((o) => o.name));
    expect(names('   ')).toHaveLength(orgs.length);
  });

  it('finds names as typed, best match first, ignoring case', () => {
    expect(names('apexphi')).toEqual(['Apexphi', 'ApexphiTest']);
    expect(names('AMW')).toEqual(['Amwaj']);
    expect(names('dev')[0]).toBe('DevOpsCenter');
  });

  it('finds letters in order at word starts, like ⌘K', () => {
    expect(names('apt')).toEqual(['ApexphiTest']);
    expect(names('doc')).toEqual(['DevOpsCenter']);
  });

  it('finds the username, type and status as words', () => {
    expect(names('amwaj.com')).toEqual(['Amwaj']);
    expect(names('sandbox')).toEqual(['ALBAIK Dev', 'ApexphiTest']);
    expect(names('sign-in')).toEqual(['DevOpsCenter']);
    expect(names('lh@lh')).toEqual(['lh@lh.example']);
  });

  it('needs every word to match, and marks the letters of the name that did', () => {
    expect(names('apexphi sandbox')).toEqual(['ApexphiTest']);
    expect(names('zzz')).toEqual([]);
    expect(pickerGroups(orgs, 'apt')[0].rows[0].hits).toEqual([0, 1, 7]);
  });

  const groups = (q: string, recent: string[]) => pickerGroups(orgs, q, recent).map((g) => [g.title, g.rows.map((r) => r.org.name)]);

  it('puts the recent connections first, newest first, without repeating them', () => {
    expect(groups('', ['me@devops.example', 'admin@amwaj.com'])).toEqual([
      ['Recent', ['DevOpsCenter', 'Amwaj']],
      ['Other connections', ['ALBAIK Dev', 'Apexphi', 'ApexphiTest', 'lh@lh.example']],
    ]);
  });

  it('has one group without recent connections, or once something is typed', () => {
    expect(groups('', [])).toHaveLength(1);
    expect(groups('', ['signed@out.example'])).toHaveLength(1);
    expect(groups('apexphi', ['admin@apexphi.com.test'])).toEqual([['Other connections', ['Apexphi', 'ApexphiTest']]]);
    expect(groups('zzz', ['admin@amwaj.com'])).toEqual([]);
  });

  const used = { activeUsername: 'admin@apexphi.com', lastUsed: {}, recentConnections: [] as string[] };

  it('offers the last three connections, without the active one', () => {
    const recentConnections = ['admin@apexphi.com', 'lh@lh.example', 'gone@acme.example', 'admin@amwaj.com', 'admin@albaik.dev', 'me@devops.example'];
    expect(recentOrgs(orgs, { ...used, recentConnections })).toEqual(['lh@lh.example', 'admin@amwaj.com', 'admin@albaik.dev']);
  });

  it('fills up with the connections sfDesk used last', () => {
    const lastUsed = { 'admin@amwaj.com': 5, 'me@devops.example': 9, 'admin@apexphi.com': 20, 'lh@lh.example': 1 };
    expect(recentOrgs(orgs, { ...used, lastUsed })).toEqual(['me@devops.example', 'admin@amwaj.com', 'lh@lh.example']);
    expect(recentOrgs(orgs, { ...used, lastUsed, recentConnections: ['admin@amwaj.com'] })).toEqual(['admin@amwaj.com', 'me@devops.example', 'lh@lh.example']);
  });

  it('leaves out expired scratch orgs, and offers none in a short list', () => {
    const recentConnections = ['me@devops.example', 'admin@amwaj.com'];
    const expired = orgs.map((o) => (o.name === 'DevOpsCenter' ? { ...o, status: 'expired' as const } : o));
    expect(recentOrgs(expired, { ...used, recentConnections })).toEqual(['admin@amwaj.com']);
    expect(recentOrgs(orgs.slice(1), { ...used, recentConnections })).toEqual([]);
  });

  it('remembers the connection a switch leaves behind the new one', () => {
    expect(recentAfterSwitch([], 'a', 'b')).toEqual(['b', 'a']);
    expect(recentAfterSwitch(['b', 'a', 'c'], 'b', 'c')).toEqual(['c', 'b', 'a']);
    expect(recentAfterSwitch(['a'], null, 'b')).toEqual(['b', 'a']);
    // Opened without switching to it, then a switch: the one that was active is newer.
    expect(recentAfterSwitch(recentAfterUse(['a'], 'x'), 'a', 'b')).toEqual(['b', 'a', 'x']);
  });
});

describe('deleting a scratch org', () => {
  it('is for scratch orgs that have not expired', () => {
    expect(isLiveScratch({ kind: 'scratch', status: 'connected' })).toBe(true);
    expect(isLiveScratch({ kind: 'scratch', status: 'down' })).toBe(true);
    expect(isLiveScratch({ kind: 'scratch', status: 'expired' })).toBe(false);
    expect(isLiveScratch({ kind: 'sandbox', status: 'connected' })).toBe(false);
    expect(isLiveScratch({ kind: 'prod', status: 'connected' })).toBe(false);
  });

  it('needs its Dev Hub to be a connection that is signed in', () => {
    const hub = { username: 'DevHub@acme.example', name: 'acme-hub', status: 'connected' as const };
    const o = { devHubUsername: 'devhub@acme.example' };
    expect(scratchDeleteBlock(o, [hub])).toBeNull();
    // Not checked yet, or unused for a while: worth a try.
    expect(scratchDeleteBlock(o, [{ ...hub, status: 'unknown' }])).toBeNull();
    expect(scratchDeleteBlock(o, [{ ...hub, status: 'relogin' }])).toMatch(/acme-hub, again/);
    expect(scratchDeleteBlock(o, [])).toMatch(/devhub@acme\.example, isn’t one of your connections/);
    expect(scratchDeleteBlock({ devHubUsername: null }, [hub])).toMatch(/which Dev Hub/);
  });
});

describe('targetFits', () => {
  it('takes the names the core takes', () => {
    expect(targetFits('acme-prod')).toBe(true);
    expect(targetFits('admin+uat@acme.example.com.uat')).toBe(true);
    expect(targetFits('MMHD XP')).toBe(true);
    expect(targetFits('https://mantrac--mantracdsc.sandbox.lightning.force.com/')).toBe(true);
    expect(targetFits('')).toBe(false);
    expect(targetFits('-rf')).toBe(false);
    expect(targetFits(' acme')).toBe(false);
    expect(targetFits('acme ')).toBe(false);
    expect(targetFits('Acme (UAT)')).toBe(false);
    expect(targetFits('a&b')).toBe(false);
    expect(targetFits('https://a/?x=1')).toBe(false);
    expect(targetFits('a\tb')).toBe(false);
    expect(targetFits('a'.repeat(256))).toBe(false);
  });
});

describe('removableAlias', () => {
  it('gives the old name a rename can remove', () => {
    expect(removableAlias({ alias: 'acme-uat' })).toBe('acme-uat');
    expect(removableAlias({ alias: 'https://acme--uat.sandbox.lightning.force.com/' })).toBe('https://acme--uat.sandbox.lightning.force.com/');
    expect(removableAlias({ alias: 'Acme (UAT)' })).toBeNull();
    expect(removableAlias({ alias: null })).toBeNull();
  });
});

describe('noticeName', () => {
  it('uses the username for names a notification would show as a link', () => {
    expect(noticeName('feature-cart', 'test-a@example.com')).toBe('feature-cart');
    expect(noticeName('MMHD XP', 'test-a@example.com')).toBe('MMHD XP');
    expect(noticeName('https://ruby.scratch.my.salesforce.com/', 'test-a@example.com')).toBe('test-a@example.com');
    expect(noticeName('Cart (QA)', 'test-a@example.com')).toBe('test-a@example.com');
  });
});

describe('openCommand', () => {
  it('leaves the landing page to Salesforce, and names the home page when asked', () => {
    expect(openCommand('dev')).toBe('sf org open --target-org dev');
    expect(openCommand('dev', 'landing', true)).toBe('sf org open --target-org dev --private');
    expect(openCommand('dev', 'home')).toBe('sf org open --target-org dev --path lightning/page/home');
    expect(openCommand('dev', 'home', true)).toBe('sf org open --target-org dev --path lightning/page/home --private');
  });
  it('opens the Setup pages it is asked for', () => {
    expect(openCommand('dev', 'setup')).toBe('sf org open --target-org dev --path lightning/setup/SetupOneHome/home');
    expect(openCommand('dev', 'health')).toBe('sf org open --target-org dev --path lightning/setup/HealthCheck/home');
    expect(openCommand('dev', 'deploys')).toBe('sf org open --target-org dev --path lightning/setup/DeployStatus/home');
  });
  it('quotes a connection name with a space, so a pasted copy still works', () => {
    expect(openCommand('MMHD XP')).toBe('sf org open --target-org "MMHD XP"');
    expect(openCommand('MMHD XP', 'home')).toBe('sf org open --target-org "MMHD XP" --path lightning/page/home');
  });
});

describe('linkCommand', () => {
  it('asks for the link to the page the org would open on', () => {
    expect(linkCommand('dev')).toBe('sf org open --target-org dev --url-only');
    expect(linkCommand('dev', startPage({ kind: 'scratch' }))).toBe('sf org open --target-org dev --path lightning/page/home --url-only');
    expect(linkCommand('MMHD XP')).toBe('sf org open --target-org "MMHD XP" --url-only');
  });
});

describe('startPage', () => {
  it('opens scratch orgs on the home page, so they skip Setup', () => {
    expect(startPage({ kind: 'scratch' })).toBe('home');
  });
  it('opens every other org on its own landing page', () => {
    expect(startPage({ kind: 'prod' })).toBe('landing');
    expect(startPage({ kind: 'sandbox' })).toBe('landing');
    expect(startPage({ kind: 'dev' })).toBe('landing');
  });
});
