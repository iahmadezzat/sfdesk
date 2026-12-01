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
export const installDone = (i: InstallInfo) => i.status === 'SUCCESS' || i.status === 'ERROR';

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

/** Why a beta version can't be released yet, in a few words for a menu, or null. */
export function promoteBlocker(v: VersionInfo): string | null {
  if (v.released) return 'already released';
  if (v.validationSkipped) return 'not validated';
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
