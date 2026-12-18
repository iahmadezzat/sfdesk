import { describe, expect, it } from 'vitest';
import {
  fileProblem,
  inProject,
  typeWords,
  apiVersion,
  compareCounts,
  deployDuration,
  deployKind,
  deployStatusText,
  deployTone,
  FAILURES_RECHECK_MS,
  NOT_LOOKED,
  deploysAhead,
  deployStage,
  durationText,
  filterHistory,
  fromItems,
  isPicked,
  keepFailures,
  lookForFailures,
  lookedForFailures,
  manifestXml,
  normalizeComparison,
  normalizeDeploy,
  normalizeHistory,
  normalizeRetrieve,
  normalizeTestFailures,
  normalizeTypes,
  orderHistory,
  parseTests,
  pickedCount,
  pickedItems,
  progressText,
  quickDeployable,
  retrieveCounts,
  setPicked,
  stateLabel,
  typeLabel,
  typeState,
  validTestName,
} from './deploy';

describe('picking', () => {
  it('lists items as sf writes them: types in order, * first, no repeats', () => {
    const p = fromItems([
      { type: 'CustomField', members: ['Account.Zeta__c', 'Account.Alpha__c'] },
      { type: 'ApexClass', members: ['Foo', '*', 'Foo'] },
      { type: 'Empty', members: [] },
    ]);
    expect(pickedItems(p)).toEqual([
      { type: 'ApexClass', members: ['*', 'Foo'] },
      { type: 'CustomField', members: ['Account.Alpha__c', 'Account.Zeta__c'] },
    ]);
    expect(pickedCount(p)).toBe(4);
  });

  it('picks and unpicks members, and expands * when one is unpicked', () => {
    let p = setPicked({}, 'ApexClass', ['Foo'], true);
    p = setPicked(p, 'ApexClass', ['Bar', 'Foo'], true);
    expect(p).toEqual({ ApexClass: ['Bar', 'Foo'] });
    expect(typeState(p, 'ApexClass', ['Bar', 'Foo'])).toBe('all');
    expect(typeState(p, 'ApexClass', ['Bar', 'Baz', 'Foo'])).toBe('some');
    p = setPicked(p, 'ApexClass', ['Bar', 'Foo'], false);
    expect(p).toEqual({});
    expect(typeState(p, 'ApexClass', ['Foo'])).toBe('none');

    const all = { ApexClass: ['*'] };
    expect(isPicked(all, 'ApexClass', 'Anything')).toBe(true);
    expect(setPicked(all, 'ApexClass', ['Foo'], true)).toEqual(all);
    expect(setPicked(all, 'ApexClass', ['Foo'], false, ['Bar', 'Foo', 'Qux'])).toEqual({ ApexClass: ['Bar', 'Qux'] });
    expect(setPicked(all, 'ApexClass', ['*'], false)).toEqual({});
  });
});

describe('manifestXml', () => {
  it('matches the file the core writes', () => {
    expect(manifestXml([{ type: 'ApexClass', members: ['*', 'A&B'] }, { type: 'Layout', members: ["Account-Account Layout"] }], '62.0')).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n' +
        '    <types>\n        <members>*</members>\n        <members>A&amp;B</members>\n        <name>ApexClass</name>\n    </types>\n' +
        '    <types>\n        <members>Account-Account Layout</members>\n        <name>Layout</name>\n    </types>\n' +
        '    <version>62.0</version>\n</Package>\n',
    );
    expect(manifestXml([], null)).toBe('<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n</Package>\n');
  });

  it('takes only API versions a package.xml accepts', () => {
    expect(apiVersion('62.0')).toBe('62.0');
    expect(apiVersion(' 60.0 ')).toBe('60.0');
    expect(apiVersion('62.1')).toBeNull();
    expect(apiVersion(null)).toBeNull();
  });
});

describe('types', () => {
  it('reads the org’s types, sorted', () => {
    const t = normalizeTypes({ types: [{ name: 'Flow', folder: 'flows', inFolder: false, parent: null }, { name: 'CustomField', parent: 'CustomObject' }, { name: '' }], namespace: 'acme' });
    expect(t.types.map((x) => x.name)).toEqual(['CustomField', 'Flow']);
    expect(t.types[0].parent).toBe('CustomObject');
    expect(t.namespace).toBe('acme');
  });

  it('names types in words', () => {
    expect(typeLabel('ApexClass')).toBe('Apex classes');
    expect(typeLabel('ExternalDataSource')).toBe('External Data Source');
  });
});

