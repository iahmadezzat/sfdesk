// Sample Dev Hub packages for the browser preview: an unlocked and a managed
// package with a few versions each, builds that move along each time they're
// asked about, and installs that finish after a few checks.

const DAY = 86_400_000;
const date = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 16).replace('T', ' ');

interface MockVersion {
  id: string;
  versionId: string;
  packageId: string;
  name: string;
  description: string | null;
  version: string;
  alias: string | null;
  released: boolean;
  passwordProtected: boolean;
  created: string;
  installUrl: string;
  coverage: number | null;
  coveragePassed: boolean | null;
  validationSkipped: boolean;
  branch: string | null;
  tag: string | null;
  ancestor: string | null;
  buildSeconds: number;
  createdBy: string;
}

const PACKAGES = [
  { id: '0Ho5j000000CaRgCAK', subscriberId: '0335j000000GrqhAAC', name: 'DreamHouse', description: 'Property listings, brokers and mortgage tools', namespace: null, type: 'Unlocked', alias: 'DreamHouse', orgDependent: false, errorUsername: null, createdBy: 'Alex Rivera' },
  { id: '0Ho5j000000CaRlCAK', subscriberId: '0335j000000GrqmAAC', name: 'DreamHouse Utils', description: 'Shared Apex utilities', namespace: null, type: 'Unlocked', alias: 'DreamHouse Utils', orgDependent: false, errorUsername: null, createdBy: 'Alex Rivera' },
  { id: '0Ho5j000000CaSaCAK', subscriberId: '0335j000000GrrBAAS', name: 'Acme Insights', description: 'Managed analytics package for AppExchange', namespace: 'acmeins', type: 'Managed', alias: null, orgDependent: false, errorUsername: 'devhub@acme.example', createdBy: 'Priya Shah' },
];

const v = (pkg: string, n: number, version: string, o: Partial<MockVersion>): MockVersion => {
  const versionId = `04t5j000000N${pkg.slice(10, 12)}${String(n).padStart(2, '0')}QAA`.slice(0, 18);
  return {
    id: `05i5j000000Ab${String(n).padStart(2, '0')}${pkg.slice(11, 13)}AA`.slice(0, 18),
    versionId,
    packageId: pkg,
    name: 'ver',
    description: null,
    version,
    alias: null,
    released: false,
    passwordProtected: false,
    created: date(30),
    installUrl: `https://login.salesforce.com/packaging/installPackage.apexp?p0=${versionId}`,
    coverage: 82,
    coveragePassed: true,
    validationSkipped: false,
    branch: null,
    tag: null,
    ancestor: null,
    buildSeconds: 412,
    createdBy: 'Alex Rivera',
    ...o,
  };
};

const VERSIONS: MockVersion[] = [
  v(PACKAGES[0].id, 1, '2.1.0.1', { name: 'Winter', released: true, created: date(120), tag: 'v2.1.0', coverage: 79 }),
  v(PACKAGES[0].id, 2, '2.2.0.3', { name: 'Spring', released: true, created: date(64), tag: 'v2.2.0', coverage: 81 }),
  v(PACKAGES[0].id, 3, '2.3.0.1', { name: 'Summer', released: true, created: date(21), tag: 'v2.3.0', coverage: 84, alias: 'DreamHouse@2.3.0-1' }),
  v(PACKAGES[0].id, 4, '2.4.0.1', { name: 'Spring', description: 'Mortgage calculator and saved searches', created: date(3), branch: 'main', coverage: 86, buildSeconds: 538 }),
  v(PACKAGES[0].id, 5, '2.4.0.2', { name: 'Spring', description: 'Fixes from UAT', created: date(1), branch: 'main', coverage: null, coveragePassed: null, validationSkipped: true, buildSeconds: 74 }),
  v(PACKAGES[1].id, 6, '1.0.0.2', { name: 'Utils', released: true, created: date(200), coverage: 92 }),
  v(PACKAGES[1].id, 7, '1.1.0.1', { name: 'Utils', created: date(9), coverage: 68, coveragePassed: false }),
  v(PACKAGES[2].id, 8, '1.6.0.4', { name: 'Atlas', released: true, created: date(90), passwordProtected: true, coverage: 88, createdBy: 'Priya Shah' }),
  v(PACKAGES[2].id, 9, '1.7.0.2', { name: 'Atlas', created: date(6), passwordProtected: true, coverage: 90, ancestor: '1.6.0.4', createdBy: 'Priya Shah' }),
];

export const mockPackageList = () => PACKAGES.map((p) => ({ ...p }));

export function mockVersions(packageId: string) {
  return VERSIONS.filter((x) => x.packageId === packageId).map((x) => ({ ...x }));
}

