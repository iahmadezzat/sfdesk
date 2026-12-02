// Scratch org pools for the browser preview: two pools on the pretend Dev Hub, one
// a org short and with an org about to expire, filling with a few seconds per org,
// and Dev Hub limits that go down as orgs are made.
//
// URL switches:
//   ?pools=0     start without pools
//   ?limits=low  the Dev Hub can make only one more scratch org today

import type { Backend } from './backend';
import type { RawOrg } from './orgs';
import type { Pool } from './pools';
import type { Ran, SfError } from './types';

/** The mock's org shape (see mock.ts). */
export type PoolMockOrg = RawOrg & { username: string; scratch?: boolean; health: string };

const HUB = 'devhub@acme.example';

const scratchOrg = (alias: string, username: string, expires: string, lastUsed?: string): PoolMockOrg => ({
  username,
  alias,
  orgId: `00DDn00000${username.slice(5, 9).toUpperCase()}EAP`,
  instanceUrl: `https://${alias}-${username.slice(5, 9)}.scratch.my.salesforce.com`,
  scratch: true,
  status: 'Active',
  expirationDate: expires,
  devHubUsername: HUB,
  health: 'Connected',
  lastUsed,
});

/** Pool orgs nobody took yet, and one more scratch org that expires soon. */
export function poolSeedOrgs(day: (offset: number) => string, ago: (days: number) => string): PoolMockOrg[] {
  if (new URLSearchParams(window.location.search).get('pools') === '0') return [scratchOrg('bugfix-1182', 'test-bx81fq2c@example.com', day(1), ago(0.4))];
  return [
    scratchOrg('pool-qa-1', 'test-pq1x8m2a@example.com', day(6)),
    scratchOrg('pool-qa-2', 'test-pq2k4n7b@example.com', day(1)),
    scratchOrg('pool-pkg-1', 'test-pk1d9s3c@example.com', day(9)),
    scratchOrg('pool-pkg-2', 'test-pk2w5r8e@example.com', day(11)),
    scratchOrg('bugfix-1182', 'test-bx81fq2c@example.com', day(1), ago(0.4)),
  ];
}

function seedPools(): Pool[] {
  if (new URLSearchParams(window.location.search).get('pools') === '0') return [];
  return [
    {
      id: 'pqa',
      name: 'QA',
      hub: HUB,
      definition: { edition: 'Developer', features: ['API', 'AuthorApex', 'Communities'], settings: { communitiesSettings: { enableNetworksEnabled: true } } },
      fileName: null,
      days: 7,
      size: 3,
      prefix: 'pool-qa',
      members: ['test-pq1x8m2a@example.com', 'test-pq2k4n7b@example.com'],
    },
    {
      id: 'ppkg',
      name: 'Packaging',
      hub: HUB,
      definition: { orgName: 'Acme Packaging', edition: 'Enterprise', features: ['EnableSetPasswordInApi', 'PersonAccounts'], settings: { lightningExperienceSettings: { enableS1DesktopEnabled: true } } },
      fileName: 'project-scratch-def.json',
      days: 14,
      size: 2,
      prefix: 'pool-pkg',
      members: ['test-pk1d9s3c@example.com', 'test-pk2w5r8e@example.com'],
    },
  ];
}

interface Host {
  orgs(): PoolMockOrg[];
  setOrgs(next: PoolMockOrg[]): void;
  find(target: string): PoolMockOrg;
  day(offset: number): string;
  fail(message: string, name?: string): never;
}

type PoolCalls = Pick<Backend, 'poolsList' | 'poolSave' | 'poolDelete' | 'poolTake' | 'poolForget' | 'poolCreateOrg' | 'poolFillStop' | 'poolDeleteOrg' | 'expiryNotify'>;

