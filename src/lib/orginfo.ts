// The Org Info page's logic: the org's details, its limits with names people
// recognise and the area each belongs to, its licenses and the users holding
// them, and its installed packages.

import type { ToneKey } from './orgs';

const DAY_MS = 24 * 60 * 60 * 1000;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rows = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

// ---------------------------------------------------------------------------
// The org
// ---------------------------------------------------------------------------

export interface OrgDetails {
  id: string;
  name: string;
  /** Salesforce's edition name: "Enterprise Edition", "Developer Edition"… */
  edition: string;
  /** The instance the org runs on, like "NA224" or "USA694S". */
  instance: string;
  sandbox: boolean | null;
  /** Set for trial orgs, which scratch orgs are. YYYY-MM-DD or an ISO time. */
  trialExpires: string | null;
  namespace: string | null;
  language: string | null;
  locale: string | null;
  timeZone: string | null;
  currency: string | null;
  created: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  /** 1 to 12. */
  fiscalYearStart: number | null;
}

export interface Release {
  version: string;
  /** "Winter '27". */
  label: string;
}

export interface Overview {
  org: OrgDetails;
  release: Release | null;
}

export function normalizeOverview(result: unknown): Overview | null {
  const r = (result ?? {}) as { org?: Record<string, unknown>; release?: Record<string, unknown> | null };
  const o = r.org;
  if (!o || typeof o !== 'object' || typeof o.id !== 'string') return null;
  const month = numOrNull(o.fiscalYearStart);
  const version = strOrNull(r.release?.version);
  return {
    org: {
      id: str(o.id),
      name: str(o.name),
      edition: str(o.edition),
      instance: str(o.instance),
      sandbox: typeof o.sandbox === 'boolean' ? o.sandbox : null,
      trialExpires: strOrNull(o.trialExpires),
      namespace: strOrNull(o.namespace),
      language: strOrNull(o.language),
      locale: strOrNull(o.locale),
      timeZone: strOrNull(o.timeZone),
      currency: strOrNull(o.currency),
      created: strOrNull(o.created),
      city: strOrNull(o.city),
      state: strOrNull(o.state),
      country: strOrNull(o.country),
      fiscalYearStart: month !== null && month >= 1 && month <= 12 ? month : null,
    },
    release: version ? { version, label: strOrNull(r.release?.label) ?? releaseName(version) ?? '' } : null,
  };
}

/**
 * The release an API version came with: 62.0 is Winter '25, and each release
 * since adds one (Spring, Summer, Winter, with Winter named for the next year).
 */
export function releaseName(version: string): string | null {
  const v = Math.floor(Number(version));
  if (!Number.isFinite(v) || v < 20) return null;
  const offset = v - 62;
  const season = ['Winter', 'Spring', 'Summer'][((offset % 3) + 3) % 3];
  const year = 25 + Math.floor(offset / 3);
  return `${season} '${String(year).padStart(2, '0')}`;
}

/**
 * Salesforce writes times as `2014-03-03T10:00:00.000+0000`. Safari, which draws
 * the app on macOS, only reads the offset with a colon.
 */
export function parseSfTime(s: string | null | undefined): number | null {
  if (!s) return null;
  const fixed = /^\d{4}-\d\d-\d\d$/.test(s) ? `${s}T00:00:00Z` : s.replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
  const ms = Date.parse(fixed);
  return Number.isFinite(ms) ? ms : null;
}

/** Whole days from now until a date; negative once it has passed. */
export function daysUntil(s: string | null | undefined, now = Date.now()): number | null {
  const ms = parseSfTime(s);
  if (ms === null) return null;
  return Math.ceil((ms - now) / DAY_MS);
}

/** "Enterprise Edition" becomes "Enterprise"; other names stay as they are. */
export function editionShort(edition: string): string {
  return edition.replace(/\s+Edition$/i, '').trim() || 'Unknown';
}

export type OrgType = 'production' | 'sandbox' | 'trial' | 'developer';

/** What kind of org this is, from the org's own record. */
export function orgType(o: Pick<OrgDetails, 'sandbox' | 'trialExpires' | 'edition'>): OrgType {
  if (o.sandbox) return 'sandbox';
  if (o.trialExpires) return 'trial';
  if (/developer/i.test(o.edition)) return 'developer';
  return 'production';
}

