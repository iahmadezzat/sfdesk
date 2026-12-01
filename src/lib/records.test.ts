import { describe, expect, it } from 'vitest';
import { deletable, deleteOutcome, groupFailures, isRecordId, jsonText, keyRange, labelColumn, pickedIds, recordLabel, recordsJson, rowsJson, withoutIds } from './records';
import { flattenRecords } from './soql';

const acme = {
  attributes: { type: 'Account', url: '/services/data/v65.0/sobjects/Account/0015j00000AAAAAAAQ' },
  Id: '0015j00000AAAAAAAQ',
  Name: 'Acme',
  AnnualRevenue: 1250000.5,
  IsDeleted: false,
  Phone: null,
  Owner: { attributes: { type: 'User', url: '/services/data/v65.0/sobjects/User/0055j00000BBBBBAAQ' }, Name: 'Ana', Manager: { attributes: { type: 'User' }, Email: 'm@acme.example' } },
  Parent: null,
  BillingAddress: { city: 'Paris', country: 'France', geocodeAccuracy: null },
  Contacts: {
    totalSize: 2,
    done: true,
    records: [
      { attributes: { type: 'Contact' }, Name: 'Ben' },
      { attributes: { type: 'Contact' }, Name: 'Chloé' },
    ],
  },
  Cases: null,
};

describe('recordsJson', () => {
  it('drops attributes, nests related records and keeps JSON types', () => {
    expect(recordsJson([acme])).toEqual([
      {
        Id: '0015j00000AAAAAAAQ',
        Name: 'Acme',
        AnnualRevenue: 1250000.5,
        IsDeleted: false,
        Phone: null,
        Owner: { Name: 'Ana', Manager: { Email: 'm@acme.example' } },
        Parent: null,
        BillingAddress: { city: 'Paris', country: 'France', geocodeAccuracy: null },
        Contacts: [{ Name: 'Ben' }, { Name: 'Chloé' }],
        Cases: null,
      },
    ]);
  });

  it('keeps the field order of the query', () => {
    const [rec] = recordsJson([acme]) as Record<string, unknown>[];
    expect(Object.keys(rec)).toEqual(['Id', 'Name', 'AnnualRevenue', 'IsDeleted', 'Phone', 'Owner', 'Parent', 'BillingAddress', 'Contacts', 'Cases']);
  });

  it('keeps a key named attributes that is not Salesforce’s marker', () => {
    expect(recordsJson([{ attributes: { type: 'X' }, Metadata: { attributes: 'kept', records: ['not a subquery'] } }])).toEqual([{ Metadata: { attributes: 'kept', records: ['not a subquery'] } }]);
  });

  it('writes aggregate results as plain objects', () => {
    expect(recordsJson([{ attributes: { type: 'AggregateResult' }, Industry: 'Energy', expr0: 12 }])).toEqual([{ Industry: 'Energy', expr0: 12 }]);
  });

  it('does not change the records it reads', () => {
    const copy = structuredClone(acme);
    recordsJson([copy]);
    expect(copy).toEqual(acme);
  });
});

describe('rowsJson', () => {
  it('nests dotted columns', () => {
    expect(rowsJson(['Id', 'Owner.Name', 'Owner.Manager.Email', 'Amount', 'Closed'], [['006A', 'Ana', 'm@x.example', 1200, true]])).toEqual([
      { Id: '006A', Owner: { Name: 'Ana', Manager: { Email: 'm@x.example' } }, Amount: 1200, Closed: true },
    ]);
  });

  it('keeps nulls and fills missing cells with null', () => {
    expect(rowsJson(['Name', 'Owner.Name', 'Phone'], [['Acme', null]])).toEqual([{ Name: 'Acme', Owner: { Name: null }, Phone: null }]);
  });

  it('round-trips flattened records except subqueries and structured values', () => {
    const { columns, rows } = flattenRecords([{ attributes: { type: 'Account' }, Id: '001A', Name: 'Acme', Owner: { attributes: { type: 'User' }, Name: 'Ana' } }]);
    expect(rowsJson(columns, rows)).toEqual([{ Id: '001A', Name: 'Acme', Owner: { Name: 'Ana' } }]);
  });

  it('does not lose a value when a column and a dotted column clash', () => {
    expect(rowsJson(['Owner', 'Owner.Name'], [['x', 'Ana']])).toEqual([{ Owner: 'x', 'Owner.Name': 'Ana' }]);
  });
});

