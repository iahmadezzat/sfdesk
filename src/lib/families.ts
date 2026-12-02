// Org families: a production or Developer Edition org together with its
// sandboxes and the scratch orgs it made as a Dev Hub. Pure functions only.
//
// How a connection finds its family, first match wins:
//  1. The person's own choice (settings.orgFamilies).
//  2. Scratch orgs: the Dev Hub sf saved when it made them.
//  3. Sandboxes: Salesforce's own record. A production org lists its sandboxes'
//     org IDs in SandboxProcess (Tooling API), which is what sf itself asks when
//     it works out a sandbox's production org. See `parseSandboxes`.
//  4. Sandboxes: the My Domain. Salesforce names a sandbox's domain after its
//     production org: acme--uat.sandbox.my.salesforce.com belongs to acme.my.salesforce.com.
//  5. Sandboxes: the username. A sandbox copies production's users and adds the
//     sandbox name: admin@acme.com.uat comes from admin@acme.com.
// Sandboxes whose production org isn't connected still group together by their
// My Domain, and scratch orgs by their Dev Hub's username.

import type { Org } from './types';

export type LinkVia = 'manual' | 'devhub' | 'salesforce' | 'domain' | 'username';

/** Where one connection belongs: its parent's username, a family whose head isn't connected (`domain:acme`, `hub:user`), or nothing. */
export interface Link {
  parent: string | null;
  via: LinkVia | null;
}

/** settings.orgFamilies: the parent's username, or '' for "on its own". */
export type FamilyChoices = Record<string, string>;
/** Sandbox org IDs (15 characters) by the username of the production org that lists them. */
export type SandboxLinks = Record<string, string>;

export interface FamilyGroup {
  key: string;
  title: string;
  /** The family's head when it's connected. */
  head: Org | null;
  /** Shown rows: the head first, then the rest in the order given. */
  rows: Org[];
  /** Says why the head isn't in the list, for families found without it. */
  note: string | null;
}

const VIRTUAL = /^(domain|hub):/;

/** "acme" for acme.my.salesforce.com, and for its sandbox acme--uat.sandbox.my.salesforce.com with `sandbox` "uat". */
export function myDomainOf(host: string): { name: string; sandbox: string | null } | null {
  const h = host.toLowerCase();
  if (!/\.my\./.test(h) || /\.scratch\.my\./.test(h)) return null;
  const label = h.split('.')[0];
  const cut = label.indexOf('--');
  if (cut === 0) return null;
  return cut > 0 ? { name: label.slice(0, cut), sandbox: label.slice(cut + 2) || null } : { name: label, sandbox: null };
}

/** The first 15 characters of an org ID, the form SandboxProcess uses. */
export const orgId15 = (id: string) => id.slice(0, 15);

/** Orgs that can head a family: production and Developer Edition orgs. */
export const canHead = (o: Org) => o.kind === 'prod' || o.kind === 'dev';

/**
 * Reads `SELECT SandboxName, SandboxOrganization, Status FROM SandboxProcess` from a
 * production org: the org IDs of its sandboxes. Deleted sandboxes are left out.
 */
export function parseSandboxes(result: unknown): string[] {
  const records = (result as { records?: unknown } | null)?.records;
  if (!Array.isArray(records)) return [];
  const ids: string[] = [];
  for (const r of records as Record<string, unknown>[]) {
    const id = typeof r?.SandboxOrganization === 'string' ? r.SandboxOrganization : '';
    if (id.length >= 15 && !/^del/i.test(String(r.Status ?? ''))) ids.push(orgId15(id));
  }
  return ids;
}

interface Ctx {
  byUser: Map<string, Org>;
  heads: Org[];
  headByDomain: Map<string, Org>;
  choices: FamilyChoices;
  sandboxes: SandboxLinks;
}

function context(orgs: readonly Org[], choices: FamilyChoices, sandboxes: SandboxLinks): Ctx {
  const byUser = new Map(orgs.map((o) => [o.username.toLowerCase(), o]));
  const heads = orgs.filter(canHead);
  const headByDomain = new Map<string, Org>();
  for (const h of heads) {
    const d = myDomainOf(h.instanceHost);
    if (d && !d.sandbox && !headByDomain.has(d.name)) headByDomain.set(d.name, h);
  }
  return { byUser, heads, headByDomain, choices, sandboxes };
}

/** The connection this one belongs to, and how that was found. */
function linkIn(o: Org, c: Ctx): Link {
  const chosen = c.choices[o.username];
  if (chosen === '') return { parent: null, via: 'manual' };
  if (chosen) {
    const p = c.byUser.get(chosen.toLowerCase());
    if (p && p.username !== o.username) return { parent: p.username, via: 'manual' };
  }
  if (o.kind === 'scratch') {
    if (!o.devHubUsername) return { parent: null, via: null };
    const hub = c.byUser.get(o.devHubUsername.toLowerCase());
    return { parent: hub ? hub.username : `hub:${o.devHubUsername}`, via: 'devhub' };
  }
  if (o.kind !== 'sandbox') return { parent: null, via: null };

  const listed = o.orgId ? c.sandboxes[orgId15(o.orgId)] : undefined;
  const prod = listed ? c.byUser.get(listed.toLowerCase()) : undefined;
  if (prod) return { parent: prod.username, via: 'salesforce' };

  const d = myDomainOf(o.instanceHost);
  const byDomain = d?.sandbox ? c.headByDomain.get(d.name) : undefined;
  if (byDomain) return { parent: byDomain.username, via: 'domain' };

  const dot = o.username.lastIndexOf('.');
  if (dot > o.username.indexOf('@')) {
    const base = c.byUser.get(o.username.slice(0, dot).toLowerCase());
    if (base && canHead(base)) return { parent: base.username, via: 'username' };
  }
  if (d?.sandbox) return { parent: `domain:${d.name}`, via: 'domain' };
  return { parent: null, via: null };
}