export const ORG_TYPE_LABEL: Record<OrgType, string> = {
  production: 'Production',
  sandbox: 'Sandbox',
  trial: 'Trial or scratch org',
  developer: 'Developer org',
};

/** "In 5 days", "Tomorrow", "Today", "2 days ago". */
export function dueText(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 1) return `in ${days.toLocaleString()} days`;
  if (days === -1) return 'yesterday';
  return `${Math.abs(days).toLocaleString()} days ago`;
}

/** "12 years", "8 months", "3 weeks", "5 days". */
export function ageText(fromMs: number, now = Date.now()): string {
  const days = Math.max(0, Math.floor((now - fromMs) / DAY_MS));
  const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
  if (days >= 365) return plural(Math.floor(days / 365.25), 'year');
  if (days >= 60) return plural(Math.floor(days / 30.44), 'month');
  if (days >= 14) return plural(Math.floor(days / 7), 'week');
  return plural(days, 'day');
}

/** "English (United States)" for "en_US", or the key when the system has no name for it. */
export function languageName(key: string | null): string | null {
  if (!key) return null;
  try {
    const name = new Intl.DisplayNames(undefined, { type: 'language', languageDisplay: 'standard' }).of(key.replace(/_/g, '-'));
    return name && name !== key ? name : key;
  } catch {
    return key;
  }
}

/** "US Dollar". */
export function currencyName(code: string | null): string | null {
  if (!code) return null;
  try {
    const name = new Intl.DisplayNames(undefined, { type: 'currency' }).of(code);
    return name && name !== code ? name : null;
  } catch {
    return null;
  }
}

/** The zone's offset from GMT now, like "GMT−8" or "GMT+5:30". */
export function zoneOffset(zone: string | null, at = new Date()): string | null {
  if (!zone) return null;
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName');
    return part ? part.value.replace('-', '−') : null;
  } catch {
    return null;
  }
}

export function monthName(n: number | null): string | null {
  if (n === null || n < 1 || n > 12) return null;
  return new Date(2000, n - 1, 1).toLocaleString(undefined, { month: 'long' });
}

export function place(o: Pick<OrgDetails, 'city' | 'state' | 'country'>): string | null {
  const parts = [o.city, o.state, o.country].filter((p): p is string => !!p && !!p.trim());
  return parts.length ? parts.join(', ') : null;
}

/** Salesforce's status page for an instance. */
export const trustUrl = (instance: string) => `https://status.salesforce.com/instances/${encodeURIComponent(instance)}`;

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export type LimitCategory = 'api' | 'storage' | 'async' | 'email' | 'events' | 'reports' | 'analytics' | 'dev' | 'other';

export const LIMIT_CATEGORIES: { key: LimitCategory; label: string }[] = [
  { key: 'api', label: 'API' },
  { key: 'storage', label: 'Storage' },
  { key: 'async', label: 'Apex and automation' },
  { key: 'email', label: 'Email' },
  { key: 'events', label: 'Events and streaming' },
  { key: 'reports', label: 'Reports and dashboards' },
  { key: 'analytics', label: 'Analytics and Einstein' },
  { key: 'dev', label: 'Development' },
  { key: 'other', label: 'Other' },
];

export const categoryLabel = (c: LimitCategory) => LIMIT_CATEGORIES.find((x) => x.key === c)?.label ?? 'Other';

/** The period a limit counts over. Daily limits are a rolling 24 hours. */
export type LimitWindow = 'day' | 'hour' | 'month' | 'concurrent' | 'total';

export const WINDOW_LABEL: Record<LimitWindow, string> = {
  day: 'Per day',
  hour: 'Per hour',
  month: 'Per month',
  concurrent: 'At a time',
  total: 'In total',
};

export interface OrgLimit {
  /** The API name, like DailyApiRequests. */
  name: string;
  label: string;
  category: LimitCategory;
  window: LimitWindow;
  /** Megabytes, for storage limits. */
  mb: boolean;
  max: number;
  remaining: number;
  /** max minus remaining, never below zero. */
  used: number;
  /** used / max; above 1 when the org is over. 0 when max is 0. */
  share: number;
}

