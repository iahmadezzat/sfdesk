import { describe, expect, it } from 'vitest';
import { mockDescribe, mockPrefixes, sfId } from './mock-query';
import { mockGetRecord, mockUpdateRecord, withEdits, type MockEdits } from './mock-records';
import {
  changesOf,
  copyText,
  draftOf,
  editKind,
  fieldMatches,
  groupFields,
  idColumns,
  idSuffix,
  isCheckedId,
  objectAt,
  parseDraft,
  placeErrors,
  prefixMap,
  recordTitle,
  sameRecord,
  sameValue,
  saveOutcome,
  saveRequest,
  shownValue,
} from './record-view';
import type { FieldInfo } from './soql';

const field = (name: string, type: string, more: Partial<FieldInfo> = {}): FieldInfo => ({ name, label: name.replace(/([a-z])([A-Z])/g, '$1 $2'), type, updateable: true, nillable: true, ...more });

describe('record ids', () => {
  it('works out the 18-letter suffix', () => {
    expect(idSuffix('00130000004Ns1J')).toBe('AAS');
    expect(idSuffix('001000000000000')).toBe('AAA');
    expect(isCheckedId('00130000004Ns1JAAS')).toBe(true);
    expect(isCheckedId('00130000004Ns1JAAA')).toBe(false);
    expect(isCheckedId('00130000004Ns1J')).toBe(false);
    expect(sameRecord('00130000004Ns1J', '00130000004Ns1JAAS')).toBe(true);
    expect(sameRecord('00130000004Ns1j', '00130000004Ns1JAAS')).toBe(false);
  });

  it('gives the preview ids real suffixes', () => {
    for (let n = 0; n < 200; n += 17) expect(isCheckedId(sfId('Account', n))).toBe(true);
  });

  it('finds the columns that hold ids', () => {
    const acct = '00130000004Ns1JAAS';
    const columns = ['Id', 'Name', 'Account__c', 'Owner.Id', 'Code', 'Empty', 'Count', 'ParentId'];
    const rows = [
      ['0035j00000AbCdEAAZ', 'Ann', acct, '0055j000000001dAAA', 'HelloWorldHello', null, 3, '0015j000000001dAAA'],
      ['0035j00000AbCdFAAZ', 'Ben', null, '0055j000000001dAAA', 'HelloWorldAgain', null, 4, 'not an id'],
    ];
    expect(idColumns(columns, rows)).toEqual([true, false, true, true, false, false, false, false]);
    // Only the sampled rows count: a later odd value just shows as text.
    expect(idColumns(['ParentId'], [['0015j000000001dAAA'], ['nope']], 1)).toEqual([true]);
    expect(idColumns([], [])).toEqual([]);
  });

  it('reads the object of an Id column from the record', () => {
    const rec = { attributes: { type: 'Contact' }, Id: '003', Account: { attributes: { type: 'Account' }, Id: '001' }, AccountId: '001' };
    expect(objectAt(rec, 'Id')).toBe('Contact');
    expect(objectAt(rec, 'Account.Id')).toBe('Account');
    expect(objectAt(rec, 'AccountId')).toBeNull();
    expect(objectAt(rec, 'Owner.Id')).toBeNull();
    expect(objectAt({ attributes: { type: 'AggregateResult' }, Id: '001' }, 'Id')).toBeNull();
    expect(objectAt({ attributes: { type: 'Bad Type' } }, 'Id')).toBeNull();
    expect(objectAt(null, 'Id')).toBeNull();
  });
});