describe('comparison', () => {
  it('reads the files and counts them by state', () => {
    const c = normalizeComparison({
      id: 3,
      files: [
        { path: 'force-app/main/default/classes/Foo.cls', state: 'changed', type: 'ApexClass', name: 'Foo', binary: false },
        { path: 'force-app/main/default/classes/Bar.cls', state: 'projectOnly', type: 'ApexClass', name: 'Bar' },
        { path: 'x', state: 'weird' },
      ],
      missing: [{ type: 'ApexPage', name: 'Gone' }],
      conflicts: [],
      notes: ['note'],
    });
    expect(c.id).toBe(3);
    expect(compareCounts(c.files)).toEqual({ changed: 1, same: 1, projectOnly: 1, orgOnly: 0 });
    expect(c.missing).toEqual([{ type: 'ApexPage', name: 'Gone' }]);
  });

  it('labels states for the direction files go', () => {
    expect(stateLabel('projectOnly', 'deploy')).toBe('New to the org');
    expect(stateLabel('orgOnly', 'retrieve')).toBe('New to the project');
    expect(stateLabel('orgOnly', 'deploy')).toBe('Only in the org');
  });
});

describe('tests to run', () => {
  it('reads names typed with any separator', () => {
    expect(parseTests('FooTest, BarTest\nBazTest;FooTest')).toEqual(['FooTest', 'BarTest', 'BazTest']);
    expect(parseTests('  ')).toEqual([]);
  });

  it('checks names as the core does', () => {
    expect(validTestName('FooTest')).toBe(true);
    expect(validTestName('ns.FooTest')).toBe(true);
    expect(validTestName('FooTest.testOne')).toBe(true);
    expect(validTestName('a.b.c.d')).toBe(false);
    expect(validTestName('1Foo')).toBe(false);
    expect(validTestName('Foo-Test')).toBe(false);
  });
});

describe('deploy status', () => {
  const info = normalizeDeploy({
    id: '0Af5j00000AbCdEFG',
    status: 'InProgress',
    done: false,
    checkOnly: true,
    runTests: true,
    components: { total: 40, deployed: 12, errors: 2 },
    tests: { total: 20, completed: 6, errors: 1 },
    failures: [{ type: 'ApexClass', name: 'Foo', file: 'classes/Foo.cls', problem: 'Missing ;', problemType: 'Error', line: 3, column: null }],
  });

  it('reads the core’s result', () => {
    expect(info.failures[0].line).toBe(3);
    expect(info.successes).toEqual([]);
    expect(info.validatedId).toBeNull();
  });

  it('describes where it is', () => {
    expect(deployStatusText('InProgress', true)).toBe('Validating');
    expect(deployStatusText('Succeeded', true)).toBe('Validated');
    expect(deployStatusText('Canceled', false)).toBe('Cancelled');
    expect(deployTone('Failed')).toBe('red');
    expect(deployTone('Pending')).toBe('slate');
    // Salesforce counts passed tests apart from failed ones.
    expect(progressText(info.components, info.tests)).toBe('14 of 40 components, 2 with errors · 7 of 20 tests, 1 failed');
    expect(progressText({ total: 0, deployed: 0, errors: 0 }, { total: 0, completed: 0, errors: 0 })).toBe('');
  });

  it('offers a quick deploy for a recent validation that ran tests', () => {
    const now = Date.parse('2026-12-10T00:00:00Z');
    const v = { checkOnly: true, status: 'Succeeded', runTests: true, completed: '2026-12-01T10:00:00.000+0000' };
    expect(quickDeployable(v, now)).toBe(true);
    expect(quickDeployable({ ...v, completed: '2026-11-29T10:00:00.000+0000' }, now)).toBe(false);
    expect(quickDeployable({ ...v, runTests: false }, now)).toBe(false);
    expect(quickDeployable({ ...v, checkOnly: false }, now)).toBe(false);
    expect(quickDeployable({ ...v, status: 'Failed' }, now)).toBe(false);
  });
});

