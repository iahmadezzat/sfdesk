import { describe, expect, it } from 'vitest';
import {
  canPutBack,
  chainText,
  choiceList,
  createdText,
  defaultChoices,
  deletedOf,
  normalizeSource,
  planTotals,
  putBackBlock,
  restoreBusy,
  restoreLine,
  restorePhaseText,
  restoreProgress,
  restoreSummary,
  restoreTone,
  rollBackBlock,
  rollBackCount,
  type RestoreObject,
  type RestoreStatus,
} from './restore';

const obj = (name: string, o: Partial<RestoreObject> = {}): RestoreObject => ({
  name,
  label: name,
  state: 'compared',
  message: null,
  inBackup: 100,
  gone: 0,
  bin: 0,
  changed: 0,
  same: 100,
  added: 0,
  fields: [],
  whole: true,
  canInsert: true,
  canUndelete: true,
  canUpdate: true,
  putBack: false,
  rollBack: false,
  undeleted: 0,
  inserted: 0,
  updated: 0,
  failed: 0,
  problems: [],
  ...o,
});

const status = (o: Partial<RestoreStatus> = {}): RestoreStatus => ({
  id: 1,
  target: 'admin@acme.example',
  targetName: 'acme',
  backup: '/b/acme backup 2026-12-10 03.00',
  backupName: 'acme backup 2026-12-10 03.00',
  backupStarted: '2026-12-10T01:00:00Z',
  chain: ['acme backup 2026-12-10 03.00'],
  whole: true,
  otherOrg: null,
  state: 'compared',
  phase: 'compare',
  started: '2026-12-13T01:00:00Z',
  finished: '2026-12-13T01:02:00Z',
  error: null,
  signIn: false,
  objects: [],
  files: { total: 0, done: 0, failed: 0, bytes: 0 },
  linked: 0,
  log: null,
  ...o,
});

describe('normalizeSource', () => {
  it('keeps what restore_source sends and drops the rest', () => {
    const s = normalizeSource({
      chain: [
        { name: 'a backup 1', kind: 'full', started: '2026-12-10T01:00:00Z' },
        { name: 'a backup 2', kind: 'changes', started: '2026-12-11T01:00:00Z' },
        null,
      ],
      whole: true,
      objects: [{ name: 'Account', records: 12 }, { name: 'Note', records: null }, { records: 3 }],
      orgId: '00D000000000001',
      username: 'admin@acme.example',
    });
    expect(s.chain.map((c) => c.kind)).toEqual(['full', 'changes']);
    expect(s.whole).toBe(true);
    expect(s.objects).toEqual([
      { name: 'Account', records: 12 },
      { name: 'Note', records: null },
    ]);
    expect(s.username).toBe('admin@acme.example');
  });
  it('copes with nothing', () => {
    expect(normalizeSource(null)).toEqual({ chain: [], whole: false, objects: [], orgId: null, username: null });
  });
});

