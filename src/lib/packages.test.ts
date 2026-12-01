import { describe, expect, it } from 'vitest';
import { argProblem, buildDone, buildStatusText, compareVersions, freeFolders, installLink, nextVersionNumber, normalizeBuild, normalizeInstall, normalizePackages, normalizeVersions, packagingOff, projectPackage, promoteBlocker, validVersionNumber, type VersionInfo } from './packages';

const version = (o: Partial<VersionInfo>): VersionInfo => ({
  id: null,
  versionId: '04t000000000001AAA',
  packageId: null,
  name: null,
  description: null,
  version: '1.0.0.1',
  alias: null,
  released: false,
  passwordProtected: false,
  created: null,
  installUrl: null,
  coverage: 80,
  coveragePassed: true,
  validationSkipped: false,
  branch: null,
  tag: null,
  ancestor: null,
  buildSeconds: null,
  createdBy: null,
  ...o,
});

describe('versions', () => {
  it('compares version numbers part by part', () => {
    expect(compareVersions('1.10.0.2', '1.9.0.12')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0.1', '2.0.0.1')).toBe(0);
    expect(compareVersions('1.0', '1.0.0.1')).toBeLessThan(0);
    expect(compareVersions(null, '0.0.0.1')).toBeLessThan(0);
  });

  it('reads versions newest first and drops ones without an ID', () => {
    const list = normalizeVersions([
      { versionId: '04tA', version: '1.9.0.12', released: true, coverage: 81 },
      { versionId: '04tB', version: '1.10.0.2', coverage: '85' },
      { version: '2.0.0.1' },
      'junk',
    ]);
    expect(list.map((v) => v.versionId)).toEqual(['04tB', '04tA']);
    expect(list[0].coverage).toBeNull();
    expect(list[1]).toMatchObject({ released: true, coverage: 81, passwordProtected: false });
  });

  it('says why a version cannot be released', () => {
    expect(promoteBlocker(version({}))).toBeNull();
    expect(promoteBlocker(version({ released: true }))).toBe('already released');
    expect(promoteBlocker(version({ validationSkipped: true, coverage: null, coveragePassed: null }))).toBe('not validated');
    expect(promoteBlocker(version({ coverage: null, coveragePassed: null }))).toBe('no code coverage');
    expect(promoteBlocker(version({ coverage: 68, coveragePassed: false }))).toBe('coverage under 75%');
    expect(promoteBlocker(version({ coverage: 74, coveragePassed: null }))).toBe('coverage under 75%');
  });

  it('checks version numbers sf takes', () => {
    expect(validVersionNumber('1.2.0.NEXT')).toBe(true);
    expect(validVersionNumber(' 1.2.0.4 ')).toBe(true);
    expect(validVersionNumber('1.2.0')).toBe(false);
    expect(validVersionNumber('1.2.0.next')).toBe(false);
  });
});

describe('packages, builds and installs', () => {
  it('reads packages sorted by name, with a known type only', () => {
    const list = normalizePackages([
      { id: '0HoB', name: 'Zeta', type: 'Managed', namespace: 'zz' },
      { id: '0HoA', name: 'Alpha', type: 'Weird' },
      { name: 'No ID' },
    ]);
    expect(list.map((p) => p.name)).toEqual(['Alpha', 'Zeta']);
    expect(list[0].type).toBeNull();
    expect(list[1]).toMatchObject({ type: 'Managed', namespace: 'zz', orgDependent: false });
  });

  it('reads build and install reports', () => {
    const b = normalizeBuild({ id: '08c1', status: 'Error', errors: ['bad', 3] });
    expect(b).toMatchObject({ id: '08c1', status: 'Error', errors: ['bad'] });
    expect(buildDone(b)).toBe(true);
    expect(buildDone(normalizeBuild({ id: '08c2' }))).toBe(false);
    expect(normalizeInstall({ id: '0Hf1' })).toMatchObject({ status: 'IN_PROGRESS', errors: [] });
  });

  it('words build steps for people', () => {
    expect(buildStatusText('VerifyingMetadata')).toBe('Checking metadata');
    expect(buildStatusText('Success')).toBe('Built');
    expect(buildStatusText('SomethingNew')).toBe('Something New');
  });

  it('makes install links for production and sandboxes', () => {
    expect(installLink('04tX')).toBe('https://login.salesforce.com/packaging/installPackage.apexp?p0=04tX');
    expect(installLink('04tX', true)).toBe('https://test.salesforce.com/packaging/installPackage.apexp?p0=04tX');
  });
});

describe('the project', () => {
  const dirs = [
    { path: 'force-app', package: 'DreamHouse', versionNumber: '2.4.0.NEXT', default: true },
    { path: 'utils', package: 'Utils' },
    { path: 'unpackaged' },
  ];
  const aliases = { DreamHouse: '0Ho5j000000CaRgCAK', 'DreamHouse@2.3.0-1': '04t5j000000N0C03QA', Utils: '0Ho5j000000CaRl' };

  it('finds a package’s folder through its alias, with 15 or 18 character IDs', () => {
    expect(projectPackage(dirs, aliases, '0Ho5j000000CaRgCAK')).toMatchObject({ alias: 'DreamHouse', dir: { path: 'force-app' } });
    expect(projectPackage(dirs, aliases, '0Ho5j000000CaRlCAK')).toMatchObject({ alias: 'Utils', dir: { path: 'utils' } });
    expect(projectPackage(dirs, aliases, '0Ho5j000000CaSaCAK')).toBeNull();
  });

  it('lists folders that have no package yet', () => {
    expect(freeFolders(dirs, aliases).map((d) => d.path)).toEqual(['unpackaged']);
  });

  it('starts from the folder’s version number', () => {
    expect(nextVersionNumber(dirs[0])).toBe('2.4.0.NEXT');
    expect(nextVersionNumber(dirs[1])).toBe('0.1.0.NEXT');
    expect(nextVersionNumber({ path: 'x', versionNumber: '1.0' })).toBe('0.1.0.NEXT');
    expect(nextVersionNumber(null)).toBe('0.1.0.NEXT');
  });

  it('refuses text sf cannot take on Windows', () => {
    expect(argProblem('Spring release', 'name')).toBeNull();
    expect(argProblem('50% off', 'name')).toMatch(/can’t contain/);
    expect(argProblem('say "hi"', 'description')).toMatch(/can’t contain/);
    expect(argProblem('-x', 'tag')).toMatch(/dash/);
  });
});

describe('packagingOff', () => {
  it('spots a Dev Hub without packaging turned on', () => {
    const sf = "AppAnalyticsEnabled,RecommendedVersionId from Package2 ORDER BY NamespacePrefix ^ ERROR at Row:1:Column:282 sObject type 'Package2' is not supported. If you are attempting to use a custom object, be sure to append the '__c' after the entity name.";
    expect(packagingOff(sf)).toBe(true);
    expect(packagingOff("sObject type 'Package2Version' is not supported.")).toBe(true);
  });

  it('leaves other errors alone', () => {
    expect(packagingOff("sObject type 'Account__x' is not supported.")).toBe(false);
    expect(packagingOff('No authorization information found for MMHD.')).toBe(false);
    expect(packagingOff('')).toBe(false);
  });
});