export function mockPromote(versionId: string): boolean {
  const found = VERSIONS.find((x) => x.versionId === versionId);
  if (!found) return false;
  found.released = true;
  return true;
}

// Builds move one step every STEP_MS, however often they're asked about, as
// they do in a Dev Hub. One build, started "elsewhere" a few minutes ago, is
// already checking metadata when the preview opens.
const STEPS = ['Queued', 'Initializing', 'VerifyingFeaturesAndSettings', 'VerifyingDependencies', 'VerifyingMetadata', 'FinalizingPackageVersion', 'Success'];
const STEP_MS = 20_000;
interface MockBuild {
  /** The step it was at `t0`, and when that was. */
  base: number;
  t0: number;
  packageId: string;
  packageName: string;
  version: string;
  tag: string | null;
  branch: string | null;
  created: string;
  fail: boolean;
  coverage: boolean;
  skip: boolean;
  name: string | null;
  description: string | null;
  /** Extra steps' time spent on the first step: the seeded build checks metadata for a while. */
  slow?: number;
  n: number;
}
const builds = new Map<string, MockBuild>();
let buildN = 0;

/** sf gives a build's CreatedDate in this computer's time, with no zone. */
const localStamp = (at: number) => {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

builds.set('08c5j00000000S1AAA', { base: 4, t0: Date.now(), slow: 30, packageId: PACKAGES[0].id, packageName: PACKAGES[0].name, version: '2.5.0.1', tag: null, branch: 'release/2.5', created: localStamp(Date.now() - 5 * 60_000), fail: false, coverage: true, skip: false, name: 'Summer', description: null, n: 0 });

export function mockStartBuild(packageId: string, version: string | null, o: { tag: string | null; branch: string | null; coverage: boolean; skip: boolean; name: string | null; description: string | null }) {
  const n = ++buildN;
  const id = `08c5j00000${String(n).padStart(5, '0')}AAA`;
  const number = (version ?? '2.4.0.NEXT').replace('NEXT', String(3 + n));
  const pkg = PACKAGES.find((p) => p.id === packageId);
  builds.set(id, { base: 0, t0: Date.now(), packageId, packageName: pkg?.name ?? '', version: number, tag: o.tag, branch: o.branch, created: localStamp(Date.now()), fail: /fail/i.test(o.tag ?? ''), coverage: o.coverage, skip: o.skip, name: o.name, description: o.description, n });
  return mockBuildReport(id);
}

export function mockBuildReport(id: string) {
  const b = builds.get(id);
  if (!b) return null;
  const elapsed = Date.now() - b.t0;
  // The seeded build stays on its first step `slow` steps longer, like a long metadata check.
  const step = Math.min(STEPS.length - 1, b.base + Math.floor(Math.max(0, elapsed - (b.slow ?? 0) * STEP_MS) / STEP_MS));
  const failed = b.fail && step >= 4;
  const status = failed ? 'Error' : STEPS[step];
  const done = status === 'Success';
  const versionId = done ? `04t5j000000Nb${String(b.n).padStart(3, '0')}QAA`.slice(0, 18) : null;
  if (done && !VERSIONS.some((x) => x.versionId === versionId)) {
    VERSIONS.push(v(b.packageId, 40 + b.n, b.version, { versionId: versionId!, name: b.name ?? 'Spring', description: b.description, created: date(0), tag: b.tag, branch: b.branch, coverage: b.coverage ? 85 : null, coveragePassed: b.coverage ? true : null, validationSkipped: b.skip, buildSeconds: 380 }));
  }
  return { id, status, packageId: b.packageId, packageName: b.packageName, versionId, version: done ? b.version : null, tag: b.tag, branch: b.branch, created: b.created, createdBy: '0055j000000AbCdAAK', errors: failed ? ['force-app/main/default/classes/MortgageService.cls: Variable does not exist: rate (line 41)', 'Dependent class is invalid and needs recompilation: PropertyController'] : [] };
}

/** Like sf's list: no errors in it, those come from the report. */
export function mockBuildList() {
  return [...builds.keys()].map((id) => ({ ...mockBuildReport(id)!, errors: [] })).reverse();
}

const installs = new Map<string, { n: number; versionId: string }>();
let installN = 0;

export function mockStartInstall(versionId: string) {
  const id = `0Hf5j00000${String(++installN).padStart(5, '0')}AAA`;
  installs.set(id, { n: 0, versionId });
  return { id, status: 'IN_PROGRESS', versionId, errors: [] };
}

export function mockInstallReport(id: string) {
  const i = installs.get(id);
  if (!i) return null;
  i.n++;
  return { id, status: i.n >= 3 ? 'SUCCESS' : 'IN_PROGRESS', versionId: i.versionId, errors: [] };
}
