// Scratch org pools: a few scratch orgs kept ready, so one is there the moment it's
// needed. Pure helpers for showing, filling and taking from a pool. The Rust core
// (src-tauri/src/pools.rs) keeps the pools and checks every value again.

import { DAY, parseDay, slug } from './orgs';
import { editionFromText, EDITIONS } from './scratch';
import type { Org } from './types';

export interface Pool {
  id: string;
  name: string;
  /** The Dev Hub's username. */
  hub: string;
  /** The scratch org definition sf receives. */
  definition: Record<string, unknown>;
  /** The definition file the pool was made from, as a reminder. */
  fileName: string | null;
  days: number;
  /** How many orgs to keep ready, 1 to 10. */
  size: number;
  /** Orgs are named `<prefix>-1`, `<prefix>-2` and so on. */
  prefix: string;
  /** Usernames of the ready orgs. */
  members: string[];
}

/** A pool as the edit form saves it. `id` is null for a new pool. */
export type PoolInput = Omit<Pool, 'id' | 'members'> & { id: string | null };

export const MAX_POOL_SIZE = 10;
export const MAX_POOLS = 20;

/** Calendar days until a date like "2026-12-03": 0 is today, negative is past. Null without a date. */
export function daysLeft(date: string | null | undefined, nowMs: number): number | null {
  const d = parseDay(date);
  if (!d) return null;
  const now = new Date(nowMs);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((d.getTime() - today) / DAY);
}

/** "Expires today", "Expires tomorrow", "Expires in 6 days", "Expired". */
export function expiresText(days: number | null): string {
  if (days === null) return 'Expiry unknown';
  if (days < 0) return 'Expired';
  if (days === 0) return 'Expires today';
  if (days === 1) return 'Expires tomorrow';
  return `Expires in ${days} days`;
}

/** A pool org about to expire can be replaced: a new one is made, then the old one deleted. */
export const REPLACE_DAYS = 1;

export interface PoolOrg {
  username: string;
  /** The connection, once the org list has it. */
  org: Org | null;
  name: string;
  daysLeft: number | null;
}