/** Names for the limits Salesforce reports, as people know them. */
const LIMIT_NAMES: Record<string, string> = {
  ActiveScratchOrgs: 'Active scratch orgs',
  AnalyticsExternalDataSizeMB: 'CRM Analytics external data',
  CdpAiInferenceApiMonthlyLimit: 'Data Cloud AI inference calls',
  ConcurrentAsyncGetReportInstances: 'Async report instances',
  ConcurrentEinsteinDataInsightsStoryCreation: 'Einstein data insights stories',
  ConcurrentEinsteinDiscoveryStoryCreation: 'Einstein Discovery stories',
  ConcurrentSyncReportRuns: 'Concurrent report runs',
  ContentDistViewLimit: 'Content delivery views',
  ContentPublicationLimit: 'Content publications',
  DailyAnalyticsDataflowJobExecutions: 'CRM Analytics dataflow runs',
  DailyAnalyticsUploadedFilesSizeMB: 'CRM Analytics uploads',
  DailyApiRequests: 'API requests',
  DailyAsyncApexExecutions: 'Async Apex executions',
  DailyAsyncApexTests: 'Async Apex test classes',
  DailyBulkApiBatches: 'Bulk API batches',
  DailyBulkV2QueryFileStorageMB: 'Bulk API 2.0 query results',
  DailyBulkV2QueryJobs: 'Bulk API 2.0 query jobs',
  DailyDeliveredPlatformEvents: 'Delivered platform events',
  DailyDurableGenericStreamingApiEvents: 'Generic streaming events (durable)',
  DailyDurableStreamingApiEvents: 'PushTopic events (durable)',
  DailyEinsteinDataInsightsStoryCreation: 'Einstein data insights stories',
  DailyEinsteinDiscoveryPredictAPICalls: 'Einstein Discovery prediction calls',
  DailyEinsteinDiscoveryPredictionsByCDC: 'Einstein Discovery predictions by CDC',
  DailyEinsteinDiscoveryStoryCreation: 'Einstein Discovery stories',
  DailyFunctionsApiCallLimit: 'Functions API calls',
  DailyGenericStreamingApiEvents: 'Generic streaming events',
  DailyScratchOrgs: 'Scratch orgs created',
  DailyStandardVolumePlatformEvents: 'Standard-volume platform events',
  DailyStreamingApiEvents: 'PushTopic events',
  DailyWorkflowEmails: 'Workflow and flow emails',
  DataStorageMB: 'Data storage',
  DurableStreamingApiConcurrentClients: 'Streaming clients (durable)',
  FileStorageMB: 'File storage',
  HourlyAsyncReportRuns: 'Async report runs',
  HourlyDashboardRefreshes: 'Dashboard refreshes',
  HourlyDashboardResults: 'Dashboard results',
  HourlyDashboardStatuses: 'Dashboard status checks',
  HourlyLongTermIdMapping: 'Long-term ID mappings',
  HourlyManagedContentPublicRequests: 'CMS public requests',
  HourlyODataCallout: 'OData callouts',
  HourlyPublishedPlatformEvents: 'Published platform events',
  HourlyPublishedStandardVolumePlatformEvents: 'Published standard-volume events',
  HourlyShortTermIdMapping: 'Short-term ID mappings',
  HourlySyncReportRuns: 'Report runs',
  HourlyTimeBasedWorkflow: 'Time-based workflow',
  MassEmail: 'Mass email',
  MaxContentDocumentsLimit: 'Content documents',
  MonthlyEinsteinDiscoveryStoryCreation: 'Einstein Discovery stories',
  MonthlyPlatformEventsUsageEntitlement: 'Platform event delivery entitlement',
  Package2VersionCreates: 'Package versions created',
  Package2VersionCreatesWithoutValidation: 'Package versions without validation',
  PermissionTypes: 'Permission types',
  PrivateConnectOutboundCalloutHourlyLimitMB: 'Private Connect callout data',
  PublishCallbackUsageInApex: 'Apex publish callbacks',
  SingleEmail: 'Single email',
  StreamingApiConcurrentClients: 'Streaming clients',
};

