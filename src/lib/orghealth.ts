// The Health Check tab of Org Info: Salesforce's Security Health Check as the core
// reads it (src-tauri/src/health.rs), and the findings sfDesk adds from it and
// from the org's limits and licenses. No network here.

import { available, parseSfTime, pctText, type Licenses, type OrgLimit } from './orginfo';
import { nameList as listOr } from './orgs';

export type SettingStatus = 'HIGH_RISK' | 'MEDIUM_RISK' | 'MEETS_STANDARD';
export type SettingCategory = 'HIGH_RISK' | 'MEDIUM_RISK' | 'LOW_RISK' | 'INFORMATIONAL';

export interface HealthSetting {
  setting: string;
  group: string;
  orgValue: string;
  standardValue: string;
  status: SettingStatus;
  category: SettingCategory;
}

export interface StandardCheck {
  /** 0 to 100, or null when Salesforce didn't give one. */
  score: number | null;
  customBaseline: boolean;
  settings: HealthSetting[];
}

/** An active user with Modify All Data, View All Data or Manage Users. */
export interface PowerUser {
  id: string;
  name: string;
  username: string;
  lastLogin: string | null;
  userType: string;
  profile: string;
  modifyAll: boolean;
  viewAll: boolean;
  manageUsers: boolean;
  /** Permission sets (and groups) that give them any of the three, besides their profile. */
  permissionSets: string[];
}

export interface Coverage {
  orgWide: number | null;
  classes: { name: string; covered: number; uncovered: number }[] | null;
}

export type CodeKind = 'class' | 'trigger' | 'page' | 'aura' | 'lwc';

export interface CodeItem {
  kind: CodeKind;
  name: string;
  version: number;
}

export interface HealthError {
  message: string;
  name: string | null;
}

export type HealthPart = 'standard' | 'admins' | 'neverSignedIn' | 'coverage' | 'code' | 'processes' | 'failedJobs';

export interface Health {
  /** The newest API version the org offers, like "68.0". */
  latest: string | null;
  standard: StandardCheck | null;
  admins: PowerUser[] | null;
  neverSignedIn: number | null;
  coverage: Coverage | null;
  code: CodeItem[] | null;
  processes: { name: string; label: string; modified: string | null }[] | null;
  failedJobs: { name: string; type: string; count: number }[] | null;
  errors: Partial<Record<HealthPart, HealthError>>;
}

// ---------------------------------------------------------------------------
// Reading what the core sends
// ---------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const objects = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)) : []);
const STATUSES: SettingStatus[] = ['HIGH_RISK', 'MEDIUM_RISK', 'MEETS_STANDARD'];
const CATEGORIES: SettingCategory[] = ['HIGH_RISK', 'MEDIUM_RISK', 'LOW_RISK', 'INFORMATIONAL'];
const KINDS: CodeKind[] = ['class', 'trigger', 'page', 'aura', 'lwc'];
const PARTS: HealthPart[] = ['standard', 'admins', 'neverSignedIn', 'coverage', 'code', 'processes', 'failedJobs'];