/** A pool's orgs that can be handed out, soonest to expire last, and how many are missing. */
export function poolState(pool: Pool, orgs: Org[], nowMs: number): { ready: PoolOrg[]; short: number } {
  const byUser = new Map(orgs.map((o) => [o.username, o]));
  const ready: PoolOrg[] = [];
  for (const u of pool.members) {
    const org = byUser.get(u) ?? null;
    if (org?.status === 'expired') continue;
    const left = daysLeft(org?.expirationDate, nowMs);
    if (left !== null && left < 0) continue;
    ready.push({ username: u, org, name: org?.name ?? u, daysLeft: left });
  }
  ready.sort((a, b) => (b.daysLeft ?? -1) - (a.daysLeft ?? -1) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { ready, short: Math.max(0, pool.size - ready.length) };
}

/** The org "Take one" hands out: the ready one that expires last. */
export function pickToTake(ready: PoolOrg[]): PoolOrg | null {
  let best: PoolOrg | null = null;
  for (const r of ready) {
    if (!r.org) continue;
    if (!best || (r.daysLeft ?? -1) > (best.daysLeft ?? -1)) best = r;
  }
  return best;
}

/** Pool orgs to drop: they expired, or were deleted or removed outside sfDesk. */
export function poolsToForget(pools: Pool[], orgs: Org[]): string[] {
  const byUser = new Map(orgs.map((o) => [o.username, o]));
  return pools.flatMap((p) => p.members.filter((u) => !byUser.has(u) || byUser.get(u)?.status === 'expired'));
}

/** The next `n` aliases for a pool, `<prefix>-1` upward, skipping names already in use. */
export function nextAliases(prefix: string, taken: Iterable<string | null>, n: number): string[] {
  const used = new Set<string>();
  for (const a of taken) if (a) used.add(a.toLowerCase());
  const out: string[] = [];
  for (let i = 1; out.length < n && i <= 9999; i++) {
    const a = `${prefix}-${i}`;
    if (!used.has(a.toLowerCase())) out.push(a);
  }
  return out;
}

/** One of the Dev Hub's scratch org limits. */
export interface HubLimit {
  max: number;
  remaining: number;
}

export interface FillCheck {
  daily: HubLimit | null;
  active: HubLimit | null;
  /** Why filling can't start, or null when it can. */
  problem: string | null;
}

const limitOf = (rows: unknown, name: string): HubLimit | null => {
  if (!Array.isArray(rows)) return null;
  const r = rows.find((x) => x && typeof x === 'object' && (x as { name?: unknown }).name === name) as { max?: unknown; remaining?: unknown } | undefined;
  const max = Number(r?.max);
  const remaining = Number(r?.remaining);
  return r && Number.isFinite(max) && Number.isFinite(remaining) ? { max, remaining } : null;
};

/**
 * Reads DailyScratchOrgs and ActiveScratchOrgs from `sf org list limits` and says
 * whether `need` more scratch orgs fit in both.
 */
export function fillCheck(rows: unknown, need: number, hubName: string): FillCheck {
  const daily = limitOf(rows, 'DailyScratchOrgs');
  const active = limitOf(rows, 'ActiveScratchOrgs');
  let problem: string | null = null;
  if (!daily || !active) problem = `${hubName} didn’t report its scratch org limits. Check that Dev Hub is turned on in its Setup.`;
  else if (need > daily.remaining)
    problem = daily.remaining <= 0 ? `${hubName} can’t create more scratch orgs today.` : `${hubName} can create only ${daily.remaining} more ${orgWord(daily.remaining)} today, and this needs ${need}.`;
  else if (need > active.remaining)
    problem = active.remaining <= 0 ? `${hubName} already has all the active scratch orgs it allows.` : `${hubName} can have only ${active.remaining} more active ${orgWord(active.remaining)}, and this needs ${need}.`;
  return { daily, active, problem };
}

const orgWord = (n: number) => (n === 1 ? 'scratch org' : 'scratch orgs');

/** The edition a definition asks for, like "Developer". */
export function editionLabel(def: Record<string, unknown>): string {
  const k = editionFromText(def.edition);
  return EDITIONS.find((e) => e.key === k)?.label ?? 'Developer';
}

/** "Developer · 3 features" or "Enterprise · project-scratch-def.json". */
export function definitionSummary(pool: Pick<Pool, 'definition' | 'fileName'>): string {
  const n = Array.isArray(pool.definition.features) ? pool.definition.features.length : 0;
  const parts = [editionLabel(pool.definition)];
  if (pool.fileName) parts.push(pool.fileName);
  else if (n) parts.push(`${n} ${n === 1 ? 'feature' : 'features'}`);
  return parts.join(' · ');
}

/** A starting alias prefix for a pool name: "QA" gives pool-qa. */
export function suggestPrefix(name: string): string {
  const s = slug(name).toLowerCase().replace(/[._]+/g, '-').replace(/-+$/, '');
  return s ? `pool-${s}`.slice(0, 40).replace(/[-.]+$/, '') : '';
}

/** Matches the Rust check: a valid alias that a dash and a number can follow. */
export function validPrefix(p: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9._-]{0,39}$/.test(p) && !/[-.]$/.test(p);
}

/** Why a pool can't be saved as typed, or null. Matches the Rust checks. */
export function poolProblem(input: PoolInput, pools: Pool[]): string | null {
  const name = input.name.trim();
  if (!name) return 'Give the pool a name.';
  if ([...name].length > 40) return 'Use a shorter name, up to 40 characters.';
  if (!input.hub) return 'Choose the Dev Hub to create the orgs from.';
  if (!validPrefix(input.prefix.trim()))
    return 'Start the org names with letters or numbers, like pool-qa. Dots, dashes and underscores can go in between.';
  if (!Number.isInteger(input.size) || input.size < 1 || input.size > MAX_POOL_SIZE) return 'A pool keeps from 1 to 10 orgs ready.';
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 30) return 'A scratch org can last from 1 to 30 days.';
  const others = pools.filter((p) => p.id !== input.id);
  if (others.some((p) => p.name.toLowerCase() === name.toLowerCase())) return `There is already a pool called ${name}.`;
  const clash = others.find((p) => p.prefix.toLowerCase() === input.prefix.trim().toLowerCase());
  if (clash) return `The pool ${clash.name} already names its orgs ${clash.prefix}-1, ${clash.prefix}-2. Pick another start.`;
  if (!input.id && pools.length >= MAX_POOLS) return 'sfDesk keeps up to 20 pools.';
  return null;
}