/** Where `o` belongs among `orgs`, before following the chain to the family's head. */
export function linkOf(o: Org, orgs: readonly Org[], choices: FamilyChoices, sandboxes: SandboxLinks): Link {
  return linkIn(o, context(orgs, choices, sandboxes));
}

/** The family key: the head's username, or a `domain:`/`hub:` key when the head isn't connected. */
function headIn(o: Org, c: Ctx): string {
  let cur = o;
  const seen = new Set([o.username]);
  for (;;) {
    const { parent } = linkIn(cur, c);
    if (!parent) return cur.username;
    if (VIRTUAL.test(parent)) return parent;
    const next = c.byUser.get(parent.toLowerCase());
    // A loop of choices (A under B, B under A) leaves each on its own.
    if (!next || seen.has(next.username)) return o.username;
    seen.add(next.username);
    cur = next;
  }
}

/** The family key of every connection, by username. */
export function familyKeys(orgs: readonly Org[], choices: FamilyChoices, sandboxes: SandboxLinks): Map<string, string> {
  const c = context(orgs, choices, sandboxes);
  return new Map(orgs.map((o) => [o.username, headIn(o, c)]));
}

/** The orgs `o` can be moved under: production and Developer Edition orgs outside its own family's lower branches. */
export function familyChoicesFor(o: Org, orgs: readonly Org[], choices: FamilyChoices, sandboxes: SandboxLinks): Org[] {
  const c = context(orgs, choices, sandboxes);
  // Moving o under an org that already sits under o would make a loop.
  const below = (h: Org) => {
    let cur: Org | undefined = h;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.username)) {
      if (cur.username === o.username) return true;
      seen.add(cur.username);
      const p: string | null = linkIn(cur, c).parent;
      cur = p && !VIRTUAL.test(p) ? c.byUser.get(p.toLowerCase()) : undefined;
    }
    return false;
  };
  return c.heads.filter((h) => h.username !== o.username && !below(h)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

function virtualTitle(key: string): { title: string; note: string } {
  if (key.startsWith('domain:')) return { title: key.slice(7), note: 'Production org not connected' };
  return { title: key.slice(4), note: 'Dev Hub not connected' };
}

export const OTHERS_KEY = 'others';

/**
 * The Connections list grouped by family. Families are worked out from every
 * connection (`all`), so a search or a filter never moves a row to another family;
 * `shown` is what to list, already sorted. A family needs two connections or
 * more; the rest go under Other connections, at the end.
 */
export function groupFamilies(all: readonly Org[], shown: readonly Org[], choices: FamilyChoices, sandboxes: SandboxLinks): FamilyGroup[] {
  const keys = familyKeys(all, choices, sandboxes);
  const size = new Map<string, number>();
  for (const k of keys.values()) size.set(k, (size.get(k) ?? 0) + 1);
  const byUser = new Map(all.map((o) => [o.username, o]));

  const groups = new Map<string, FamilyGroup>();
  for (const o of shown) {
    const k = keys.get(o.username) ?? o.username;
    const key = (size.get(k) ?? 0) >= 2 ? k : OTHERS_KEY;
    let g = groups.get(key);
    if (!g) {
      const head = key === OTHERS_KEY ? null : (byUser.get(key) ?? null);
      const v = key !== OTHERS_KEY && !head ? virtualTitle(key) : null;
      g = { key, title: key === OTHERS_KEY ? 'Other connections' : head ? head.name : v!.title, head, rows: [], note: v?.note ?? null };
      groups.set(key, g);
    }
    if (g.head && o.username === g.head.username) g.rows.unshift(o);
    else g.rows.push(o);
  }
  const byTitle = (a: FamilyGroup, b: FamilyGroup) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
  const list = [...groups.values()];
  return [...list.filter((g) => g.key !== OTHERS_KEY).sort(byTitle), ...list.filter((g) => g.key === OTHERS_KEY)];
}

/** Says how a connection's family was found, for its details. `parent` is the parent's name. */
export function linkHint(o: Org, link: Link, parent: Org | null): string {
  switch (link.via) {
    case 'manual':
      return link.parent ? 'You chose this family.' : 'You chose to keep it on its own.';
    case 'devhub':
      return parent ? `Made by the ${parent.name} Dev Hub.` : `Made by the Dev Hub ${link.parent?.slice(4)}, which isn't connected here.`;
    case 'salesforce':
      return `${parent?.name ?? 'Its production org'} lists it as one of its sandboxes.`;
    case 'domain': {
      const d = myDomainOf(o.instanceHost);
      return parent ? `Its My Domain (${d?.name ?? ''}--${d?.sandbox ?? ''}) is a sandbox of ${parent.name}.` : `Grouped with the other ${d?.name ?? ''} sandboxes. Their production org isn't connected here.`;
    }
    case 'username':
      return `Its username is ${parent?.username ?? ''} with .${o.username.slice(o.username.lastIndexOf('.') + 1)} added, the way sandboxes copy users.`;
    default:
      if (canHead(o)) return 'Heads its own family: its sandboxes and the scratch orgs it made join it.';
      return o.kind === 'sandbox' ? "Its production org wasn't found. Pick it here." : 'No family found. Pick one here.';
  }
}