/** A name for any limit: a known one, or the API name split into words. */
export function limitLabel(name: string): string {
  const known = LIMIT_NAMES[name];
  if (known) return known;
  const words = name
    .replace(/MB$/, '')
    .replace(/^(Daily|Hourly|Monthly|Concurrent)(?=[A-Z])/, '')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => (/^[A-Z\d]{2,}$/.test(w) || /\d/.test(w) ? w : i === 0 ? w : w.toLowerCase()));
  return words.join(' ') || name;
}

export function limitCategory(name: string): LimitCategory {
  if (/Analytics|Einstein|Cdp|AiInference/.test(name)) return 'analytics';
  if (/Streaming|PlatformEvent/.test(name)) return 'events';
  if (/Report|Dashboard/.test(name)) return 'reports';
  if (/Email/.test(name)) return 'email';
  if (/ScratchOrg|Package2|Functions|PermissionTypes/.test(name)) return 'dev';
  if (name === 'DataStorageMB' || name === 'FileStorageMB') return 'storage';
  if (/Api|Bulk|OData|IdMapping|Callout/.test(name)) return 'api';
  if (/Async|Apex|Workflow/.test(name)) return 'async';
  return 'other';
}

export function limitWindow(name: string): LimitWindow {
  if (/^Daily/.test(name) || name === 'SingleEmail' || name === 'MassEmail' || /^Package2VersionCreates/.test(name)) return 'day';
  if (/Hourly/.test(name)) return 'hour';
  if (/Monthly/.test(name)) return 'month';
  if (/^Concurrent|ConcurrentClients$|^Active/.test(name)) return 'concurrent';
  return 'total';
}

export function toLimit(name: string, max: number, remaining: number): OrgLimit {
  const used = Math.max(0, max - remaining);
  return {
    name,
    label: limitLabel(name),
    category: limitCategory(name),
    window: limitWindow(name),
    mb: /MB$/.test(name),
    max,
    remaining,
    used,
    share: max > 0 ? used / max : 0,
  };
}

export function normalizeLimits(result: unknown): OrgLimit[] {
  return rows(result)
    .filter((x) => typeof x.name === 'string' && typeof x.max === 'number')
    .map((x) => toLimit(str(x.name), num(x.max), typeof x.remaining === 'number' ? x.remaining : num(x.max)));
}

/** A limit the org has: Salesforce lists features an org lacks with a maximum of 0. */
export const available = (l: Pick<OrgLimit, 'max'>) => l.max > 0;

/**
 * How worrying a share of a limit is. Salesforce warns about storage at 75% and
 * starts refusing work at 100%, so those are the steps, with 90% as "act now".
 */
export function usageTone(share: number): ToneKey {
  if (share >= 0.9) return 'red';
  if (share >= 0.75) return 'amber';
  return 'green';
}

export type UsageLevel = 'over' | 'critical' | 'high' | 'ok';

export function usageLevel(share: number): UsageLevel {
  if (share > 1) return 'over';
  if (share >= 0.9) return 'critical';
  if (share >= 0.75) return 'high';
  return 'ok';
}

/** "61%", "<1%" for a sliver, "0%". */
export function pctText(share: number): string {
  if (share <= 0) return '0%';
  if (share < 0.01) return '<1%';
  if (share > 0.99 && share < 1) return '99%';
  return `${Math.round(share * 100)}%`;
}

/** Megabytes the way Salesforce's storage page shows them: "512 MB", "12.4 GB", "1.2 TB". */
export function formatMb(mb: number): string {
  const sign = mb < 0 ? '−' : '';
  const n = Math.abs(mb);
  if (n < 1024) return `${sign}${Math.round(n).toLocaleString()} MB`;
  if (n < 1024 * 1024) return `${sign}${trim(n / 1024)} GB`;
  return `${sign}${trim(n / 1024 / 1024)} TB`;
}

const trim = (n: number) => (n >= 100 ? Math.round(n).toLocaleString() : n.toFixed(1).replace(/\.0$/, ''));

/** "1,284", "12.9K", "1.02M": short enough for a card. */
export function compact(n: number): string {
  const a = Math.abs(n);
  if (a < 10_000) return Math.round(n).toLocaleString();
  if (a < 1_000_000) return `${+(n / 1000).toFixed(a < 100_000 ? 1 : 0)}K`;
  if (a < 1_000_000_000) return `${+(n / 1_000_000).toFixed(a < 10_000_000 ? 2 : 1)}M`;
  return `${+(n / 1_000_000_000).toFixed(2)}B`;
}

