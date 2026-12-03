import { describe, expect, it } from 'vitest';
import { addRecent, blankComments, resultName, flattenRecords, oneLine, parseSelect, selectedFields, soqlComments, soqlProblem, sortFields, sortRows, splitTopLevel, starterFields, toCsv, toTsv, toggleField, withFields, type RecentQuery } from './soql';

describe('soql', () => {
  it('puts a query on one line like the Rust core', () => {
    expect(oneLine('  select Id,\n\tName\r\nFROM   Account  ')).toBe('select Id, Name FROM Account');
    expect(oneLine("SELECT Id FROM Account WHERE Name = 'Acme  Inc\\'s\nx'")).toBe("SELECT Id FROM Account WHERE Name = 'Acme  Inc\\'s x'");
  });

  it('takes // comments out, like the Rust core, but not // in a quoted value', () => {
    const q = "// Recent ones\nSELECT Id,\n  // Name,\n  Phone // the main one\nFROM Account WHERE Website = 'https://acme.com' // and more\r\nLIMIT 5";
    expect(oneLine(q)).toBe("SELECT Id, Phone FROM Account WHERE Website = 'https://acme.com' LIMIT 5");
    expect(soqlComments(q).map((c) => q.slice(c.from, c.to))).toEqual(['// Recent ones', '// Name,', '// the main one', '// and more\r']);
    expect(soqlComments("SELECT Id FROM Account WHERE Name = 'it\\'s // not' // but this is")).toHaveLength(1);
    expect(blankComments('a // b\nc')).toBe('a     \nc');
    expect(soqlProblem('// SELECT Id FROM Account')).toMatch(/Type a query/);
    expect(soqlProblem('// Accounts\nSELECT Id FROM Account')).toBeNull();
  });

  it('accepts only SELECT statements', () => {
    expect(soqlProblem('SELECT Id FROM Account')).toBeNull();
    expect(soqlProblem('\n select\nId FROM Account')).toBeNull();
    expect(soqlProblem('')).toMatch(/Type a query/);
    expect(soqlProblem('FIND {Acme}')).toMatch(/SELECT/);
    expect(soqlProblem('SELECTId FROM Account')).toMatch(/SELECT/);
  });

  it('splits at top-level commas only', () => {
    expect(splitTopLevel("Id, Name, (SELECT Id, Email FROM Contacts), FORMAT(Amount), 'a,b'")).toEqual(['Id', 'Name', '(SELECT Id, Email FROM Contacts)', 'FORMAT(Amount)', "'a,b'"]);
  });

  it('reads the SELECT list and object', () => {
    expect(parseSelect('SELECT Id, Name FROM Account WHERE Name LIKE \'From %\' LIMIT 5')).toEqual({ fields: ['Id', 'Name'], object: 'Account', rest: " WHERE Name LIKE 'From %' LIMIT 5", gap: ' ', comments: [], before: '' });
    expect(parseSelect('select Id, (select Id from Contacts) from Account')?.object).toBe('Account');
    expect(parseSelect('SELECT FromDate__c FROM Event__c')?.fields).toEqual(['FromDate__c']);
    expect(parseSelect('SELECT Id')).toBeNull();
    expect(parseSelect('UPDATE Account')).toBeNull();
  });

  it('reads past comments, and keeps them when the field list is rewritten', () => {
    const q = '// Big ones\nSELECT Id,\n    // Name,\n    Phone\nFROM Account // not Contact\nWHERE AnnualRevenue > 5';
    expect(parseSelect(q)).toMatchObject({ fields: ['Id', 'Phone'], object: 'Account', comments: ['// Name,'], before: '// Big ones\n' });
    expect(selectedFields(q, 'Account')).toEqual(new Set(['id', 'phone']));
    expect(toggleField(q, 'Account', 'Industry')).toBe('// Big ones\nSELECT Id, Phone, Industry\n// Name,\nFROM Account // not Contact\nWHERE AnnualRevenue > 5');
    // FROM goes on a new line after a comment, or the comment would hide it.
    expect(toggleField('SELECT Id, // Name,\nPhone FROM Account', 'Account', 'Phone')).toBe('SELECT Id\n// Name,\nFROM Account');
    expect(parseSelect('// SELECT Id FROM Contact\nSELECT Id FROM Account')?.object).toBe('Account');
    expect(parseSelect('SELECT Id // FROM Contact\nFROM Account')?.object).toBe('Account');
  });

  it('rewrites the field list and keeps the rest', () => {
    const q = 'SELECT Id\nFROM Account\nWHERE Industry = \'Energy\'\nLIMIT 100';
    expect(withFields(q, ['Id', 'Name'])).toBe("SELECT Id, Name\nFROM Account\nWHERE Industry = 'Energy'\nLIMIT 100");
    expect(selectedFields('SELECT Id, name, Owner.Name, COUNT(Id) FROM Account', 'account')).toEqual(new Set(['id', 'name', 'owner.name']));
    expect(selectedFields('SELECT Id FROM Contact', 'Account').size).toBe(0);
    expect(toggleField('SELECT Id, Name FROM Account LIMIT 5', 'Account', 'name')).toBe('SELECT Id FROM Account LIMIT 5');
    expect(toggleField('SELECT Id FROM Account LIMIT 5', 'Account', 'Industry')).toBe('SELECT Id, Industry FROM Account LIMIT 5');
    expect(toggleField('SELECT Name FROM Account', 'Account', 'Name')).toBe('SELECT Id FROM Account');
    expect(toggleField('SELECT Id FROM Contact', 'Account', 'Name')).toBe('SELECT Id, Name\nFROM Account\nLIMIT 100');
  });

  it('starts with the name field and lists Id first', () => {
    const f = (name: string) => ({ name, label: name, type: 'string' });
    expect(starterFields({ name: 'Account', fields: [f('Id'), f('Name')] })).toEqual(['Id', 'Name']);
    expect(starterFields({ name: 'ApexLog', fields: [f('Id'), f('LogLength')] })).toEqual(['Id']);
    expect(sortFields([f('Name'), f('AccountNumber'), f('Id'), f('billingCity')]).map((x) => x.name)).toEqual(['Id', 'AccountNumber', 'billingCity', 'Name']);
  });

  it('flattens related records and subqueries', () => {
    const records = [
      { attributes: { type: 'Account', url: '/x' }, Id: '001A', Name: 'Acme', Owner: null, Contacts: { totalSize: 2, done: true, records: [{}, {}] }, BillingAddress: { city: 'Paris' } },
      { attributes: { type: 'Account' }, Id: '001B', Name: 'Globex', Owner: { attributes: { type: 'User' }, Name: 'Ana', Manager: { attributes: { type: 'User' }, Name: 'Bo' } }, Contacts: null, BillingAddress: null },
    ];
    const { columns, rows } = flattenRecords(records);
    expect(columns).toEqual(['Id', 'Name', 'Owner.Name', 'Owner.Manager.Name', 'Contacts', 'BillingAddress']);
    expect(rows[0]).toEqual(['001A', 'Acme', null, null, '2 records', '{"city":"Paris"}']);
    expect(rows[1]).toEqual(['001B', 'Globex', 'Ana', 'Bo', null, null]);
  });

  it('flattens aggregate results', () => {
    expect(flattenRecords([{ attributes: { type: 'AggregateResult' }, expr0: 42 }])).toEqual({ columns: ['expr0'], rows: [[42]] });
  });

  it('sorts numbers as numbers and empty cells last', () => {
    const rows = [[10], [null], [9], [100]];
    expect(sortRows(rows, 0, 'asc').map((r) => r[0])).toEqual([9, 10, 100, null]);
    expect(sortRows(rows, 0, 'desc').map((r) => r[0])).toEqual([100, 10, 9, null]);
    expect(sortRows([['b'], ['A'], ['a2'], ['a10']], 0, 'asc').map((r) => r[0])).toEqual(['A', 'a2', 'a10', 'b']);
  });

  it('writes CSV that spreadsheets read', () => {
    expect(toCsv(['Id', 'Note'], [['1', 'plain'], ['2', 'has, comma'], ['3', 'say "hi"\nok'], ['4', null], ['5', true]])).toBe(
      'Id,Note\r\n1,plain\r\n2,"has, comma"\r\n3,"say ""hi""\nok"\r\n4,\r\n5,true\r\n',
    );
  });

  it('copies tab-separated text that pastes into Excel cells', () => {
    expect(toTsv(['Id', 'Note', 'Amount'], [['1', 'has, comma', 3.5], ['2', 'tab\there', null], ['3', 'say "hi"\nok', true]])).toBe(
      'Id\tNote\tAmount\r\n1\thas, comma\t3.5\r\n2\t"tab\there"\t\r\n3\t"say ""hi""\nok"\ttrue\r\n',
    );
  });

  it('keeps 20 recent queries without duplicates', () => {
    let list: RecentQuery[] = Array.from({ length: 20 }, (_, i) => ({ query: `SELECT Id FROM A${i}`, tooling: false, allRows: false, at: i, rows: 1 }));
    list = addRecent(list, { query: 'SELECT  Id\nFROM A5', tooling: false, allRows: false, at: 99, rows: 3 });
    expect(list).toHaveLength(20);
    expect(list[0].at).toBe(99);
    expect(list.filter((r) => oneLine(r.query) === 'SELECT Id FROM A5')).toHaveLength(1);
    list = addRecent(list, { query: 'SELECT Id FROM A5', tooling: true, allRows: false, at: 100, rows: 3 });
    expect(list).toHaveLength(20);
    expect(list[1].at).toBe(99);
  });

  it('names saved files by object and time', () => {
    expect(resultName('Account', new Date(2026, 10, 30, 14, 5))).toBe('Account 2026-11-30 14.05');
    expect(resultName(null, new Date(2026, 0, 2, 3, 4))).toBe('query 2026-01-02 03.04');
  });
});