describe('failed tests while a deploy runs', () => {
  const running = (o: Record<string, unknown> = {}) =>
    normalizeDeploy({ id: '0AfFW005wLYWE9M0QX', status: 'InProgress', checkOnly: true, runTests: true, started: '2026-12-18T03:11:02.000+0000', components: { total: 1447, deployed: 1447, errors: 0 }, tests: { total: 1473, completed: 675, errors: 6 }, ...o });
  const failure = (method: string) => ({ name: 'PhiSdmDealsTest', method, message: 'System.AssertException: Assertion Failed', stack: `Class.PhiSdmDealsTest.${method}: line 12, column 1`, ms: 80 });
  const now = Date.parse('2026-12-18T03:30:00Z');

  it('looks them up when the count goes past the last look', () => {
    const d = running();
    expect(lookForFailures(d, NOT_LOOKED, now)).toBe(true);
    const found = normalizeTestFailures([1, 2, 3, 4, 5, 6].map((n) => failure(`m${n}`)));
    const look = lookedForFailures(d, found, NOT_LOOKED, now);
    expect(look).toEqual({ counted: 6, listed: 6, at: now });
    expect(lookForFailures(d, look, now + 60_000)).toBe(false);
    expect(lookForFailures(running({ tests: { total: 1473, completed: 700, errors: 7 } }), look, now + 3000)).toBe(true);
    // Nothing failed, it hasn't started, or it's over: no look.
    expect(lookForFailures(running({ tests: { total: 10, completed: 4, errors: 0 } }), NOT_LOOKED, now)).toBe(false);
    expect(lookForFailures(running({ started: null }), NOT_LOOKED, now)).toBe(false);
    expect(lookForFailures(running({ status: 'Failed' }), NOT_LOOKED, now)).toBe(false);
  });

  it('looks again now and then while it found fewer than Salesforce counted', () => {
    const d = running();
    const short = lookedForFailures(d, normalizeTestFailures([failure('a')]), NOT_LOOKED, now);
    expect(lookForFailures(d, short, now + 3000)).toBe(false);
    expect(lookForFailures(d, short, now + FAILURES_RECHECK_MS)).toBe(true);
    // A look that failed keeps what the one before found.
    expect(lookedForFailures(d, null, short, now).listed).toBe(1);
  });

  it('keeps the failed tests found earlier through status checks', () => {
    const earlier = running({ testFailures: [failure('a'), failure('b')], tests: { total: 1473, completed: 675, errors: 2 } });
    const check = running({ tests: { total: 1473, completed: 690, errors: 2 } });
    const kept = keepFailures(check, earlier);
    expect(kept.testFailures.map((f) => f.method)).toEqual(['a', 'b']);
    // The counts and status come from the newer check.
    expect(kept.tests.completed).toBe(690);
    // Another deploy's failures never carry over.
    expect(keepFailures(running({ id: '0AfFW005wLYWE9M0QY' }), earlier).testFailures).toEqual([]);
    expect(keepFailures(check, null)).toBe(check);
    // The finished deploy's own list replaces them.
    const done = running({ status: 'Failed', testFailures: [failure('c')] });
    expect(keepFailures(done, earlier).testFailures.map((f) => f.method)).toEqual(['c']);
  });
});

describe('deployment history', () => {
  const rows = normalizeHistory([
    { id: '0Af1', status: 'InProgress', kind: 'Api', checkOnly: false, started: '2026-12-01T10:00:00.000Z', components: { total: 10, deployed: 4, errors: 0 } },
    { id: '0Af2', status: 'Failed', kind: 'Changeset', changeSet: 'Spring fixes', checkOnly: true, started: '2026-12-01T09:00:00.000Z', completed: '2026-12-01T09:03:05.000Z' },
    { id: '0Af3', status: 'Succeeded', checkOnly: false },
    { status: 'Succeeded' },
  ]);

  it('reads rows and leaves out ones without an id', () => {
    expect(rows.map((r) => r.id)).toEqual(['0Af1', '0Af2', '0Af3']);
    expect(rows[0].components.deployed).toBe(4);
    expect(rows[2].tests).toEqual({ total: 0, completed: 0, errors: 0 });
  });

  it('names what each deployment was', () => {
    expect(deployKind(rows[0])).toBe('Deploy');
    expect(deployKind(rows[1])).toBe('Validation of change set Spring fixes');
    expect(deployKind({ checkOnly: false, kind: 'Changeset', changeSet: null })).toBe('Change set deploy');
  });

  it('times them', () => {
    expect(deployDuration(rows[1])).toBe(185_000);
    expect(deployDuration(rows[0], Date.parse('2026-12-01T10:00:45.000Z'))).toBe(45_000);
    expect(deployDuration(rows[2])).toBeNull();
    expect(durationText(45_000)).toBe('45 s');
    expect(durationText(185_000)).toBe('3 min 05 s');
    expect(durationText(4_320_000)).toBe('1 h 12 min');
    expect(durationText(null)).toBe('');
  });

  it('filters them', () => {
    expect(filterHistory(rows, 'running').map((r) => r.id)).toEqual(['0Af1']);
    expect(filterHistory(rows, 'failed').map((r) => r.id)).toEqual(['0Af2']);
    expect(filterHistory(rows, 'validations').map((r) => r.id)).toEqual(['0Af2']);
    expect(filterHistory(rows, 'succeeded').map((r) => r.id)).toEqual(['0Af3']);
    expect(filterHistory(rows, 'all')).toHaveLength(3);
  });

  it('puts the running one first, then the queue in the order it runs, then the finished ones', () => {
    // As the query reads them: newest first.
    const list = normalizeHistory([
      { id: 'waiting2', status: 'Pending', created: '2026-12-01T10:06:00.000Z' },
      { id: 'done3', status: 'Failed', created: '2026-12-01T10:05:00.000Z' },
      { id: 'waiting1', status: 'Queued', created: '2026-12-01T10:04:00.000Z' },
      { id: 'running', status: 'InProgress', created: '2026-12-01T10:02:00.000Z' },
      { id: 'done2', status: 'Succeeded', created: '2026-12-01T10:01:00.000Z' },
      { id: 'cancelling', status: 'Canceling', created: '2026-12-01T09:59:00.000Z' },
      { id: 'done1', status: 'Canceled', created: '2026-12-01T09:00:00.000Z' },
    ]);
    expect(orderHistory(list).map((r) => r.id)).toEqual(['running', 'cancelling', 'waiting1', 'waiting2', 'done3', 'done2', 'done1']);
    expect(list.map((r) => deployStage(r.status))).toEqual(['waiting', 'finished', 'waiting', 'running', 'finished', 'running', 'finished']);
    // Without times, the query's order stands (the queue reversed).
    const bare = normalizeHistory([
      { id: 'b', status: 'Pending' },
      { id: 'a', status: 'Pending' },
      { id: 'x', status: 'Succeeded' },
      { id: 'y', status: 'Failed' },
    ]);
    expect(orderHistory(bare).map((r) => r.id)).toEqual(['a', 'b', 'x', 'y']);
  });

  it('counts the deployments ahead of a waiting one', () => {
    const list = normalizeHistory([
      { id: 'w2', status: 'Pending', created: '2026-12-01T10:06:00.000Z' },
      { id: 'w1', status: 'Pending', created: '2026-12-01T10:04:00.000Z' },
      { id: 'run', status: 'InProgress', created: '2026-12-01T10:02:00.000Z' },
      { id: 'old', status: 'Succeeded', created: '2026-12-01T10:00:00.000Z' },
    ]);
    expect(deploysAhead(list, 'w2')).toBe(2);
    expect(deploysAhead(list, 'w1')).toBe(1);
    expect(deploysAhead(list, 'run')).toBe(0);
    expect(deploysAhead(list, 'nope')).toBe(0);
  });
});