describe('showing fields', () => {
  const fields = [
    field('Zeta__c', 'string', { label: 'Zeta' }),
    field('CreatedDate', 'datetime', { updateable: false }),
    field('Id', 'id', { updateable: false }),
    field('Alpha__c', 'string', { label: 'alpha' }),
    field('OwnerId', 'reference', { label: 'Owner', referenceTo: ['User'] }),
    field('Name', 'string', { nameField: true }),
    field('SystemModstamp', 'datetime', { updateable: false }),
  ];

  it('puts the name and key fields first and system fields last', () => {
    const groups = groupFields(fields);
    expect(groups.map((g) => g.key)).toEqual(['key', 'fields', 'system']);
    expect(groups[0].fields.map((f) => f.name)).toEqual(['Name', 'Id', 'OwnerId']);
    expect(groups[1].fields.map((f) => f.name)).toEqual(['Alpha__c', 'Zeta__c']);
    expect(groups[2].fields.map((f) => f.name)).toEqual(['CreatedDate', 'SystemModstamp']);
    expect(groupFields([field('Foo__c', 'string')]).map((g) => g.key)).toEqual(['fields']);
  });

  it('names a record by its name field, or its id', () => {
    expect(recordTitle(fields, { Name: '  Acme ' }, '001')).toBe('Acme');
    expect(recordTitle(fields, { Name: null }, '001')).toBe('001');
    expect(recordTitle([field('CaseNumber', 'string')], { CaseNumber: '00001026' }, '500')).toBe('00001026');
  });

  it('shows values the way people read them', () => {
    expect(shownValue(field('IsActive', 'boolean'), true).text).toBe('True');
    expect(shownValue(field('Rate', 'percent'), 15).text).toBe('15%');
    expect(shownValue(field('Amount', 'currency', { scale: 2 }), 1250.5).raw).toBe('1250.5');
    const stage = field('Stage', 'picklist', { picklistLabels: { won: 'Closed Won' } });
    expect(shownValue(stage, 'won')).toEqual({ text: 'Closed Won', raw: 'won' });
    expect(shownValue(stage, 'open')).toEqual({ text: 'open' });
    expect(shownValue(field('Tags', 'multipicklist'), 'a;b').text).toBe('a, b');
    expect(shownValue(field('BillingAddress', 'address'), { street: '1 Main St', city: 'Paris', postalCode: '75001', country: 'France' }).text).toBe('1 Main St\nParis 75001\nFrance');
    expect(shownValue(field('Where', 'location'), { latitude: 1.5, longitude: -2 }).text).toBe('1.5, -2');
    expect(shownValue(field('Name', 'string'), null).text).toBe('');
    expect(copyText(12)).toBe('12');
    expect(copyText(null)).toBe('');
  });

  it('filters by label, API name or value', () => {
    const f = field('AnnualRevenue', 'currency');
    expect(fieldMatches(f, '1,000', '')).toBe(true);
    expect(fieldMatches(f, '1,000', 'annual rev')).toBe(true);
    expect(fieldMatches(f, '1,000', 'annualrevenue')).toBe(true);
    expect(fieldMatches(f, '1,000', '1,0')).toBe(true);
    expect(fieldMatches(f, '1,000', 'phone')).toBe(false);
  });

  it('keeps only sound entries of the prefix map', () => {
    expect(prefixMap({ '001': 'Account', a0X: 'Thing__c', '00': 'Short', '005': 'Bad Name', '006': 3 })).toEqual({ '001': 'Account', a0X: 'Thing__c' });
    expect(prefixMap(null)).toEqual({});
    expect(prefixMap(['001'])).toEqual({});
  });
});

