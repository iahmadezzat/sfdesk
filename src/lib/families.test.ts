import { describe, expect, it } from 'vitest';
import { familyChoicesFor, familyKeys, groupFamilies, linkHint, linkOf, myDomainOf, OTHERS_KEY, parseSandboxes } from './families';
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

const prod = org('admin@acme.com', 'prod', 'acme.my.salesforce.com', { name: 'acme-prod', orgId: '00D5j00000A1cmEEAR', isDevHub: true });
const uat = org('admin@acme.com.uat', 'sandbox', 'acme--uat.sandbox.my.salesforce.com', { name: 'acme-uat', orgId: '00D7a00000UatXYEA2' });
// Another user, and a My Domain from before a rename: only Salesforce's record links it.
const full = org('release@acme.com.full', 'sandbox', 'acmecorp--full.sandbox.my.salesforce.com', { name: 'acme-full', orgId: '00D7a00000FullQEA3' });
// An instance URL without My Domain: the username links it.
const qa = org('admin@acme.com.qa', 'sandbox', 'cs42.salesforce.com', { name: 'acme-qa', orgId: '00D7a00000QaQaQEA4' });
const cart = org('test-a@example.com', 'scratch', 'ruby.scratch.my.salesforce.com', { name: 'cart', devHubUsername: 'admin@acme.com' });
const dev = org('me@dev.example', 'dev', 'me-dev-ed.develop.my.salesforce.com', { name: 'my-dev-ed' });
const globex1 = org('a@globex.com.qa', 'sandbox', 'globex--qa.sandbox.my.salesforce.com', { name: 'globex-qa' });
const globex2 = org('b@globex.com.stage', 'sandbox', 'globex--stage.sandbox.my.salesforce.com', { name: 'globex-stage' });
const lost = org('test-z@example.com', 'scratch', 'calm.scratch.my.salesforce.com', { name: 'lost', devHubUsername: 'gone@hub.example' });
const lost2 = org('test-y@example.com', 'scratch', 'blue.scratch.my.salesforce.com', { name: 'lost2', devHubUsername: 'gone@hub.example' });
const all = [prod, uat, full, qa, cart, dev, globex1, globex2, lost, lost2];

describe('myDomainOf', () => {
  it('reads production and sandbox domains', () => {
    expect(myDomainOf('acme.my.salesforce.com')).toEqual({ name: 'acme', sandbox: null });
    expect(myDomainOf('acme--uat.sandbox.my.salesforce.com')).toEqual({ name: 'acme', sandbox: 'uat' });
    expect(myDomainOf('acme--uat.my.salesforce.com')).toEqual({ name: 'acme', sandbox: 'uat' });
    expect(myDomainOf('acme--uat.cs42.my.salesforce.com')).toEqual({ name: 'acme', sandbox: 'uat' });
    expect(myDomainOf('ACME.my.salesforce.mil')).toEqual({ name: 'acme', sandbox: null });
  });
  it('skips hosts without a My Domain, and scratch orgs', () => {
    expect(myDomainOf('cs42.salesforce.com')).toBeNull();
    expect(myDomainOf('login.salesforce.com')).toBeNull();
    expect(myDomainOf('ruby-flow-4821.scratch.my.salesforce.com')).toBeNull();
    expect(myDomainOf('--odd.my.salesforce.com')).toBeNull();
  });
});

describe('linkOf', () => {
  it('finds each way a connection joins its family', () => {
    expect(linkOf(uat, all, {}, {})).toEqual({ parent: 'admin@acme.com', via: 'domain' });
    expect(linkOf(qa, all, {}, {})).toEqual({ parent: 'admin@acme.com', via: 'username' });
    expect(linkOf(cart, all, {}, {})).toEqual({ parent: 'admin@acme.com', via: 'devhub' });
    expect(linkOf(lost, all, {}, {})).toEqual({ parent: 'hub:gone@hub.example', via: 'devhub' });
    expect(linkOf(globex1, all, {}, {})).toEqual({ parent: 'domain:globex', via: 'domain' });
    expect(linkOf(prod, all, {}, {})).toEqual({ parent: null, via: null });
    expect(linkOf(dev, all, {}, {})).toEqual({ parent: null, via: null });
  });
  it("uses the production org's own list of sandboxes first", () => {
    expect(linkOf(full, all, {}, {})).toEqual({ parent: 'domain:acmecorp', via: 'domain' });
    expect(linkOf(full, all, {}, { '00D7a00000FullQ': 'admin@acme.com' })).toEqual({ parent: 'admin@acme.com', via: 'salesforce' });
  });
  it('lets a choice win, and ignores one naming a removed connection', () => {
    expect(linkOf(uat, all, { 'admin@acme.com.uat': '' }, {})).toEqual({ parent: null, via: 'manual' });
    expect(linkOf(uat, all, { 'admin@acme.com.uat': 'me@dev.example' }, {})).toEqual({ parent: 'me@dev.example', via: 'manual' });
    expect(linkOf(uat, all, { 'admin@acme.com.uat': 'gone@acme.com' }, {})).toEqual({ parent: 'admin@acme.com', via: 'domain' });
  });
  it("doesn't take a username match from a sandbox or a scratch org", () => {
    const sbx = org('x@acme.com.uat.copy', 'sandbox', 'cs1.salesforce.com');
    expect(linkOf(sbx, [...all, sbx], {}, {}).parent).toBeNull();
  });
});

