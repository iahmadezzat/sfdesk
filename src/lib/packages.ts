// Packages: a Dev Hub's packages and versions, version builds and installs, as
// the core returns them (see packages.rs), and what the page works out from them.

import type { ToneKey } from '../theme/tokens';
import type { PackageDir } from './analyzer';

export type PackageType = 'Managed' | 'Unlocked';

export interface PackageInfo {
  /** 0Ho: the package in the Dev Hub. */
  id: string;
  /** 033: the package as subscribers see it. */
  subscriberId: string | null;
  name: string;
  description: string | null;
  namespace: string | null;
  type: PackageType | null;
  alias: string | null;
  orgDependent: boolean;
  errorUsername: string | null;
  createdBy: string | null;
}

export interface VersionInfo {
  /** 05i. */
  id: string | null;
  /** 04t: what people install. */
  versionId: string;
  packageId: string | null;
  name: string | null;
  description: string | null;
  version: string | null;
  alias: string | null;
  released: boolean;
  passwordProtected: boolean;
  created: string | null;
  installUrl: string | null;
  /** Percent of Apex covered, when the version was built with code coverage. */
  coverage: number | null;
  coveragePassed: boolean | null;
  validationSkipped: boolean;
  branch: string | null;
  tag: string | null;
  ancestor: string | null;
  buildSeconds: number | null;
  createdBy: string | null;
}

export type BuildStatus = 'Queued' | 'InProgress' | 'Success' | 'Error' | string;

export interface BuildInfo {
  /** 08c. */
  id: string;
  status: BuildStatus;
  packageId: string | null;
  packageName: string | null;
  versionId: string | null;
  version: string | null;
  tag: string | null;
  branch: string | null;
  created: string | null;
  errors: string[];
}