describe('choices', () => {
  const s = status({
    objects: [
      obj('Account', { gone: 4, bin: 6, changed: 3 }),
      obj('Contact', { changed: 5, fields: [{ name: 'Email', label: 'Email', count: 4 }] }),
      obj('AccountHistory', { gone: 2, canInsert: false, canUndelete: false, canUpdate: false }),
      obj('Case', { state: 'failed', gone: 1 }),
      obj('Lead', { gone: 3, binUnknown: true }),
    ],
  });

  it('puts back what was deleted by default, and leaves roll back to the person', () => {
    const c = defaultChoices(s);
    expect(c.Account).toEqual({ putBack: true, rollBack: false, fields: null });
    expect(c.Contact.putBack).toBe(false);
    expect(c.AccountHistory.putBack).toBe(false);
    expect(c.Case).toBeUndefined();
    expect(c.Lead.putBack).toBe(false);
  });

  it('sends only choices that do something', () => {
    const c = defaultChoices(s);
    c.Contact = { putBack: true, rollBack: true, fields: ['Email'] };
    c.AccountHistory = { putBack: true, rollBack: true, fields: null };
    expect(choiceList(s, c)).toEqual([
      { object: 'Account', putBack: true, rollBack: false, fields: null },
      { object: 'Contact', putBack: false, rollBack: true, fields: ['Email'] },
    ]);
  });

  it('counts what applying does', () => {
    const c = defaultChoices(s);
    c.Contact = { putBack: false, rollBack: true, fields: null };
    expect(planTotals(s, c)).toEqual({ undelete: 6, insert: 4, update: 5, objects: 2, files: 0, keepCreated: 0 });
  });

  it('inserts what can’t be undeleted', () => {
    const t = status({ objects: [obj('Attachment', { gone: 2, bin: 3, canUndelete: false })] });
    expect(planTotals(t, defaultChoices(t))).toEqual({ undelete: 0, insert: 5, update: 0, objects: 1, files: 5, keepCreated: 0 });
  });

  it('says whether records put back keep who created them', () => {
    const t = status({ objects: [obj('Account', { gone: 2, keepsCreated: true }), obj('Contact', { gone: 3 })] });
    const totals = planTotals(t, defaultChoices(t));
    expect(totals.keepCreated).toBe(2);
    expect(createdText(totals)).toMatch(/^Some keep their Created By/);
    expect(createdText({ insert: 2, keepCreated: 2 })).toBe('They keep their Created By and Created Date from the backup.');
    expect(createdText({ insert: 3, keepCreated: 0 })).toMatch(/^Created By and Created Date will show you and today\. .*Set Audit Fields upon Record Creation/);
  });

  it('knows when records can come back', () => {
    expect(canPutBack(obj('A', { gone: 1 }))).toBe(true);
    expect(canPutBack(obj('A'))).toBe(false);
    expect(canPutBack(obj('A', { bin: 2, canInsert: false }))).toBe(true);
    expect(canPutBack(obj('A', { gone: 1, bin: 2, canInsert: false }))).toBe(false);
    expect(deletedOf(obj('A', { gone: 1, bin: 2 }))).toBe(3);
    expect(putBackBlock(obj('A'))).toMatch(/None of its records were deleted/);
    expect(putBackBlock(obj('A', { gone: 1 }))).toBeNull();
    expect(putBackBlock(obj('A', { gone: 1, canInsert: false, canUndelete: false }))).toMatch(/created or undeleted/);
    expect(putBackBlock(obj('A', { gone: 1, bin: 1, canInsert: false }))).toMatch(/Recycle Bin/);
    expect(rollBackBlock(obj('A'))).toMatch(/None of its records changed/);
    expect(rollBackBlock(obj('A', { changed: 2, canUpdate: false }))).toMatch(/edited/);
    expect(rollBackBlock(obj('A', { changed: 2 }))).toBeNull();
  });

  it('counts the records picked fields touch', () => {
    const o = obj('Opportunity', {
      changed: 20,
      fields: [
        { name: 'StageName', label: 'Stage', count: 18 },
        { name: 'Amount', label: 'Amount', count: 9 },
      ],
    });
    expect(rollBackCount(o, null)).toBe(20);
    expect(rollBackCount(o, ['Amount'])).toBe(9);
    expect(rollBackCount(o, ['Amount', 'StageName'])).toBe(18);
    expect(rollBackCount(o, ['Nothing'])).toBe(0);
  });
});