/** An amount of a limit: megabytes for storage, a count for the rest. */
export const amount = (l: Pick<OrgLimit, 'mb'>, n: number) => (l.mb ? formatMb(n) : Math.round(n).toLocaleString());

export const findLimit = (limits: OrgLimit[], name: string) => limits.find((l) => l.name === name) ?? null;

/** The limits the org is closest to, most used first. Ones it barely touches are left out. */
export function closest(limits: OrgLimit[], n = 8, min = 0.01): OrgLimit[] {
  return limits
    .filter((l) => available(l) && l.share >= min)
    .sort((a, b) => b.share - a.share || a.label.localeCompare(b.label))
    .slice(0, n);
}

export interface LimitFilter {
  search: string;
  category: LimitCategory | 'all';
  showUnavailable: boolean;
}

export function filterLimits(limits: OrgLimit[], f: LimitFilter): OrgLimit[] {
  const q = f.search.trim().toLowerCase();
  return limits.filter(
    (l) =>
      (f.showUnavailable || available(l)) &&
      (f.category === 'all' || l.category === f.category) &&
      (!q || l.label.toLowerCase().includes(q) || l.name.toLowerCase().includes(q) || categoryLabel(l.category).toLowerCase().includes(q)),
  );
}

export type LimitSortKey = 'label' | 'category' | 'used' | 'max' | 'remaining' | 'share';
export interface LimitSort {
  key: LimitSortKey;
  dir: 'asc' | 'desc';
}

export function sortLimits(limits: OrgLimit[], s: LimitSort): OrgLimit[] {
  const sign = s.dir === 'asc' ? 1 : -1;
  const order = (l: OrgLimit) => LIMIT_CATEGORIES.findIndex((c) => c.key === l.category);
  return [...limits].sort((a, b) => {
    let d = 0;
    if (s.key === 'label') d = a.label.localeCompare(b.label);
    else if (s.key === 'category') d = order(a) - order(b) || b.share - a.share;
    else d = a[s.key] - b[s.key];
    return d * sign || a.label.localeCompare(b.label);
  });
}

/** How many limits each category has, counting only those shown. */
export function categoryCounts(limits: OrgLimit[], showUnavailable: boolean): Record<LimitCategory, number> {
  const out = Object.fromEntries(LIMIT_CATEGORIES.map((c) => [c.key, 0])) as Record<LimitCategory, number>;
  limits.filter((l) => showUnavailable || available(l)).forEach((l) => (out[l.category] += 1));
  return out;
}

/** The most-used limit in each category, for a quick read of where the pressure is. */
export function categoryPeaks(limits: OrgLimit[]): { category: LimitCategory; top: OrgLimit; count: number }[] {
  return LIMIT_CATEGORIES.map((c) => {
    const mine = limits.filter((l) => l.category === c.key && available(l));
    const top = mine.reduce<OrgLimit | null>((m, l) => (!m || l.share > m.share ? l : m), null);
    return top ? { category: c.key, top, count: mine.length } : null;
  }).filter((x): x is { category: LimitCategory; top: OrgLimit; count: number } => !!x);
}

// ---------------------------------------------------------------------------
// Licenses and users
// ---------------------------------------------------------------------------

export interface License {
  id: string;
  name: string;
  /** Permission set licenses only. */
  apiName: string | null;
  status: string;
  total: number;
  used: number;
  /** Permission set licenses only, YYYY-MM-DD. */
  expires: string | null;
}

export interface ProfileCount {
  name: string;
  users: number;
}

export interface Licenses {
  /** Null when the person can't read them. */
  user: License[] | null;
  permissionSet: License[] | null;
  profiles: ProfileCount[] | null;
  /** Active internal users who haven't signed in for 90 days. */
  dormant: number | null;
}

const license = (x: Record<string, unknown>): License => ({
  id: str(x.id),
  name: str(x.name) || str(x.apiName) || 'Unnamed license',
  apiName: strOrNull(x.apiName),
  status: str(x.status) || 'Active',
  total: num(x.total),
  used: num(x.used),
  expires: strOrNull(x.expires),
});