export interface InstallInfo {
  /** 0Hf. */
  id: string;
  status: string;
  versionId: string | null;
  errors: string[];
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export function normalizePackages(raw: unknown): PackageInfo[] {
  return arr(raw)
    .map(rec)
    .map((r) => ({
      id: str(r.id) ?? '',
      subscriberId: str(r.subscriberId),
      name: str(r.name) ?? 'Unnamed package',
      description: str(r.description),
      namespace: str(r.namespace),
      type: (r.type === 'Managed' || r.type === 'Unlocked' ? r.type : null) as PackageType | null,
      alias: str(r.alias),
      orgDependent: r.orgDependent === true,
      errorUsername: str(r.errorUsername),
      createdBy: str(r.createdBy),
    }))
    .filter((p) => p.id)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** "1.10.0.2" sorts after "1.9.0.12". */
export function compareVersions(a: string | null, b: string | null): number {
  const pa = (a ?? '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = (b ?? '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function normalizeVersions(raw: unknown): VersionInfo[] {
  return arr(raw)
    .map(rec)
    .map((r) => ({
      id: str(r.id),
      versionId: str(r.versionId) ?? '',
      packageId: str(r.packageId),
      name: str(r.name),
      description: str(r.description),
      version: str(r.version),
      alias: str(r.alias),
      released: r.released === true,
      passwordProtected: r.passwordProtected === true,
      created: str(r.created),
      installUrl: str(r.installUrl),
      coverage: num(r.coverage),
      coveragePassed: typeof r.coveragePassed === 'boolean' ? r.coveragePassed : null,
      validationSkipped: r.validationSkipped === true,
      branch: str(r.branch),
      tag: str(r.tag),
      ancestor: str(r.ancestor),
      buildSeconds: num(r.buildSeconds),
      createdBy: str(r.createdBy),
    }))
    .filter((v) => v.versionId)
    .sort((a, b) => compareVersions(b.version, a.version));
}

export function normalizeBuild(raw: unknown): BuildInfo {
  const r = rec(raw);
  return {
    id: str(r.id) ?? '',
    status: str(r.status) ?? 'Queued',
    packageId: str(r.packageId),
    packageName: str(r.packageName),
    versionId: str(r.versionId),
    version: str(r.version),
    tag: str(r.tag),
    branch: str(r.branch),
    created: str(r.created),
    errors: arr(r.errors).filter((x): x is string => typeof x === 'string'),
  };
}

export function normalizeInstall(raw: unknown): InstallInfo {
  const r = rec(raw);
  return {
    id: str(r.id) ?? '',
    status: str(r.status) ?? 'IN_PROGRESS',
    versionId: str(r.versionId),
    errors: arr(r.errors).filter((x): x is string => typeof x === 'string'),
  };
}

export const buildDone = (b: BuildInfo) => b.status === 'Success' || b.status === 'Error';

/**
 * Built, but validation still runs (built with async validation). The version
 * exists and can be installed for testing; it can be released once this ends.
 */
export const buildValidating = (b: BuildInfo) => b.status === 'PerformingValidations';

/**
 * The steps Salesforce reports while it builds a version, in the order they
 * come. Queued is before the first; InProgress is what older API versions say
 * for all of them.
 */
export const BUILD_STEPS = ['Initializing', 'VerifyingFeaturesAndSettings', 'VerifyingDependencies', 'VerifyingMetadata', 'FinalizingPackageVersion'] as const;

/** Which build step is under way: 0 while queued, 1 to 5 while building, 6 once built. */
export function buildStep(status: BuildStatus): number {
  if (status === 'Queued') return 0;
  if (status === 'Success' || status === 'Error' || status === 'PerformingValidations') return BUILD_STEPS.length + 1;
  const i = (BUILD_STEPS as readonly string[]).indexOf(status);
  return i < 0 ? 1 : i + 1;
}

/**
 * How long recent builds of a package took, in seconds: the middle of the last
 * few, counting only ones built the same way (skipping validation is much
 * faster) when that's known. Null with fewer than three to go on.
 */
export function typicalBuildSeconds(versions: VersionInfo[], skipped: boolean | null): number | null {
  const times = [...versions]
    .filter((v) => v.buildSeconds !== null && v.buildSeconds > 0 && (skipped === null || v.validationSkipped === skipped))
    .sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''))
    .slice(0, 9)
    .map((v) => v.buildSeconds as number)
    .sort((a, b) => a - b);
  if (times.length < 3) return null;
  const mid = times.length >> 1;
  return times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
}

/** "about 12 min", "about 1 h 20 min", "under a minute". */
export function aboutMinutes(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 1) return 'under a minute';
  if (m < 60) return `about ${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `about ${h} h${r ? ` ${r} min` : ''}`;
}

/**
 * sf's times have no time zone. Version lists give UTC ("2026-11-26 09:14");
 * build requests give this computer's own time. Either may also come as ISO.
 */
export function sfTime(text: string | null, zone: 'utc' | 'local'): number | null {
  if (!text) return null;
  const iso = text.trim().replace(' ', 'T');
  const zoned = /(Z|[+-]\d\d:?\d\d)$/.test(iso);
  const at = Date.parse(zoned || zone === 'local' ? iso : `${iso}Z`);
  return Number.isFinite(at) ? at : null;
}
export const installDone = (i: InstallInfo) => i.status === 'SUCCESS' || i.status === 'ERROR';

/** A build the Packages page shows, with what sfDesk knows about it. */
export interface Followed extends BuildInfo {
  /** The Dev Hub it's in. */
  hub: string;
  /** What the build dialog asked for, when sfDesk started it. */
  requested: string | null;
  versionName: string | null;
  skipped: boolean | null;
  /** It was built with async validation: the version existed while Salesforce validated it. */
  afterValidation?: boolean;
  /** It failed, and its errors (only its report has them) aren't read yet. */
  errorsPending?: boolean;
  /** Failed reads of those errors, and when to try again. */
  errorsMissed?: number;
  errorsNextAt?: number;
}

/**
 * Folds a Dev Hub's list of builds into the ones the page has: running builds it
 * didn't know about (started on the command line, in CI, or before sfDesk
 * opened) join, and known ones move on. Also returns the builds that just ended,
 * and the ones that just became installable while validation still runs.
 */
export function mergeBuilds(prev: Followed[], list: BuildInfo[], hub: string): { next: Followed[]; ended: Followed[]; validating: Followed[] } {
  const next = [...prev];
  const ended: Followed[] = [];
  const validating: Followed[] = [];
  let changed = false;
  for (const b of list) {
    if (!b.id) continue;
    const i = next.findIndex((x) => x.id === b.id);
    if (i < 0) {
      if (!buildDone(b)) {
        next.push({ ...b, hub, requested: null, versionName: null, skipped: null, afterValidation: buildValidating(b) });
        changed = true;
      }
      continue;
    }
    const was = next[i];
    if (was.status === b.status && was.versionId === b.versionId) continue;
    const errors = b.errors.length ? b.errors : was.errors;
    const now: Followed = {
      ...was,
      ...b,
      hub: was.hub,
      packageId: was.packageId ?? b.packageId,
      packageName: was.packageName ?? b.packageName,
      errors,
      afterValidation: was.afterValidation || buildValidating(was) || buildValidating(b),
      errorsPending: b.status === 'Error' && !errors.length,
    };
    next[i] = now;
    changed = true;
    if (buildDone(now) && !buildDone(was)) ended.push(now);
    else if (buildValidating(now) && !buildValidating(was)) validating.push(now);
  }
  return { next: changed ? next : prev, ended, validating };
}

/** Statuses as people read them: Salesforce's own words for a build's steps. */
export function buildStatusText(status: BuildStatus): string {
  switch (status) {
    case 'Queued':
      return 'Queued';
    case 'InProgress':
      return 'Building';
    case 'Success':
      return 'Built';
    case 'Error':
      return 'Failed';
    case 'Initializing':
      return 'Starting';
    case 'VerifyingFeaturesAndSettings':
      return 'Checking features and settings';
    case 'VerifyingDependencies':
      return 'Checking dependencies';
    case 'VerifyingMetadata':
      return 'Checking metadata';
    case 'FinalizingPackageVersion':
      return 'Finishing';
    case 'PerformingValidations':
      return 'Validating';
    default:
      return status.replace(/([a-z])([A-Z])/g, '$1 $2');
  }
}

export function buildTone(status: BuildStatus): ToneKey {
  return status === 'Success' ? 'green' : status === 'Error' ? 'red' : 'amber';
}

/** The install link people share. Sandboxes use test.salesforce.com. */
export function installLink(versionId: string, sandbox = false): string {
  return `https://${sandbox ? 'test' : 'login'}.salesforce.com/packaging/installPackage.apexp?p0=${versionId}`;
}

export const coverageTone = (pct: number | null): ToneKey => (pct === null ? 'gray' : pct >= 75 ? 'green' : pct >= 60 ? 'amber' : 'red');

/**
 * Why a version shows no coverage number. Coverage is worked out only when a
 * version is validated and built with code coverage on, and never for
 * org-dependent packages.
 */
export function noCoverageReason(v: VersionInfo, orgDependent = false): { text: string; why: string } {
  if (v.validationSkipped) return { text: 'Not validated', why: 'Built with validation skipped, so Salesforce didn’t check dependencies or metadata, or work out code coverage. It can be tested, but never released.' };
  if (orgDependent) return { text: '–', why: 'Salesforce doesn’t work out code coverage for org-dependent packages. They can be released without it.' };
  if (v.coveragePassed === true) return { text: '–', why: 'Passed the code coverage check.' };
  if (v.released) return { text: '–', why: 'No code coverage recorded for this version.' };
  return { text: '–', why: 'Built without code coverage. To release a version, build it with code coverage on.' };
}

/**
 * Why a beta version can't be released yet, in a few words for a menu, or null.
 * Salesforce doesn't compute coverage for org-dependent packages, so they're
 * released without it.
 */
export function promoteBlocker(v: VersionInfo, orgDependent = false): string | null {
  if (v.released) return 'already released';
  if (v.validationSkipped) return 'not validated';
  if (orgDependent) return null;
  if (v.coverage === null && v.coveragePassed === null) return 'no code coverage';
  if (v.coveragePassed === false || (v.coverage !== null && v.coverage < 75)) return 'coverage under 75%';
  return null;
}

// ---------------------------------------------------------------------------
// The project a version is built from
// ---------------------------------------------------------------------------

export interface ProjectPackage {
  /** The package folder in sfdx-project.json. */
  dir: PackageDir;
  /** The package's alias there. */
  alias: string;
}

/** The project's folder for a package, found through its alias in packageAliases. */
export function projectPackage(dirs: PackageDir[], aliases: Record<string, string>, packageId: string): ProjectPackage | null {
  const match = (id: string) => id === packageId || (id.length >= 15 && packageId.startsWith(id.slice(0, 15)));
  for (const [alias, id] of Object.entries(aliases)) {
    if (!match(id)) continue;
    const dir = dirs.find((d) => d.package === alias);
    if (dir) return { dir, alias };
  }
  return null;
}

/** Package folders that have no package yet, for a new package. */
export function freeFolders(dirs: PackageDir[], aliases: Record<string, string>): PackageDir[] {
  return dirs.filter((d) => !d.package || !(d.package in aliases));
}

/** sf's own number for the next build: the folder's versionNumber, else 0.1.0.NEXT. */
export function nextVersionNumber(dir: PackageDir | null): string {
  const v = dir?.versionNumber?.trim();
  return v && /^\d+\.\d+\.\d+\.(\d+|NEXT)$/.test(v) ? v : '0.1.0.NEXT';
}

export const validVersionNumber = (v: string) => /^\d{1,9}\.\d{1,9}\.\d{1,9}\.(\d{1,9}|NEXT)$/.test(v.trim());

/** Text sf can take on its command line (Windows runs it through a batch file). */
export function argProblem(v: string, what: string): string | null {
  if (/["%]/.test(v)) return `A ${what} can’t contain " or %.`;
  if (v.trim().startsWith('-')) return `A ${what} can’t start with a dash.`;
  return null;
}

export const shortId = (id: string) => (id.length > 15 ? id.slice(0, 15) : id);

/**
 * Whether sf failed because the org can't hold packages: Dev Hub is on, but its
 * "Unlocked Packages and Second-Generation Managed Packages" setting is off, or the
 * user lacks the permission for them. Salesforce then doesn't offer Package2 at all.
 */
export function packagingOff(error: string): boolean {
  return /sObject type '(Package2|SubscriberPackage)\w*' is not supported/i.test(error);
}
