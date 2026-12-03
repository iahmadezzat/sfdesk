import { describe, expect, it } from 'vitest';
import { aboutMinutes, argProblem, buildDone, buildStatusText, buildStep, buildValidating, compareVersions, freeFolders, installLink, mergeBuilds, nextVersionNumber, noCoverageReason, normalizeBuild, normalizeInstall, normalizePackages, normalizeVersions, packagingOff, projectPackage, promoteBlocker, sfTime, typicalBuildSeconds, validVersionNumber, type Followed, type VersionInfo } from './packages';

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
    // Org-dependent packages get no coverage, and don't need it.
    expect(promoteBlocker(version({ coverage: null, coveragePassed: null }), true)).toBeNull();
    expect(promoteBlocker(version({ validationSkipped: true, coverage: null, coveragePassed: null }), true)).toBe('not validated');
  });

  it('says why a version has no coverage number', () => {
    expect(noCoverageReason(version({ validationSkipped: true, coverage: null, coveragePassed: null })).text).toBe('Not validated');
    expect(noCoverageReason(version({ coverage: null, coveragePassed: null }), true).why).toMatch(/org-dependent/);
    expect(noCoverageReason(version({ coverage: null, coveragePassed: null })).why).toMatch(/without code coverage/);
    expect(noCoverageReason(version({ coverage: null, coveragePassed: true })).text).toBe('–');
    expect(noCoverageReason(version({ released: true, coverage: null, coveragePassed: null })).why).not.toMatch(/To release/);
  });

  it('reads sf times: versions in UTC, builds in local time', () => {
    expect(sfTime('2026-11-26 09:14', 'utc')).toBe(Date.UTC(2026, 10, 26, 9, 14));
    expect(sfTime('2026-11-26 09:14', 'local')).toBe(new Date(2026, 10, 26, 9, 14).getTime());
    expect(sfTime('2026-11-26T09:14:00.000Z', 'local')).toBe(Date.UTC(2026, 10, 26, 9, 14));
    expect(sfTime('2026-11-26T09:14:00.000+0100', 'utc')).toBe(Date.UTC(2026, 10, 26, 8, 14));
    expect(sfTime('soon', 'utc')).toBeNull();
    expect(sfTime(null, 'utc')).toBeNull();
  });

  it('works out how long recent builds took', () => {
    const at = (d: number, s: number, skip = false) => version({ created: `2026-11-${String(d).padStart(2, '0')} 10:00`, buildSeconds: s, validationSkipped: skip });
    const list = [at(1, 300), at(2, 600), at(3, 420), at(4, 60, true), at(5, 90, true), at(6, 75, true)];
    expect(typicalBuildSeconds(list, false)).toBe(420);
    expect(typicalBuildSeconds(list, true)).toBe(75);
    expect(typicalBuildSeconds(list, null)).toBe((90 + 300) / 2);
    expect(typicalBuildSeconds(list.slice(0, 2), false)).toBeNull();
    expect(aboutMinutes(420)).toBe('about 7 min');
    expect(aboutMinutes(20)).toBe('under a minute');
    expect(aboutMinutes(4800)).toBe('about 1 h 20 min');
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

  it('places a build on its steps', () => {
    expect(buildStep('Queued')).toBe(0);
    expect(buildStep('Initializing')).toBe(1);
    expect(buildStep('VerifyingMetadata')).toBe(4);
    expect(buildStep('FinalizingPackageVersion')).toBe(5);
    expect(buildStep('InProgress')).toBe(1);
    expect(buildStep('PerformingValidations')).toBe(6);
    expect(buildStep('Success')).toBe(6);
    const v = normalizeBuild({ id: '08c3', status: 'PerformingValidations' });
    expect(buildValidating(v)).toBe(true);
    expect(buildDone(v)).toBe(false);
  });

  it('folds a Dev Hub’s build list into the builds shown', () => {
    const mine: Followed = { ...normalizeBuild({ id: '08cA', status: 'Queued', packageId: '0HoP' }), hub: 'hub', requested: '2.5.0.NEXT', versionName: 'Summer', skipped: false };
    const done: Followed = { ...normalizeBuild({ id: '08cD', status: 'Error', errors: ['Bad class'] }), hub: 'hub', requested: null, versionName: null, skipped: null };
    const list = [
      normalizeBuild({ id: '08cA', status: 'VerifyingMetadata', packageId: '0HoP', packageName: 'Core' }),
      normalizeBuild({ id: '08cB', status: 'Initializing', packageId: '0HoQ', packageName: 'Utils' }),
      normalizeBuild({ id: '08cC', status: 'Success', packageId: '0HoQ' }),
      normalizeBuild({ id: '08cD', status: 'Error' }),
    ];
    const r = mergeBuilds([mine, done], list, 'hub');
    // Known builds move on and keep what sfDesk knew; new running ones join; finished
    // ones it never saw running stay out; errors already read are kept.
    expect(r.next.map((b) => [b.id, b.status])).toEqual([
      ['08cA', 'VerifyingMetadata'],
      ['08cD', 'Error'],
      ['08cB', 'Initializing'],
    ]);
    expect(r.next[0]).toMatchObject({ requested: '2.5.0.NEXT', versionName: 'Summer', packageName: 'Core' });
    expect(r.next[1].errors).toEqual(['Bad class']);
    expect(r.next[2]).toMatchObject({ hub: 'hub', requested: null, skipped: null });
    expect(r.ended).toEqual([]);
    // Nothing new: the same list gives back the same array.
    expect(mergeBuilds(r.next, list, 'hub').next).toBe(r.next);
    const later = mergeBuilds(r.next, [normalizeBuild({ id: '08cA', status: 'PerformingValidations', versionId: '04tX' }), normalizeBuild({ id: '08cB', status: 'Error' })], 'hub');
    expect(later.validating.map((b) => b.id)).toEqual(['08cA']);
    expect(later.ended.map((b) => b.id)).toEqual(['08cB']);
    expect(later.next[0].versionId).toBe('04tX');
    // A failure from the list has no errors yet: the report has to be read.
    expect(later.ended[0]).toMatchObject({ errorsPending: true, afterValidation: false });
    // Once validation ends, the build says it was validated afterwards, so it isn't
    // told as "built" twice or "didn't build" when validation fails.
    const passed = mergeBuilds(later.next, [normalizeBuild({ id: '08cA', status: 'Success', versionId: '04tX', version: '2.5.0.1' })], 'hub');
    expect(passed.ended[0]).toMatchObject({ id: '08cA', afterValidation: true, errorsPending: false });
    const failedLater = mergeBuilds(later.next, [normalizeBuild({ id: '08cA', status: 'Error', versionId: '04tX' })], 'hub');
    expect(failedLater.ended[0]).toMatchObject({ afterValidation: true, errorsPending: true });
    // First seen while validating.
    const seen = mergeBuilds([], [normalizeBuild({ id: '08cE', status: 'PerformingValidations', versionId: '04tY' })], 'hub');
    expect(seen.next[0].afterValidation).toBe(true);
  });

  it('words build steps for people', () => {
    expect(buildStatusText('VerifyingMetadata')).toBe('Checking metadata');
    expect(buildStatusText('PerformingValidations')).toBe('Validating');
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