describe('editing', () => {
  it('edits only fields that can change', () => {
    expect(editKind(field('Name', 'string'))).toBe('text');
    expect(editKind(field('AccountId', 'reference'))).toBe('lookup');
    expect(editKind(field('Total__c', 'currency', { calculated: true }))).toBeNull();
    expect(editKind(field('CreatedDate', 'datetime', { updateable: false }))).toBeNull();
    expect(editKind(field('BillingAddress', 'address'))).toBeNull();
  });

  it('checks numbers', () => {
    const money = field('Amount', 'currency', { precision: 6, scale: 2 });
    expect(parseDraft(money, ' 1250.5 ')).toEqual({ ok: true, value: 1250.5 });
    expect(parseDraft(money, '-3')).toEqual({ ok: true, value: -3 });
    expect(parseDraft(money, '1.255')).toEqual({ ok: false, error: 'Use up to 2 decimal places.' });
    expect(parseDraft(money, '12345.5')).toEqual({ ok: false, error: 'Use up to 4 digits before the decimal point.' });
    expect(parseDraft(money, '1,250')).toMatchObject({ ok: false });
    expect(parseDraft(money, '')).toEqual({ ok: true, value: null });
    const count = field('Count', 'int', { nillable: false });
    expect(parseDraft(count, '42')).toEqual({ ok: true, value: 42 });
    expect(parseDraft(count, '4.2')).toEqual({ ok: false, error: 'Enter a whole number.' });
    expect(parseDraft(count, ' ')).toEqual({ ok: false, error: 'This field is required.' });
    expect(parseDraft(field('Score', 'double', { scale: 0 }), '2.5')).toEqual({ ok: false, error: 'Use a whole number.' });
  });

  it('checks dates, times and ids', () => {
    expect(parseDraft(field('CloseDate', 'date'), '2026-02-28')).toEqual({ ok: true, value: '2026-02-28' });
    expect(parseDraft(field('CloseDate', 'date'), '2026-02-30')).toEqual({ ok: false, error: 'Enter a date.' });
    expect(parseDraft(field('At', 'time'), '13:30')).toEqual({ ok: true, value: '13:30:00.000Z' });
    expect(parseDraft(field('At', 'time'), '25:00')).toMatchObject({ ok: false });
    expect(parseDraft(field('When', 'datetime'), 'soon')).toEqual({ ok: false, error: 'Enter a date and time.' });
    expect(parseDraft(field('AccountId', 'reference'), '0015j000000001dAAA')).toEqual({ ok: true, value: '0015j000000001dAAA' });
    expect(parseDraft(field('AccountId', 'reference'), "001' OR 1=1")).toMatchObject({ ok: false });
    expect(parseDraft(field('Email', 'email'), 'ann@acme')).toEqual({ ok: false, error: 'Enter an email address.' });
  });

  it('keeps a date and time on the same instant', () => {
    const f = field('When', 'datetime');
    const draft = draftOf(f, '2026-03-08T14:05:00.000+0000');
    const parsed = parseDraft(f, draft);
    expect(parsed.ok && Date.parse(String(parsed.value))).toBe(Date.parse('2026-03-08T14:05:00.000Z'));
    expect(parsed.ok && sameValue(f, '2026-03-08T14:05:00.000+0000', parsed.value)).toBe(true);
  });

  it('checks text, picklists and checkboxes', () => {
    expect(parseDraft(field('Code', 'string', { length: 3 }), 'abcd')).toEqual({ ok: false, error: 'Use up to 3 characters. This has 4.' });
    expect(parseDraft(field('Notes', 'textarea'), '  two\nlines ')).toEqual({ ok: true, value: '  two\nlines ' });
    expect(parseDraft(field('Stage', 'picklist', { restrictedPicklist: true, picklistValues: ['Open'] }), 'Other')).toEqual({ ok: false, error: 'Pick one of the values.' });
    expect(parseDraft(field('IsActive', 'boolean'), false)).toEqual({ ok: true, value: false });
    expect(draftOf(field('IsActive', 'boolean'), null)).toBe(false);
    expect(draftOf(field('Count', 'int'), 42)).toBe('42');
    expect(draftOf(field('At', 'time'), '13:30:00.000Z')).toBe('13:30');
  });

  it('compares values the way Salesforce stores them', () => {
    expect(sameValue(field('AccountId', 'reference'), '0015j000000001dAAA', '0015j000000001d')).toBe(true);
    expect(sameValue(field('Tags', 'multipicklist'), 'a;b', 'b;a')).toBe(true);
    expect(sameValue(field('Name', 'string'), null, null)).toBe(true);
    expect(sameValue(field('Name', 'string'), '', null)).toBe(true);
    expect(sameValue(field('Name', 'string'), 'a', 'b')).toBe(false);
  });

  it('turns edit boxes into changes, and changes into a save', () => {
    const fields = [field('Name', 'string', { nillable: false }), field('Amount', 'currency', { scale: 2 }), field('AccountId', 'reference'), field('Total__c', 'currency', { calculated: true })];
    const record = { Name: 'Acme', Amount: 10, AccountId: null, Total__c: 5 };
    const { changes, problems } = changesOf(fields, record, { Name: 'Acme', Amount: '12.5', AccountId: '0015j000000001dAAA', Total__c: '9' });
    expect(changes.map((c) => [c.field.name, c.before, c.after])).toEqual([
      ['Amount', 10, 12.5],
      ['AccountId', null, '0015j000000001dAAA'],
    ]);
    expect(problems).toEqual({});
    expect(saveRequest(changes)).toEqual({ values: { Amount: 12.5, AccountId: '0015j000000001dAAA' }, lookups: ['AccountId'] });
    expect(changesOf(fields, record, { Name: '' }).problems).toEqual({ Name: 'This field is required.' });
  });

  it('reads what a save returned and places the errors', () => {
    expect(saveOutcome({ saved: true, errors: [] })).toEqual({ saved: true, errors: [] });
    expect(saveOutcome(null)).toEqual({ saved: false, errors: [] });
    const out = saveOutcome({ saved: false, errors: [{ message: 'Amount can’t be negative.', code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', fields: ['amount'] }, { message: '', fields: [] }, 'junk'] });
    expect(out.errors).toHaveLength(2);
    expect(out.errors[1].message).toBe('Salesforce didn’t save the record.');
    const placed = placeErrors(out.errors, [field('Amount', 'currency')]);
    expect(placed.byField).toEqual({ Amount: ['Amount can’t be negative.'] });
    expect(placed.general).toEqual(['Salesforce didn’t save the record.']);
  });
});

describe('the preview org', () => {
  it('gets, saves and refuses like Salesforce', () => {
    const edits: MockEdits = new Map();
    const id = sfId('Opportunity', 4);
    const before = mockGetRecord('Opportunity', id, false, new Set(), edits);
    expect(before.Id).toBe(id);
    expect((before.attributes as { type: string }).type).toBe('Opportunity');

    const bad = mockUpdateRecord('Opportunity', id, { Amount: -5 }, [], new Set(), edits);
    expect(bad.saved).toBe(false);
    expect(bad.errors[0]).toMatchObject({ code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', fields: ['Amount'] });

    const wrongLookup = mockUpdateRecord('Opportunity', id, { AccountId: sfId('Contact', 1) }, ['AccountId'], new Set(), edits);
    expect(wrongLookup.errors[0]).toMatchObject({ code: 'FIELD_INTEGRITY_EXCEPTION' });
    expect(mockUpdateRecord('Opportunity', id, { CreatedDate: '2026-01-01' }, [], new Set(), edits).errors[0].code).toBe('INVALID_FIELD_FOR_INSERT_UPDATE');
    expect(() => mockUpdateRecord('Opportunity', id, { Id: 'x' }, [], new Set(), edits)).toThrow();

    const ok = mockUpdateRecord('Opportunity', id, { Name: 'Bigger deal', Amount: 99 }, [], new Set(), edits);
    expect(ok).toEqual({ saved: true, errors: [] });
    const after = mockGetRecord('Opportunity', id, false, new Set(), edits);
    expect(after.Name).toBe('Bigger deal');
    expect(after.Amount).toBe(99);
    expect(withEdits({ records: [{ attributes: { type: 'Opportunity' }, Id: id, Name: 'old' }], totalSize: 1, done: true }, edits).records[0].Name).toBe('Bigger deal');

    expect(() => mockGetRecord('Opportunity', id, false, new Set([id]), edits)).toThrow();
    expect(() => mockGetRecord('Account', id, false, new Set(), edits)).toThrow();
  });

  it('maps key prefixes to objects', () => {
    const data = mockPrefixes(false);
    expect(data['001']).toBe('Account');
    expect(data['006']).toBe('Opportunity');
    expect(mockPrefixes(true)['01p']).toBe('ApexClass');
    expect(mockDescribe('Account', false).keyPrefix).toBe('001');
  });
});
