// Two orgs side by side: what each org is, its limits, licenses, Apex coverage
// and installed packages, matched up so the differences stand out. Everything
// here works on data the Org Info page already reads for one org.

import {
  LIMIT_CATEGORIES,
  ORG_TYPE_LABEL,
  currencyName,
  editionShort,
  inUse,
  languageName,
  monthName,
  orgType,
  parseSfTime,
  type InstalledPackage,
  type License,
  type Licenses,
  type LimitCategory,
  type OrgLimit,
  type Overview,
} from './orginfo';
import { DEPLOY_MIN, type CoverageList, type CoverageRow } from './tests';

/** One thing found in either org, or both. */
export interface Pair<T> {
  key: string;
  a: T | null;
  b: T | null;
}

/**
 * Matches two lists by a key, ignoring case: the first org's order, then what
 * only the second org has. A key that repeats in one list keeps its first entry.
 */
export function pairUp<T>(a: readonly T[], b: readonly T[], key: (x: T) => string): Pair<T>[] {
  const out: Pair<T>[] = [];
  const at = new Map<string, Pair<T>>();
  for (const x of a) {
    const k = key(x).toLowerCase();
    if (at.has(k)) continue;
    const p: Pair<T> = { key: k, a: x, b: null };
    at.set(k, p);
    out.push(p);
  }
  for (const x of b) {
    const k = key(x).toLowerCase();
    const p = at.get(k);
    if (p) {
      if (p.b === null) p.b = x;
      continue;
    }
    const q: Pair<T> = { key: k, a: null, b: x };
    at.set(k, q);
    out.push(q);
  }
  return out;
}

/** Where a pair stands: only in one org, different, or the same. */
export type PairState = 'onlyA' | 'onlyB' | 'differs' | 'same';

const stateOf = <T>(p: Pair<T>, same: (a: T, b: T) => boolean): PairState => (p.a === null ? 'onlyB' : p.b === null ? 'onlyA' : same(p.a, p.b) ? 'same' : 'differs');

// ---------------------------------------------------------------------------
// The org itself
// ---------------------------------------------------------------------------

export interface FactRow {
  label: string;
  a: string;
  b: string;
  same: boolean;
}

/**
 * What each org is, fact by fact, once both orgs' details are in: until then
 * everything would look different. A fact neither org has is left out.
 */
export function overviewRows(a: Overview | null, b: Overview | null): FactRow[] {
  if (!a || !b) return [];
  const facts: [string, (o: Overview) => string][] = [
    ['Edition', (o) => editionShort(o.org.edition)],
    ['Type', (o) => ORG_TYPE_LABEL[orgType(o.org)]],
    ['Release', (o) => (o.release ? (o.release.label ? `${o.release.label} · API ${o.release.version}` : `API ${o.release.version}`) : '')],
    ['Instance', (o) => o.org.instance],
    ['Namespace', (o) => o.org.namespace ?? ''],
    ['Language', (o) => languageName(o.org.language) ?? ''],
    ['Locale', (o) => o.org.locale ?? ''],
    ['Time zone', (o) => o.org.timeZone ?? ''],
    ['Currency', (o) => (o.org.currency ? `${o.org.currency}${currencyName(o.org.currency) ? ` · ${currencyName(o.org.currency)}` : ''}` : '')],
    ['Fiscal year starts', (o) => monthName(o.org.fiscalYearStart) ?? ''],
    ['Created', (o) => dateText(o.org.created)],
  ];
  const rows: FactRow[] = [];
  for (const [label, get] of facts) {
    const va = get(a);
    const vb = get(b);
    if (!va && !vb) continue;
    rows.push({ label, a: va, b: vb, same: va === vb });
  }
  return rows;
}