describe('jsonText', () => {
  it('pretty-prints with two spaces and ends with a line break', () => {
    expect(jsonText([{ a: 1, b: { c: null } }])).toBe('[\n  {\n    "a": 1,\n    "b": {\n      "c": null\n    }\n  }\n]\n');
  });
});

describe('isRecordId', () => {
  it('takes 15 and 18 letter ids only', () => {
    expect(isRecordId('0015j00000AAAAAAAQ')).toBe(true);
    expect(isRecordId('0015j00000AAAAA')).toBe(true);
    expect(isRecordId('0015j00000AAAA')).toBe(false);
    expect(isRecordId('0015j00000AAAAAAA')).toBe(false);
    expect(isRecordId("0015j00000AAAA'AAQ")).toBe(false);
    expect(isRecordId('000000000000000AAA')).toBe(false);
    expect(isRecordId(12)).toBe(false);
    expect(isRecordId(null)).toBe(false);
  });
});

describe('deletable', () => {
  const base = { tooling: false, query: 'SELECT Id, Name FROM Account', object: 'Account' };
  const recs = [{ attributes: { type: 'Account' }, Id: '0015j00000AAAAAAAQ', Name: 'Acme' }];

  it('allows Data API records with an Id column', () => {
    expect(deletable({ ...base, columns: ['Id', 'Name'], rows: [['0015j00000AAAAAAAQ', 'Acme']], records: recs })).toEqual({ ok: true, object: 'Account', idCol: 0 });
  });

  it('finds the Id column anywhere and uses the records’ own type', () => {
    expect(deletable({ ...base, object: 'account', columns: ['Name', 'Id'], rows: [['Acme', '0015j00000AAAAAAAQ']], records: recs })).toEqual({ ok: true, object: 'Account', idCol: 1 });
  });

  it('asks for Id when it is missing', () => {
    expect(deletable({ ...base, query: 'SELECT Name, Owner.Id FROM Account', columns: ['Name', 'Owner.Id'], rows: [['Acme', '0055j00000BBBBBAAQ']], records: recs })).toEqual({ ok: false, hint: 'Add Id to the query to delete records' });
  });

  it('refuses aggregate results', () => {
    const agg = [{ attributes: { type: 'AggregateResult' }, Id: '0015j00000AAAAAAAQ', expr0: 2 }];
    expect(deletable({ ...base, query: 'SELECT Id, COUNT(Name) FROM Account GROUP BY Id', columns: ['Id', 'expr0'], rows: [['0015j00000AAAAAAAQ', 2]], records: agg })).toEqual({ ok: false, hint: null });
    expect(deletable({ ...base, query: 'SELECT Id FROM Account GROUP BY Id', columns: ['Id'], rows: [['0015j00000AAAAAAAQ']], records: [{ Id: '0015j00000AAAAAAAQ' }] }).ok).toBe(false);
  });

  it('refuses Tooling API results with a hint', () => {
    expect(deletable({ ...base, tooling: true, object: 'ApexClass', columns: ['Id'], rows: [['01p5j00000AAAAAAAQ']], records: [{ attributes: { type: 'ApexClass' }, Id: '01p5j00000AAAAAAAQ' }] })).toEqual({
      ok: false,
      hint: 'Tooling API results can’t be deleted here',
    });
  });

  it('refuses custom metadata and big objects', () => {
    const r = deletable({ ...base, object: 'Region__mdt', columns: ['Id'], rows: [['m005j00000AAAAAAAQ']], records: [{ attributes: { type: 'Region__mdt' }, Id: 'm005j00000AAAAAAAQ' }] });
    expect(r.ok).toBe(false);
  });

  it('refuses empty results and rows without real ids', () => {
    expect(deletable({ ...base, columns: ['Id'], rows: [], records: [] })).toEqual({ ok: false, hint: null });
    expect(deletable({ ...base, columns: ['Id'], rows: [[null]], records: [{ attributes: { type: 'Account' }, Id: null }] })).toEqual({ ok: false, hint: null });
  });

  it('refuses records of more than one type', () => {
    const mixed = [{ attributes: { type: 'Account' }, Id: '0015j00000AAAAAAAQ' }, { attributes: { type: 'Contact' }, Id: '0035j00000AAAAAAAQ' }];
    expect(deletable({ ...base, columns: ['Id'], rows: [['0015j00000AAAAAAAQ'], ['0035j00000AAAAAAAQ']], records: mixed }).ok).toBe(false);
  });
});