describe('familyKeys', () => {
  it('follows choices up to the top, and breaks loops', () => {
    const other = org('ceo@globex.com', 'prod', 'globex.my.salesforce.com', { name: 'globex-prod' });
    const orgs = [...all, other];
    // globex sandboxes now find their production org.
    expect(familyKeys(orgs, {}, {}).get('a@globex.com.qa')).toBe('ceo@globex.com');
    // Filing acme's production under globex takes its sandboxes along.
    const moved = familyKeys(orgs, { 'admin@acme.com': 'ceo@globex.com' }, {});
    expect(moved.get('admin@acme.com.uat')).toBe('ceo@globex.com');
    expect(moved.get('test-a@example.com')).toBe('ceo@globex.com');
    const loop = familyKeys(orgs, { 'admin@acme.com': 'ceo@globex.com', 'ceo@globex.com': 'admin@acme.com' }, {});
    expect(loop.get('admin@acme.com')).toBe('admin@acme.com');
  });
});

describe('groupFamilies', () => {
  it('lists each family with its head first, and singles last', () => {
    const groups = groupFamilies(all, all, {}, {});
    expect(groups.map((g) => [g.key, g.title, g.note])).toEqual([
      ['admin@acme.com', 'acme-prod', null],
      ['domain:globex', 'globex', 'Production org not connected'],
      ['hub:gone@hub.example', 'gone@hub.example', 'Dev Hub not connected'],
      [OTHERS_KEY, 'Other connections', null],
    ]);
    expect(groups[0].rows.map((o) => o.name)).toEqual(['acme-prod', 'acme-uat', 'acme-qa', 'cart']);
    // acme-full's My Domain doesn't match and it's alone under acmecorp, my-dev-ed has no family.
    expect(groups[3].rows.map((o) => o.name)).toEqual(['acme-full', 'my-dev-ed']);
  });
  it("joins acme-full once acme's production org lists it", () => {
    const groups = groupFamilies(all, all, {}, { '00D7a00000FullQ': 'admin@acme.com' });
    expect(groups[0].rows.map((o) => o.name)).toEqual(['acme-prod', 'acme-uat', 'acme-full', 'acme-qa', 'cart']);
  });
  it('keeps families from every connection when only some are shown', () => {
    const groups = groupFamilies(all, [uat, dev], {}, {});
    expect(groups.map((g) => g.key)).toEqual(['admin@acme.com', OTHERS_KEY]);
    expect(groups[0].rows).toEqual([uat]);
    expect(groups[0].head).toBe(prod);
  });
});

describe('familyChoicesFor', () => {
  it('offers production and Developer Edition orgs, never its own members', () => {
    expect(familyChoicesFor(uat, all, {}, {}).map((o) => o.name)).toEqual(['acme-prod', 'my-dev-ed']);
    const devUnderProd = { 'me@dev.example': 'admin@acme.com' };
    expect(familyChoicesFor(prod, all, devUnderProd, {}).map((o) => o.name)).toEqual([]);
  });
});

describe('parseSandboxes', () => {
  it("reads SandboxProcess and skips deleted sandboxes", () => {
    const result = {
      records: [
        { SandboxName: 'uat', SandboxOrganization: '00D7a00000UatXY', Status: 'Completed' },
        { SandboxName: 'old', SandboxOrganization: '00D7a00000OldXY', Status: 'Deleted' },
        { SandboxName: 'new', SandboxOrganization: null, Status: 'Processing' },
        { SandboxName: 'long', SandboxOrganization: '00D7a00000FullQEA3', Status: 'Completed' },
      ],
    };
    expect(parseSandboxes(result)).toEqual(['00D7a00000UatXY', '00D7a00000FullQ']);
    expect(parseSandboxes(null)).toEqual([]);
    expect(parseSandboxes({ records: 'x' })).toEqual([]);
  });
});

describe('linkHint', () => {
  it('says how the family was found', () => {
    expect(linkHint(uat, linkOf(uat, all, {}, {}), prod)).toBe('Its My Domain (acme--uat) is a sandbox of acme-prod.');
    expect(linkHint(qa, linkOf(qa, all, {}, {}), prod)).toBe('Its username is admin@acme.com with .qa added, the way sandboxes copy users.');
    expect(linkHint(lost, linkOf(lost, all, {}, {}), null)).toBe("Made by the Dev Hub gone@hub.example, which isn't connected here.");
    expect(linkHint(prod, linkOf(prod, all, {}, {}), null)).toMatch(/^Heads its own family/);
  });
});