export function normalizeLicenses(result: unknown): Licenses {
  const r = (result ?? {}) as Record<string, unknown>;
  return {
    user: Array.isArray(r.user) ? rows(r.user).map(license) : null,
    permissionSet: Array.isArray(r.permissionSet) ? rows(r.permissionSet).map(license) : null,
    profiles: Array.isArray(r.profiles)
      ? rows(r.profiles)
          .map((p) => ({ name: str(p.name) || 'No profile', users: num(p.users) }))
          .filter((p) => p.users > 0)
          .sort((a, b) => b.users - a.users || a.name.localeCompare(b.name))
      : null,
    dormant: numOrNull(r.dormant),
  };
}

export const licenseShare = (l: Pick<License, 'total' | 'used'>) => (l.total > 0 ? l.used / l.total : l.used > 0 ? 1 : 0);
export const licenseLeft = (l: Pick<License, 'total' | 'used'>) => l.total - l.used;

/** A license type the org has some of and hasn't switched off. */
export const inUse = (l: Pick<License, 'total' | 'used' | 'status'>) => (l.total > 0 || l.used > 0) && !/disabled/i.test(l.status);

export type LicenseSort = 'share' | 'total' | 'name';

export function sortLicenses(list: License[], by: LicenseSort): License[] {
  return [...list].sort((a, b) => {
    const d = by === 'name' ? a.name.localeCompare(b.name) : by === 'total' ? b.total - a.total : licenseShare(b) - licenseShare(a) || b.total - a.total;
    return d || a.name.localeCompare(b.name);
  });
}

export function filterLicenses(list: License[], search: string, showAll: boolean): License[] {
  const q = search.trim().toLowerCase();
  return list.filter((l) => (showAll || inUse(l)) && (!q || l.name.toLowerCase().includes(q) || (l.apiName ?? '').toLowerCase().includes(q)));
}

/** "8 left", "Full", "3 over". */
export function leftText(l: Pick<License, 'total' | 'used'>): string {
  const left = licenseLeft(l);
  if (left > 0) return `${left.toLocaleString()} left`;
  if (left === 0) return 'Full';
  return `${Math.abs(left).toLocaleString()} over`;
}

/** Whether a permission set license runs out soon (30 days) or has. */
export function expiry(l: Pick<License, 'expires'>, now = Date.now()): { days: number; tone: ToneKey | null } | null {
  const days = daysUntil(l.expires, now);
  if (days === null) return null;
  return { days, tone: days < 0 ? 'red' : days <= 30 ? 'amber' : null };
}

/** Licenses that need a look: nearly full, over, or expiring within 30 days. */
export function licenseAlerts(list: License[], now = Date.now()): License[] {
  return list.filter((l) => inUse(l) && (licenseShare(l) >= 0.9 || (expiry(l, now)?.tone ?? null) !== null));
}

/** The biggest profiles, with the rest folded into one row. */
export function topProfiles(list: ProfileCount[], n: number): { rows: ProfileCount[]; rest: { profiles: number; users: number } | null } {
  if (list.length <= n) return { rows: list, rest: null };
  const shown = list.slice(0, n - 1);
  const others = list.slice(n - 1);
  return { rows: shown, rest: { profiles: others.length, users: others.reduce((s, p) => s + p.users, 0) } };
}

export const activeUsers = (l: Licenses | null) => (l?.profiles ? l.profiles.reduce((s, p) => s + p.users, 0) : null);

// ---------------------------------------------------------------------------
// Installed packages
// ---------------------------------------------------------------------------

export interface InstalledPackage {
  id: string;
  packageId: string;
  name: string;
  namespace: string | null;
  versionId: string;
  versionName: string;
  version: string;
}