describe('picking rows', () => {
  const rows = [
    ['001000000000001', 'A'],
    ['001000000000002', 'B'],
    [null, 'C'],
    ['001000000000003', 'D'],
    ['001000000000002', 'B again'],
  ];

  it('lists picked ids in result order without repeats', () => {
    expect(pickedIds(rows, 0, new Set(['001000000000003', '001000000000002', '001000000000009']))).toEqual(['001000000000002', '001000000000003']);
  });

  it('takes a run of keys either way, skipping rows without one', () => {
    const keys = ['a', 'b', null, 'd', 'e'];
    expect(keyRange(keys, 1, 3)).toEqual(['b', 'd']);
    expect(keyRange(keys, 4, 0)).toEqual(['a', 'b', 'd', 'e']);
    expect(keyRange(keys, 2, 2)).toEqual([]);
  });

  it('removes deleted rows and their records together', () => {
    const recs = rows.map((r) => ({ Id: r[0] }));
    const left = withoutIds(rows, recs, 0, new Set(['001000000000002']));
    expect(left.rows.map((r) => r[1])).toEqual(['A', 'C', 'D']);
    expect(left.records.map((r) => r.Id)).toEqual(['001000000000001', null, '001000000000003']);
  });

  it('names records by their name column, or their id', () => {
    const cols = ['Id', 'Subject', 'Status'];
    const at = labelColumn(cols);
    expect(at).toBe(1);
    expect(recordLabel(['500000000000001', 'Printer jam', 'New'], 0, at)).toBe('Printer jam');
    expect(recordLabel(['500000000000001', null, 'New'], 0, at)).toBe('500000000000001');
    expect(labelColumn(['Id', 'Amount'])).toBe(-1);
  });
});

describe('deleteOutcome', () => {
  it('reads what the core returns', () => {
    expect(deleteOutcome({ deleted: ['001A'], failed: [{ id: '001B', message: 'locked' }], stopped: false, skipped: 0 })).toEqual({ deleted: ['001A'], failed: [{ id: '001B', message: 'locked' }], stopped: false, skipped: 0 });
  });

  it('copes with odd shapes', () => {
    expect(deleteOutcome(null)).toEqual({ deleted: [], failed: [], stopped: false, skipped: 0 });
    expect(deleteOutcome({ deleted: ['001A', 3], failed: [{ id: '001B' }, 'x'] }).failed).toEqual([{ id: '001B', message: 'Salesforce didn’t delete this record.' }]);
  });

  it('groups failures by message, most common first', () => {
    expect(
      groupFailures([
        { id: '1', message: 'entity is deleted' },
        { id: '2', message: 'has open cases' },
        { id: '3', message: 'has open cases' },
      ]),
    ).toEqual([
      { message: 'has open cases', ids: ['2', '3'] },
      { message: 'entity is deleted', ids: ['1'] },
    ]);
  });
});