export function normalizeHealth(raw: unknown): Health {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const std = r.standard && typeof r.standard === 'object' ? (r.standard as Record<string, unknown>) : null;
  const cov = r.coverage && typeof r.coverage === 'object' ? (r.coverage as Record<string, unknown>) : null;
  const errs = (r.errors && typeof r.errors === 'object' ? r.errors : {}) as Record<string, unknown>;
  const errors: Health['errors'] = {};
  for (const p of PARTS) {
    const e = errs[p];
    if (e && typeof e === 'object') errors[p] = { message: str((e as Record<string, unknown>).message), name: strOrNull((e as Record<string, unknown>).name) };
  }
  return {
    latest: strOrNull(r.latest),
    standard: std
      ? {
          score: numOrNull(std.score),
          customBaseline: std.customBaseline === true,
          settings: objects(std.settings).map((x) => ({
            setting: str(x.setting),
            group: str(x.group),
            orgValue: str(x.orgValue),
            standardValue: str(x.standardValue),
            status: STATUSES.includes(x.status as SettingStatus) ? (x.status as SettingStatus) : 'MEETS_STANDARD',
            category: CATEGORIES.includes(x.category as SettingCategory) ? (x.category as SettingCategory) : 'INFORMATIONAL',
          })),
        }
      : null,
    admins: Array.isArray(r.admins)
      ? objects(r.admins).map((x) => ({
          id: str(x.id),
          name: str(x.name),
          username: str(x.username),
          lastLogin: strOrNull(x.lastLogin),
          userType: str(x.userType),
          profile: str(x.profile),
          modifyAll: x.modifyAll === true,
          viewAll: x.viewAll === true,
          manageUsers: x.manageUsers === true,
          permissionSets: Array.isArray(x.permissionSets) ? x.permissionSets.filter((s): s is string => typeof s === 'string') : [],
        }))
      : null,
    neverSignedIn: numOrNull(r.neverSignedIn),
    coverage: cov
      ? {
          orgWide: numOrNull(cov.orgWide),
          classes: Array.isArray(cov.classes) ? objects(cov.classes).map((x) => ({ name: str(x.name), covered: num(x.covered), uncovered: num(x.uncovered) })) : null,
        }
      : null,
    code: Array.isArray(r.code)
      ? r.code
          .filter((x): x is [string, string, number] => Array.isArray(x) && KINDS.includes(x[0]) && typeof x[2] === 'number')
          .map(([kind, name, version]) => ({ kind: kind as CodeKind, name: str(name), version }))
      : null,
    processes: Array.isArray(r.processes) ? objects(r.processes).map((x) => ({ name: str(x.name), label: str(x.label) || str(x.name), modified: strOrNull(x.modified) })) : null,
    failedJobs: Array.isArray(r.failedJobs) ? objects(r.failedJobs).map((x) => ({ name: str(x.name), type: str(x.type), count: num(x.count) })) : null,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Salesforce's score and settings
// ---------------------------------------------------------------------------

/** Salesforce's names for score ranges, and a tone for each. */
export function scoreBand(score: number): { label: string; tone: 'green' | 'amber' | 'red' } {
  if (score >= 90) return { label: 'Excellent', tone: 'green' };
  if (score >= 80) return { label: 'Very good', tone: 'green' };
  if (score >= 70) return { label: 'Good', tone: 'amber' };
  if (score >= 55) return { label: 'Poor', tone: 'red' };
  return { label: 'Very poor', tone: 'red' };
}

export const STATUS_TEXT: Record<SettingStatus, string> = { HIGH_RISK: 'High risk', MEDIUM_RISK: 'Medium risk', MEETS_STANDARD: 'Meets standard' };

export const CATEGORY_TEXT: Record<SettingCategory, string> = {
  HIGH_RISK: 'High-risk settings',
  MEDIUM_RISK: 'Medium-risk settings',
  LOW_RISK: 'Low-risk settings',
  INFORMATIONAL: 'Informational settings',
};

/** The settings in Salesforce's order (high-risk group first), the worst of each group first. */
export function settingGroups(settings: readonly HealthSetting[], all: boolean): { category: SettingCategory; settings: HealthSetting[]; short: number; total: number }[] {
  return CATEGORIES.map((category) => {
    const inGroup = settings.filter((s) => s.category === category);
    const short = inGroup.filter((s) => s.status !== 'MEETS_STANDARD');
    const shown = (all ? inGroup : short).slice().sort((a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || a.setting.localeCompare(b.setting));
    return { category, settings: shown, short: short.length, total: inGroup.length };
  }).filter((g) => g.total > 0);
}

export function riskCounts(settings: readonly HealthSetting[]): { high: number; medium: number; meets: number } {
  return {
    high: settings.filter((s) => s.status === 'HIGH_RISK').length,
    medium: settings.filter((s) => s.status === 'MEDIUM_RISK').length,
    meets: settings.filter((s) => s.status === 'MEETS_STANDARD').length,
  };
}

// ---------------------------------------------------------------------------
// sfDesk's findings
// ---------------------------------------------------------------------------

export type FindingLevel = 'high' | 'medium' | 'low' | 'ok';

/** Where a finding's Review button goes. */
export type FindingGo = 'limits' | 'licenses' | 'tests' | 'settings';

export interface Finding {
  key: string;
  level: FindingLevel;
  title: string;
  detail: string;
  /** Rows to show under it, as a small table. */
  table?: { columns: string[]; rows: string[][] };
  go?: FindingGo;
}

const DAY = 86_400_000;
const LEVELS: FindingLevel[] = ['high', 'medium', 'low', 'ok'];
const count = (n: number) => n.toLocaleString();
const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

/** Coverage Salesforce needs for deploying Apex to production. */
export const COVERAGE_NEEDED = 75;

/** Code saved at an API version this many releases behind the newest (three a year) is "old". */
export const OLD_VERSIONS = 9;

/** Up to this many people with Modify All Data is normal; over MANY_ADMINS is a medium risk. */
const FEW_ADMINS = 3;
const MANY_ADMINS = 5;

/** Licenses that come free or in big pools, so spare seats say nothing about waste. */
const POOLED = /chatter|guest|identity|integration|community|partner|portal|customer|site|work\.com|analytics cloud/i;

const KIND_TEXT: Record<CodeKind, [string, string]> = {
  class: ['Apex class', 'Apex classes'],
  trigger: ['Apex trigger', 'Apex triggers'],
  page: ['Visualforce page', 'Visualforce pages'],
  aura: ['Aura component', 'Aura components'],
  lwc: ['Lightning web component', 'Lightning web components'],
};

const JOB_TEXT: Record<string, string> = { BatchApex: 'Batch Apex', BatchApexWorker: 'Batch Apex', Queueable: 'Queueable', Future: 'Future method', ScheduledApex: 'Scheduled Apex', SharingRecalculation: 'Sharing recalculation', ApexToken: 'Apex' };

/** "2 days ago", "5 months ago", or "Never". */
export function lastSignIn(iso: string | null, now = Date.now()): string {
  const ms = parseSfTime(iso);
  if (ms === null) return 'Never';
  const days = Math.floor((now - ms) / DAY);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 60) return `${count(days)} days ago`;
  if (days < 730) return `${count(Math.floor(days / 30.44))} months ago`;
  return `${count(Math.floor(days / 365.25))} years ago`;
}

/** What makes a user powerful, in words: "Modify All Data, Manage Users". */
export function powersText(u: PowerUser): string {
  return [u.modifyAll && 'Modify All Data', u.viewAll && !u.modifyAll && 'View All Data', u.manageUsers && 'Manage Users'].filter(Boolean).join(', ');
}

/** Where they get it: their profile, and any permission sets. */
export function grantedBy(u: PowerUser): string {
  return [u.profile ? `Profile: ${u.profile}` : '', ...u.permissionSets].filter(Boolean).join(' · ');
}

const idle = (u: PowerUser, now: number) => {
  const ms = parseSfTime(u.lastLogin);
  return ms === null || now - ms > 90 * DAY;
};

const userTable = (users: PowerUser[], now: number) => ({
  columns: ['Name', 'Username', 'Can', 'Given by', 'Last sign-in'],
  rows: users.map((u) => [u.name, u.username, powersText(u), grantedBy(u), lastSignIn(u.lastLogin, now)]),
});

/**
 * Everything worth a look, worst first, followed by the checks that passed.
 * Parts that couldn't be read are left out (the page lists them separately).
 */
export function healthFindings(h: Health, limits: readonly OrgLimit[] | null, licenses: Licenses | null, now = Date.now()): Finding[] {
  const out: Finding[] = [];

  // Salesforce's own settings.
  if (h.standard && h.standard.settings.length) {
    const { high, medium } = riskCounts(h.standard.settings);
    const names = (status: SettingStatus) =>
      h.standard!.settings.filter((s) => s.status === status).map((s) => s.setting);
    if (high) out.push({ key: 'std-high', level: 'high', title: `${plural(high, 'security setting is', 'security settings are')} a high risk`, detail: `${listOr(names('HIGH_RISK'), 3)}.`, go: 'settings' });
    if (medium) out.push({ key: 'std-medium', level: 'medium', title: `${plural(medium, 'security setting is', 'security settings are')} a medium risk`, detail: `${listOr(names('MEDIUM_RISK'), 3)}.`, go: 'settings' });
    if (!high && !medium) out.push({ key: 'std-ok', level: 'ok', title: 'Every security setting meets Salesforce’s baseline', detail: '' });
  }

  // People who can see or change everything.
  if (h.admins) {
    const modify = h.admins.filter((u) => u.modifyAll);
    const viewOnly = h.admins.filter((u) => u.viewAll && !u.modifyAll);
    const asleep = h.admins.filter((u) => (u.modifyAll || u.manageUsers) && idle(u, now));
    if (asleep.length) {
      out.push({
        key: 'admins-idle',
        level: 'high',
        title: `${plural(asleep.length, 'admin hasn’t', 'admins haven’t')} signed in for 90 days`,
        detail: `${asleep.length === 1 ? 'They can' : 'They can all'} still change all data or manage users. Deactivate or freeze accounts that no longer need it.`,
        table: userTable(asleep, now),
      });
    } else if (modify.length) {
      out.push({ key: 'admins-idle', level: 'ok', title: 'Every admin signed in within the last 90 days', detail: '' });
    }
    if (modify.length > FEW_ADMINS || viewOnly.length) {
      const fromSets = modify.filter((u) => u.permissionSets.length).length;
      out.push({
        key: 'admins',
        level: modify.length > MANY_ADMINS ? 'medium' : 'low',
        title: `${plural(modify.length, 'person can', 'people can')} change all data${viewOnly.length ? `, and ${count(viewOnly.length)} more can see it` : ''}`,
        detail: `${viewOnly.length ? 'Modify All Data and View All Data skip' : 'Modify All Data skips'} sharing rules everywhere, so keep ${viewOnly.length ? 'both' : 'it'} to a few admins.${fromSets ? ` ${count(fromSets)} of them ${fromSets === 1 ? 'gets' : 'get'} Modify All Data from a permission set, not a profile.` : ''}`,
        table: userTable([...modify, ...viewOnly], now),
      });
    } else if (modify.length) {
      out.push({ key: 'admins', level: 'ok', title: `Only ${plural(modify.length, 'person', 'people')} can change all data`, detail: '', table: userTable(modify, now) });
    }
  }

  // Seats held by people who don't use them.
  const dormant = licenses?.dormant ?? null;
  if (dormant || h.neverSignedIn) {
    const never = h.neverSignedIn ?? 0;
    out.push({
      key: 'idle-users',
      level: 'medium',
      title: dormant ? `${plural(dormant, 'active user hasn’t', 'active users haven’t')} signed in for 90 days` : `${plural(never, 'user has', 'users have')} never signed in`,
      detail: `${dormant && never ? `${count(never)} of them never have, though their accounts are over 30 days old. ` : ''}Each one holds a license someone else could use, and an unused login is easy to miss if it's misused.`,
      go: 'licenses',
    });
  } else if (dormant === 0 && h.neverSignedIn === 0) {
    out.push({ key: 'idle-users', level: 'ok', title: 'Everyone has signed in within the last 90 days', detail: '' });
  }
  const spare = (licenses?.user ?? []).filter((l) => l.status === 'Active' && l.total > 0 && !POOLED.test(l.name) && l.total - l.used > 0);
  const spareSeats = spare.reduce((n, l) => n + (l.total - l.used), 0);
  if (spareSeats >= 5) {
    out.push({
      key: 'spare',
      level: 'low',
      title: `${plural(spareSeats, 'user license isn’t', 'user licenses aren’t')} assigned to anyone`,
      detail: `${listOr(spare.sort((a, b) => b.total - b.used - (a.total - a.used)).map((l) => `${l.name}: ${count(l.total - l.used)} of ${count(l.total)} unassigned`), 3)}. If you won’t need them, ask Salesforce about fewer at renewal.`,
      go: 'licenses',
    });
  }

  // Limits.
  if (limits) {
    const near = limits.filter((l) => available(l) && l.share >= 0.8).sort((a, b) => b.share - a.share);
    if (near.length) {
      out.push({
        key: 'limits',
        level: near.some((l) => l.share >= 0.95) ? 'high' : 'medium',
        title: `${plural(near.length, 'limit is', 'limits are')} over 80% used`,
        detail: `${listOr(near.map((l) => `${l.label} ${pctText(l.share)}`), 3)}. Salesforce refuses more once a limit is reached.`,
        go: 'limits',
      });
    } else if (limits.some(available)) {
      out.push({ key: 'limits', level: 'ok', title: 'Every limit is under 80% used', detail: '' });
    }
  }

  // Apex.
  const hasApex = !!h.code?.some((c) => c.kind === 'class' || c.kind === 'trigger') || !!h.coverage?.classes?.length;
  if (h.coverage && hasApex && h.coverage.orgWide !== null) {
    const low = (h.coverage.classes ?? []).filter((c) => c.covered + c.uncovered > 0 && (c.covered / (c.covered + c.uncovered)) * 100 < COVERAGE_NEEDED);
    const lowText = low.length ? `${plural(low.length, 'class or trigger is', 'classes and triggers are')} below ${COVERAGE_NEEDED}%.` : '';
    const table = low.length
      ? {
          columns: ['Class or trigger', 'Covered', 'Lines'],
          rows: low
            .map((c) => ({ c, pct: c.covered / (c.covered + c.uncovered) }))
            .sort((a, b) => a.pct - b.pct || a.c.name.localeCompare(b.c.name))
            .map(({ c, pct }) => [c.name, pctText(pct), `${count(c.covered)} of ${count(c.covered + c.uncovered)}`]),
        }
      : undefined;
    if (h.coverage.orgWide < COVERAGE_NEEDED) {
      out.push({
        key: 'coverage',
        level: 'high',
        title: `Apex code coverage is ${Math.round(h.coverage.orgWide)}%`,
        detail: `Deploying Apex to production needs ${COVERAGE_NEEDED}% overall. ${lowText} The numbers come from the last test runs.`.replace('  ', ' '),
        table,
        go: 'tests',
      });
    } else if (low.length) {
      out.push({ key: 'coverage', level: 'low', title: `Apex code coverage is ${Math.round(h.coverage.orgWide)}%, but ${plural(low.length, 'class is', 'classes are')} below ${COVERAGE_NEEDED}%`, detail: 'Each class needs some coverage to deploy, and low coverage hides untested code.', table, go: 'tests' });
    } else {
      out.push({ key: 'coverage', level: 'ok', title: `Apex code coverage is ${Math.round(h.coverage.orgWide)}%`, detail: '' });
    }
  }

  // API versions.
  const latest = h.latest ? Number(h.latest) : NaN;
  if (h.code && h.code.length && Number.isFinite(latest)) {
    const floor = latest - OLD_VERSIONS;
    const old = h.code.filter((c) => c.version < floor).sort((a, b) => a.version - b.version || a.name.localeCompare(b.name));
    if (old.length) {
      const kinds = KINDS.map((k) => [k, old.filter((c) => c.kind === k).length] as const).filter(([, n]) => n);
      out.push({
        key: 'versions',
        level: old.length / h.code.length > 0.25 ? 'medium' : 'low',
        title: `${plural(old.length, 'piece of code is', 'pieces of code are')} saved at an API version over 3 years old`,
        detail: `${listOr(kinds.map(([k, n]) => plural(n, KIND_TEXT[k][0], KIND_TEXT[k][1])), 5)}, older than ${floor.toFixed(1)}. The newest is ${latest.toFixed(1)}. Old versions miss newer behaviour and fixes, and Salesforce retires them over time.`,
        table: { columns: ['Name', 'Kind', 'API version'], rows: old.map((c) => [c.name, KIND_TEXT[c.kind][0], c.version.toFixed(1)]) },
      });
    } else {
      out.push({ key: 'versions', level: 'ok', title: `All code is saved at API ${floor.toFixed(1)} or newer`, detail: '' });
    }
  }

  // Automation Salesforce no longer supports.
  if (h.processes) {
    if (h.processes.length) {
      out.push({
        key: 'processes',
        level: 'medium',
        title: `${plural(h.processes.length, 'Process Builder process is', 'Process Builder processes are')} still active`,
        detail: 'Salesforce ended support for Process Builder on December 31, 2025: they still run, but get no fixes. Move them to Flow with the Migrate to Flow tool in Setup.',
        table: { columns: ['Process', 'API name', 'Last changed'], rows: h.processes.map((p) => [p.label, p.name, p.modified ? lastSignIn(p.modified, now).replace('Never', '') : '']) },
      });
    } else {
      out.push({ key: 'processes', level: 'ok', title: 'No Process Builder processes are active', detail: '' });
    }
  }

  // Background jobs.
  if (h.failedJobs) {
    const total = h.failedJobs.reduce((n, j) => n + j.count, 0);
    if (total) {
      out.push({
        key: 'jobs',
        level: 'medium',
        title: `${plural(total, 'background Apex job', 'background Apex jobs')} failed in the last 7 days`,
        detail: `${listOr(h.failedJobs.map((j) => `${j.name || 'Unknown class'} (${JOB_TEXT[j.type] ?? j.type}) ${count(j.count)}`), 3)}. Apex Jobs in Setup shows each failure’s message.`,
        table: { columns: ['Class', 'Kind', 'Failed'], rows: h.failedJobs.map((j) => [j.name || 'Unknown class', JOB_TEXT[j.type] ?? j.type, count(j.count)]) },
      });
    } else {
      out.push({ key: 'jobs', level: 'ok', title: 'No background Apex jobs failed in the last 7 days', detail: '' });
    }
  }

  return out.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
}

/** What a part is, for "Couldn't check …". */
export const PART_TEXT: Record<HealthPart, string> = {
  standard: 'Salesforce’s Health Check',
  admins: 'who can change all data',
  neverSignedIn: 'users who never signed in',
  coverage: 'Apex code coverage',
  code: 'API versions of code',
  processes: 'Process Builder processes',
  failedJobs: 'failed background jobs',
};

/** Why a part couldn't be read, in words. */
export function partError(e: HealthError): string {
  if (e.name === 'INSUFFICIENT_ACCESS' || /insufficient access|insufficient privileges|not have access/i.test(e.message)) return 'It needs the View Setup and Configuration permission.';
  if (e.name === 'INVALID_TYPE' || /is not supported|sObject type .* not supported/i.test(e.message)) return 'This org doesn’t have it.';
  return e.message;
}