export function normalizePackages(result: unknown): InstalledPackage[] {
  return rows(result)
    .map((x) => ({
      id: str(x.id),
      packageId: str(x.packageId),
      name: str(x.name) || 'Unnamed package',
      namespace: strOrNull(x.namespace),
      versionId: str(x.versionId),
      versionName: str(x.versionName),
      version: str(x.version),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function filterPackages(list: InstalledPackage[], search: string): InstalledPackage[] {
  const q = search.trim().toLowerCase();
  if (!q) return list;
  return list.filter((p) => [p.name, p.namespace ?? '', p.version, p.versionName].some((v) => v.toLowerCase().includes(q)));
}

// ---------------------------------------------------------------------------
// Digital Wallet
// ---------------------------------------------------------------------------

export interface WalletAlert {
  /** "ThresholdPercent" or "ThresholdUnits". */
  type: string;
  value: number;
  at: string;
  notified: boolean;
}

export interface WalletCard {
  key: string;
  developerName: string;
  /** "Data Cloud Credits" from "DataCloudCredits". */
  name: string;
  /** "Production" or "Sandbox". */
  env: string;
  /** PrePurchased, PayGo, PreCommitted or Unlimited. */
  model: string;
  used: number;
  /** 0 when the card has no fixed entitlement (pay as you go, unlimited). */
  total: number;
  /** Share used, 0 to 1, or null without an entitlement. */
  share: number | null;
  alerts: WalletAlert[];
}

export interface Wallet {
  available: boolean;
  /** Salesforce's words when it isn't available. */
  message: string;
  cards: WalletCard[];
}

/** A field whatever its spelling: "unitsConsumed", "UnitsConsumed" or "sfdw__UnitsConsumed__c". */
function pick(x: Record<string, unknown>, name: string): unknown {
  if (name in x) return x[name];
  const want = name.toLowerCase();
  const key = Object.keys(x).find((k) => k.toLowerCase().replace(/^sfdw__/, '').replace(/__c$/, '') === want);
  return key ? x[key] : undefined;
}
const anyNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : 0);

/** "Data Cloud Credits" from "DataCloudCredits" or "Data_Cloud_Credits". */
export function cardName(developerName: string): string {
  const words = developerName
    .replace(/__c$/, '')
    .replace(/_+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();
  return words || 'Consumption card';
}

export const USAGE_MODELS: Record<string, string> = { PrePurchased: 'Pre-purchased', PayGo: 'Pay as you go', PreCommitted: 'Pre-committed', Unlimited: 'Unlimited' };
export const usageModelLabel = (m: string) => USAGE_MODELS[m] ?? cardName(m);

export function normalizeWallet(result: unknown): Wallet {
  const r = (result ?? {}) as { available?: unknown; message?: unknown; cards?: unknown };
  const cards = rows(r.cards).map((x, i): WalletCard => {
    const developerName = str(pick(x, 'cardDefinitionDeveloperName'));
    const used = anyNum(pick(x, 'unitsConsumed'));
    const total = anyNum(pick(x, 'totalEntitlement'));
    const model = str(pick(x, 'usageModel'));
    const env = str(pick(x, 'businessEnvType'));
    const alerts = rows(pick(x, 'consumptionAlerts'))
      .map((a) => ({ type: str(pick(a, 'alertTriggerType')), value: anyNum(pick(a, 'alertTriggerValue')), at: str(pick(a, 'createdDate')), notified: pick(a, 'isNotificationSent') === true }))
      .sort((a, b) => b.at.localeCompare(a.at));
    return { key: `${developerName}|${env}|${model}|${i}`, developerName, name: cardName(developerName), env, model, used, total, share: total > 0 && model !== 'Unlimited' ? used / total : null, alerts };
  });
  // Production first, then the fullest.
  cards.sort((a, b) => Number(b.env === 'Production') - Number(a.env === 'Production') || (b.share ?? -1) - (a.share ?? -1) || a.name.localeCompare(b.name));
  return { available: r.available !== false, message: str(r.message), cards };
}

/** "Alert at 75%" or "Alert at 90,000 units". */
export function alertText(a: WalletAlert): string {
  return a.type === 'ThresholdPercent' ? `${a.value}%` : `${a.value.toLocaleString()} units`;
}

/** "8.4M", "182K", "3.4": short numbers for big unit counts. */
export function units(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${+(n / 1e9).toFixed(abs >= 1e10 ? 0 : 1)}B`;
  if (abs >= 1e6) return `${+(n / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e4) return `${+(n / 1e3).toFixed(0)}K`;
  return Number.isInteger(n) ? n.toLocaleString() : (+n.toFixed(2)).toLocaleString();
}