describe('chainText', () => {
  it('says which backups a restore reads', () => {
    expect(chainText({ chain: [], whole: false })).toBe('this backup');
    expect(chainText({ chain: [{ name: 'a', kind: 'full', started: '2026-12-10T10:00:00Z' }], whole: true })).toBe('this full backup');
    expect(chainText({ chain: [{ name: 'a', kind: 'changes', started: '2026-12-10T10:00:00Z' }], whole: false })).toBe('this backup of changes');
    const two = chainText({
      chain: [
        { name: 'a', kind: 'full', started: '2026-12-10T10:00:00Z' },
        { name: 'b', kind: 'changes', started: '2026-12-11T10:00:00Z' },
      ],
      whole: true,
    });
    expect(two).toMatch(/^the full backup of .+ and the backup of changes after it$/);
    const three = chainText({
      chain: [
        { name: 'a', kind: 'full', started: '2026-12-10T10:00:00Z' },
        { name: 'b', kind: 'changes', started: '2026-12-11T10:00:00Z' },
        { name: 'c', kind: 'changes', started: '2026-12-12T10:00:00Z' },
      ],
      whole: true,
    });
    expect(three).toMatch(/and the 2 backups of changes after it$/);
  });
});

describe('progress and text', () => {
  it('follows a comparison', () => {
    const s = status({ state: 'comparing', objects: [obj('Account'), obj('Contact', { state: 'comparing' }), obj('Case', { state: 'waiting' }), obj('Lead', { state: 'failed' })] });
    expect(restoreBusy(s)).toBe(true);
    expect(restoreProgress(s)).toBe(0.5);
    expect(restorePhaseText(s)).toBe('Comparing 2 of 4 objects with acme: reading Contact');
    expect(restoreLine(s)).toBe('Comparing a backup with acme: 50%');
  });

  it('follows a restore', () => {
    const s = status({
      state: 'applying',
      phase: 'insert',
      objects: [obj('Account', { state: 'applying', putBack: true, gone: 4, bin: 6, undeleted: 6, inserted: 1 }), obj('Contact', { putBack: false })],
      files: { total: 3, done: 1, failed: 0, bytes: 2048 },
    });
    expect(restoreProgress(s)).toBe(0.7);
    expect(restorePhaseText(s)).toBe('Inserting records and files again (Account): 1 of 3 files (2.0 KB)');
    expect(restorePhaseText({ ...s, phase: 'undelete' })).toBe('Undeleting records from the Recycle Bin (Account)…');
    expect(restorePhaseText({ ...s, phase: 'links' })).toBe('Pointing lookups at the records that came back…');
    expect(restoreLine(s)).toBe('Restoring into acme: 70%');
    expect(restoreBusy({ ...s, state: 'done' })).toBe(false);
    expect(restoreBusy(null)).toBe(false);
  });

  it('sums up the finished restore', () => {
    const done = status({
      state: 'done',
      log: '/b/acme restore',
      objects: [obj('Account', { putBack: true, undeleted: 6, inserted: 4 }), obj('Opportunity', { rollBack: true, updated: 23 }), obj('Contact', { putBack: true, inserted: 16, failed: 2 })],
    });
    expect(restoreSummary(done)).toBe('Restored: put back 26 records (6 undeleted, 20 inserted again) and rolled back 23 records. 2 records failed: the log says why.');
    expect(restoreTone(done)).toBe('amber');
    expect(restoreLine(done)).toBe('The restore into acme finished.');
    const clean = status({ state: 'done', objects: [obj('Account', { putBack: true, undeleted: 1 })] });
    expect(restoreSummary(clean)).toBe('Restored: put back 1 record (1 undeleted).');
    expect(restoreTone(clean)).toBe('green');
    const stopped = status({ state: 'stopped', log: '/b/x', objects: [obj('Account', { putBack: true, inserted: 2 })] });
    expect(restoreSummary(stopped)).toBe('Stopped after it put back 2 records (2 inserted again).');
    expect(restoreTone(stopped)).toBe('amber');
    expect(restoreLine(stopped)).toBe('The restore into acme was stopped.');
    expect(restoreLine({ ...stopped, log: null })).toBe('Comparing with acme was stopped.');
    const failed = status({ state: 'failed', objects: [] });
    expect(restoreSummary(failed)).toBe('It put nothing back.');
    expect(restoreTone(failed)).toBe('red');
    expect(restoreLine({ ...failed, log: null })).toBe('Comparing with acme failed.');
  });
});