export function mockPools(host: Host): { calls: PoolCalls; limits(username: string, rows: { name: string; max: number; remaining: number }[]): { name: string; max: number; remaining: number }[] } {
  let pools = seedPools();
  let created = 0;
  let deleted = 0;
  let stopped = false;
  const low = new URLSearchParams(window.location.search).get('limits') === 'low';
  const copy = () => pools.map((p) => ({ ...p, members: [...p.members] }));
  const find = (id: string) => pools.find((p) => p.id === id) ?? host.fail('That pool isn’t there any more.');
  const pause = async (ms: number) => {
    for (let t = 0; t < ms; t += 100) {
      await new Promise((r) => setTimeout(r, 100));
      if (stopped) {
        const e: SfError = { kind: 'cancelled', message: 'Cancelled.', name: null };
        throw e;
      }
    }
  };
  const dailyLeft = () => (low ? 1 : 151) - created;
  const activeLeft = () => (low ? 4 : 28) - created + deleted;

  const calls: PoolCalls = {
    poolsList: async () => copy(),
    async poolSave(input) {
      await new Promise((r) => setTimeout(r, 250));
      const others = pools.filter((p) => p.id !== input.id);
      if (others.some((p) => p.name.toLowerCase() === input.name.trim().toLowerCase())) host.fail(`There is already a pool called ${input.name.trim()}.`);
      if (others.some((p) => p.prefix.toLowerCase() === input.prefix.trim().toLowerCase())) host.fail('Another pool already names its orgs that way. Pick another start.');
      const existing = input.id ? find(input.id) : null;
      const pool: Pool = { ...input, name: input.name.trim(), prefix: input.prefix.trim(), id: existing?.id ?? `p${Date.now().toString(16)}`, members: existing?.members ?? [] };
      pools = existing ? pools.map((p) => (p.id === pool.id ? pool : p)) : [...pools, pool];
      return copy();
    },
    async poolDelete(id) {
      pools = pools.filter((p) => p.id !== id);
      return copy();
    },
    async poolTake(id, username) {
      const p = find(id);
      if (!p.members.includes(username)) host.fail('That org isn’t in this pool any more.');
      p.members = p.members.filter((m) => m !== username);
      return copy();
    },
    async poolForget(usernames) {
      for (const p of pools) p.members = p.members.filter((m) => !usernames.includes(m));
      return copy();
    },
    async poolCreateOrg(id, alias, replacing): Promise<Ran> {
      const p = find(id);
      const num = alias.startsWith(`${p.prefix}-`) ? alias.slice(p.prefix.length + 1) : '';
      if (!/^[1-9][0-9]{0,3}$/.test(num)) host.fail(`Orgs in this pool are named ${p.prefix}-1, ${p.prefix}-2 and so on.`);
      const extra = replacing && p.members.includes(replacing) ? 1 : 0;
      if (p.members.length >= p.size + extra) host.fail('This pool already has all its orgs.');
      const hub = host.find(p.hub);
      if (!hub.isDevHub) host.fail(`${p.hub} is not a Dev Hub. Turn on Dev Hub in its Setup first.`, 'NotADevHubError');
      const command = `sf org create scratch --target-dev-hub ${p.hub} --definition-file scratch-def.json --duration-days ${p.days} --alias ${alias} --wait 15 --json`;
      stopped = false;
      const ms = 3000 + Math.round(Math.random() * 1500);
      await pause(ms);
      if (dailyLeft() <= 0) host.fail('The signup request failed because this organization has reached its daily scratch org signup limit.', 'LIMIT_EXCEEDED');
      const feats = Array.isArray(p.definition.features) ? (p.definition.features as string[]) : [];
      const bad = feats.find((f) => /^fail/i.test(f));
      if (bad) host.fail(`The feature ${bad} isn't available for this edition.`, 'ScratchOrgInfoError');
      const n = Date.now().toString(36).slice(-6);
      const o: PoolMockOrg = {
        username: `test-${n}@example.com`,
        alias,
        orgId: `00DDn00000${n.toUpperCase().slice(0, 4)}EAP`,
        instanceUrl: `https://pool-${n}.scratch.my.salesforce.com`,
        scratch: true,
        status: 'Active',
        expirationDate: host.day(p.days),
        devHubUsername: hub.username,
        health: 'Connected',
      };
      host.setOrgs([...host.orgs(), o]);
      created++;
      // Like the core: the pool may have been deleted while the org was being made.
      pools.find((x) => x.id === id)?.members.push(o.username);
      return { command, ms, result: { username: o.username, orgId: o.orgId } };
    },
    poolFillStop: async () => {
      stopped = true;
    },
    async poolDeleteOrg(id, username): Promise<Ran> {
      const p = find(id);
      if (!p.members.includes(username)) host.fail('That org isn’t in this pool any more.');
      await new Promise((r) => setTimeout(r, 1400));
      const o = host.find(username);
      host.setOrgs(host.orgs().filter((x) => x !== o));
      for (const x of pools) x.members = x.members.filter((m) => m !== username);
      deleted++;
      return { command: `sf org delete scratch --target-org ${username} --no-prompt --json`, ms: 1400, result: { username, orgId: o.orgId } };
    },
    // The preview has no system notifications.
    expiryNotify: async () => {},
  };

  return {
    calls,
    limits(username, rows) {
      if (username !== HUB) return rows;
      return rows.map((r) => {
        if (r.name === 'DailyScratchOrgs') return { ...r, remaining: Math.max(0, dailyLeft()) };
        if (r.name === 'ActiveScratchOrgs') return { ...r, remaining: Math.max(0, activeLeft()) };
        return r;
      });
    },
  };
}