describe('retrieve results', () => {
  it('reads files and counts what happened to them', () => {
    const r = normalizeRetrieve({
      status: 'Succeeded',
      success: true,
      files: [
        { type: 'ApexClass', name: 'Foo', state: 'Changed', path: 'force-app/main/default/classes/Foo.cls' },
        { type: 'ApexClass', name: 'Bar', state: 'Created', path: 'force-app/main/default/classes/Bar.cls' },
        { type: 'ApexClass', name: 'Baz', state: 'Unchanged', path: 'force-app/main/default/classes/Baz.cls' },
        { type: 'ApexPage', name: 'Bad', state: 'Failed', path: '', problem: 'Oops' },
      ],
      missing: [],
      notes: ['note'],
    });
    expect(retrieveCounts(r.files)).toEqual({ created: 1, changed: 1, unchanged: 1, failed: 1 });
    expect(r.notes).toEqual(['note']);
  });
});

describe('project files sf can’t read', () => {
  it('finds the file in sf’s error', () => {
    const child = 'Unexpected child metadata [/Users/a/LH/force-app/main/default/objectTranslations/AccountName__c.fieldTranslation-meta.xml] found for parent type [CustomObjectTranslation]';
    expect(fileProblem(child)).toEqual({ file: '/Users/a/LH/force-app/main/default/objectTranslations/AccountName__c.fieldTranslation-meta.xml', kind: 'child', type: 'CustomObjectTranslation' });
    expect(fileProblem('TypeInferenceError: /Users/a/My Project/force-app/main/default/classes/Notes.txt: Could not infer a metadata type')).toEqual({ file: '/Users/a/My Project/force-app/main/default/classes/Notes.txt', kind: 'type', type: null });
    expect(fileProblem("C:\\proj\\force-app\\main\\default\\classes\\Foo.cls-meta.xml: Expected source files for type 'ApexClass'")).toEqual({ file: 'C:\\proj\\force-app\\main\\default\\classes\\Foo.cls-meta.xml', kind: 'source', type: 'ApexClass' });
    expect(fileProblem('INVALID_SESSION_ID: Session expired or invalid')).toBeNull();
  });

  it('names the file from the project folder', () => {
    expect(inProject('/Users/a/LH/force-app/x.xml', '/Users/a/LH')).toBe('force-app/x.xml');
    expect(inProject('/Users/a/LH2/x.xml', '/Users/a/LH')).toBe('/Users/a/LH2/x.xml');
    expect(inProject('c:\\Proj\\force-app\\x.xml', 'C:\\proj\\')).toBe('force-app/x.xml');
    expect(typeWords('CustomObjectTranslation')).toBe('custom object translation');
    expect(typeWords('ApexClass')).toBe('apex class');
  });
});