function dateText(s: string | null): string {
  const ms = parseSfTime(s);
  return ms === null ? '' : new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export interface LimitPair extends Pair<OrgLimit> {
  label: string;
  category: LimitCategory;
  /** Different maximums, or only one org has the limit. Usage always differs, so it doesn't count. */
  state: PairState;
}

const CATEGORY_ORDER = new Map(LIMIT_CATEGORIES.map((c, i) => [c.key, i]));

/** Limits matched by name, by area then name. Limits neither org has any of are left out. */
export function compareLimits(a: readonly OrgLimit[], b: readonly OrgLimit[]): LimitPair[] {
  return pairUp(
    a.filter((l) => l.max > 0),
    b.filter((l) => l.max > 0),
    (l) => l.name,
  )
    .map((p) => {
      const any = (p.a ?? p.b) as OrgLimit;
      return { ...p, label: any.label, category: any.category, state: stateOf(p, (x, y) => x.max === y.max) };
    })
    .sort((x, y) => (CATEGORY_ORDER.get(x.category) ?? 99) - (CATEGORY_ORDER.get(y.category) ?? 99) || x.label.localeCompare(y.label));
}

/** "5.3× more" or "4% less": how the second org's maximum compares with the first's. */
export function ratioText(a: number, b: number): string {
  if (a <= 0 || b <= 0 || a === b) return '';
  if (b > a) {
    const r = b / a;
    return r >= 2 ? `${trimRatio(r)}× more` : `${Math.round((r - 1) * 100)}% more`;
  }
  const r = a / b;
  return r >= 2 ? `${trimRatio(r)}× less` : `${Math.round((1 - b / a) * 100)}% less`;
}

const trimRatio = (r: number) => (r >= 10 ? Math.round(r).toLocaleString() : r.toFixed(1).replace(/\.0$/, ''));

// ---------------------------------------------------------------------------
// Licenses
// ---------------------------------------------------------------------------

export type LicenseKind = 'user' | 'permissionSet';

export interface LicensePair extends Pair<License> {
  name: string;
  kind: LicenseKind;
  /** Different totals, or only one org has the license. */
  state: PairState;
}

/**
 * User licenses matched by name and permission set licenses by API name, in
 * use in at least one org. A kind only one org's list could be read for is left
 * out, and null means no kind could be read in both.
 */
export function compareLicenses(a: Licenses | null, b: Licenses | null): LicensePair[] | null {
  const pairs = (kind: LicenseKind, x: License[] | null | undefined, y: License[] | null | undefined, key: (l: License) => string): LicensePair[] | null =>
    x && y
      ? pairUp(x.filter(inUse), y.filter(inUse), key)
          .map((p) => ({ ...p, name: (p.a ?? p.b)!.name, kind, state: stateOf(p, (l, m) => l.total === m.total) }))
          .sort((l, m) => l.name.localeCompare(m.name))
      : null;
  const user = pairs('user', a?.user, b?.user, (l) => l.name);
  const psl = pairs('permissionSet', a?.permissionSet, b?.permissionSet, (l) => l.apiName ?? l.name);
  return user || psl ? [...(user ?? []), ...(psl ?? [])] : null;
}

// ---------------------------------------------------------------------------
// Apex coverage
// ---------------------------------------------------------------------------

export interface CoveragePair extends Pair<CoverageRow> {
  name: string;
  trigger: boolean;
  /** Percentage points, second org minus first; null unless both orgs have it. */
  delta: number | null;
  /** A different number of lines to cover: the code itself isn't the same. */
  codeDiffers: boolean;
  state: PairState;
}

export interface CoverageCompare {
  orgWide: { a: number | null; b: number | null };
  rows: CoveragePair[];
}

/** Classes and triggers matched by name, biggest change first, then what only one org has, then by name. Null until both are in. */
export function compareCoverage(a: CoverageList | null, b: CoverageList | null): CoverageCompare | null {
  if (!a || !b) return null;
  const rows = pairUp(a.items, b.items, (c) => `${c.trigger ? 't' : 'c'}:${c.name}`).map((p): CoveragePair => {
    const any = (p.a ?? p.b) as CoverageRow;
    const both = p.a !== null && p.b !== null;
    return {
      ...p,
      name: any.name,
      trigger: any.trigger,
      delta: both ? p.b!.pct - p.a!.pct : null,
      codeDiffers: both && p.a!.total !== p.b!.total,
      state: stateOf(p, (x, y) => x.pct === y.pct && x.total === y.total),
    };
  });
  const rank = (p: CoveragePair) => (p.state === 'differs' ? 0 : p.state === 'same' ? 2 : 1);
  rows.sort((x, y) => rank(x) - rank(y) || Math.abs(y.delta ?? 0) - Math.abs(x.delta ?? 0) || x.name.localeCompare(y.name));
  return { orgWide: { a: a.orgWide, b: b.orgWide }, rows };
}

/** Classes and triggers under the 75% a production deploy needs. */
export const belowTarget = (list: CoverageList | null) => (list ? list.items.filter((c) => c.pct < DEPLOY_MIN).length : null);

/** "+12 pts", "−8 pts" or "Same". */
export function deltaText(d: number): string {
  if (d === 0) return 'Same';
  return `${d > 0 ? '+' : '−'}${Math.abs(d)} pts`;
}

// ---------------------------------------------------------------------------
// Installed packages
// ---------------------------------------------------------------------------

export type PackageState = PairState | 'newerA' | 'newerB';

export interface PackagePair extends Pair<InstalledPackage> {
  name: string;
  namespace: string | null;
  state: PackageState;
}

/** Compares "1.12.0.1" with "1.9.3": negative when the first is older. */
export function compareVersions(x: string, y: string): number {
  const a = x.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const b = y.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Packages matched by their package ID (the same in every org), by name. Null until both are in. */
export function comparePackages(a: readonly InstalledPackage[] | null, b: readonly InstalledPackage[] | null): PackagePair[] | null {
  if (!a || !b) return null;
  return pairUp(a, b, (p) => p.packageId || p.namespace || p.name)
    .map((p): PackagePair => {
      const any = (p.a ?? p.b) as InstalledPackage;
      let state: PackageState = p.a === null ? 'onlyB' : p.b === null ? 'onlyA' : 'same';
      if (p.a && p.b) {
        const c = compareVersions(p.a.version, p.b.version);
        state = c < 0 ? 'newerB' : c > 0 ? 'newerA' : 'same';
      }
      return { ...p, name: any.name, namespace: any.namespace, state };
    })
    .sort((x, y) => x.name.localeCompare(y.name));
}

// ---------------------------------------------------------------------------

/** How many pairs differ in any way. */
export const differences = (list: readonly { state: string }[] | null) => (list ? list.filter((p) => p.state !== 'same').length : 0);
