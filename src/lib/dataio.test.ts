import { describe, expect, it } from 'vitest';
import {
  autoMap,
  buildPlan,
  dayFirstHere,
  decimalCommaHere,
  exportName,
  exportQuery,
  exportQueryProblem,
  exportTypes,
  fieldText,
  listText,
  lookupKeys,
  mapProblems,
  matchFields,
  problemText,
  recordsText,
  requiredOnInsert,
  runText,
  targetFields,
  viaProblem,
  whyNotTarget,
} from './dataio';
import type { FieldInfo, ObjectInfo } from './soql';

const f = (name: string, type: string, extra: Partial<FieldInfo> = {}): FieldInfo => ({ name, label: name, type, nillable: true, createable: true, updateable: true, ...extra });

const OPP: ObjectInfo = {
  name: 'Opportunity',
  label: 'Opportunity',
  labelPlural: 'Opportunities',
  createable: true,
  updateable: true,
  deletable: true,
  fields: [
    f('Id', 'id', { label: 'Opportunity ID', nillable: false, createable: false, updateable: false }),
    f('Name', 'string', { nillable: false, length: 120 }),
    f('StageName', 'picklist', { label: 'Stage', nillable: false, restrictedPicklist: true, picklistValues: ['Prospecting', 'Closed Won'] }),
    f('CloseDate', 'date', { label: 'Close Date', nillable: false }),
    f('Amount', 'currency', { precision: 18, scale: 2 }),
    f('IsWon', 'boolean', { label: 'Won', nillable: false, createable: false, updateable: false, calculated: true }),
    f('AccountId', 'reference', { label: 'Account ID', relationshipName: 'Account', referenceTo: ['Account'] }),
    f('OwnerId', 'reference', { label: 'Owner ID', relationshipName: 'Owner', referenceTo: ['User'], defaultedOnCreate: true, nillable: false }),
    f('WhatId', 'reference', { label: 'Related To', relationshipName: 'What', referenceTo: ['Account', 'Case'] }),
    f('Region_Code__c', 'string', { label: 'Region Code', length: 5 }),
    f('ERP_Key__c', 'string', { label: 'ERP Key', externalId: true, length: 20 }),
    f('Locked__c', 'string', { label: 'Locked', updateable: false }),
    f('LastModifiedDate', 'datetime', { label: 'Last Modified Date', createable: false, updateable: false }),
    f('Ship__c', 'address', { label: 'Ship To' }),
  ],
};

const ACCOUNT: ObjectInfo = {
  name: 'Account',
  label: 'Account',
  labelPlural: 'Accounts',
  fields: [f('Id', 'id', { createable: false, updateable: false }), f('Name', 'string', { label: 'Account Name' }), f('ERP_Id__c', 'string', { label: 'ERP Id', externalId: true, length: 12 })],
};

const names = (fields: FieldInfo[]) => fields.map((x) => x.name);

describe('targetFields', () => {
  it('keeps the fields each operation can set', () => {
    expect(names(targetFields(OPP, 'insert'))).toEqual(['Name', 'StageName', 'CloseDate', 'Amount', 'AccountId', 'OwnerId', 'WhatId', 'Region_Code__c', 'ERP_Key__c', 'Locked__c']);
    expect(names(targetFields(OPP, 'update'))).toEqual(['Id', 'Name', 'StageName', 'CloseDate', 'Amount', 'AccountId', 'OwnerId', 'WhatId', 'Region_Code__c', 'ERP_Key__c']);
    expect(names(targetFields(OPP, 'upsert'))).toContain('Locked__c');
    expect(names(targetFields(OPP, 'delete'))).toEqual(['Id']);
  });

  it('says why a field is left out', () => {
    const by = (n: string) => OPP.fields.find((x) => x.name === n)!;
    expect(whyNotTarget(by('Id'), 'insert', 'Opportunity')).toMatch(/Salesforce gives them their Ids/);
    expect(whyNotTarget(by('IsWon'), 'insert', 'Opportunity')).toMatch(/formula or roll-up/);
    expect(whyNotTarget(by('Ship__c'), 'insert', 'Opportunity')).toMatch(/Map its parts/);
    expect(whyNotTarget(by('Locked__c'), 'update', 'Opportunity')).toBe('It can be set only when the opportunity is created.');
    expect(whyNotTarget(by('LastModifiedDate'), 'update', 'Opportunity')).toBe('Salesforce sets this field.');
    expect(whyNotTarget(by('Name'), 'delete', 'Opportunity')).toBe('Deleting finds records by Id only.');
  });

  it('knows which fields an insert needs', () => {
    expect(names(OPP.fields.filter(requiredOnInsert))).toEqual(['Name', 'StageName', 'CloseDate']);
  });

  it('finds the fields records can be matched by', () => {
    expect(names(matchFields(OPP))).toEqual(['Id', 'ERP_Key__c']);
    expect(names(lookupKeys(ACCOUNT))).toEqual(['ERP_Id__c']);
  });

  it('shows a field with its API name when the label says something else', () => {
    expect(fieldText(f('StageName', 'picklist', { label: 'Stage' }))).toBe('Stage (StageName)');
    expect(fieldText(f('Region_Code__c', 'string', { label: 'Region Code' }))).toBe('Region Code');
    expect(fieldText(f('Name', 'string', { label: '' }))).toBe('Name');
  });
});

describe('autoMap', () => {
  it('matches columns by API name, then by label', () => {
    const { map, notes } = autoMap(['Id', 'name', 'Close Date', 'Stage', 'Amount', 'IsWon', 'Account.Name', 'Region_Code__c', 'LastModifiedDate', 'Notes'], OPP, 'insert');
    expect(map.map((m) => m.field)).toEqual([null, 'Name', 'CloseDate', 'StageName', 'Amount', null, 'AccountId', 'Region_Code__c', null, null]);
    expect(notes[0]).toMatch(/Inserting makes new records/);
    expect(notes[5]).toMatch(/formula or roll-up/);
    expect(notes[8]).toBe('Salesforce sets this field.');
    // A column that looks like no field gets no note.
    expect(notes[9]).toBeNull();
  });

  it('sends Relationship.Field columns to the lookup, found by that field', () => {
    const { map, notes } = autoMap(['Account.ERP_Id__c', 'Owner.Id', 'What.Name', 'Partner.Name'], OPP, 'update');
    expect(map[0]).toEqual({ field: 'AccountId', via: 'ERP_Id__c' });
    expect(map[1]).toEqual({ field: 'OwnerId', via: null });
    expect(map[2].field).toBeNull();
    expect(notes[2]).toMatch(/more than one kind of record/);
    expect(notes[3]).toBe('Opportunity has no Partner relationship.');
  });

  it('gives each field one column', () => {
    const { map, notes } = autoMap(['Name', 'NAME'], OPP, 'insert');
    expect(map.map((m) => m.field)).toEqual(['Name', null]);
    expect(notes[1]).toBe('Another column already goes to this field.');
  });

  it('checks a lookup column’s field once the related object is described', () => {
    expect(viaProblem('ERP_Id__c', ACCOUNT)).toBeNull();
    expect(viaProblem('erp_id__c', ACCOUNT)).toBeNull();
    expect(viaProblem('Name', ACCOUNT)).toBe('Salesforce finds the related account by its Id or an external ID field, and Account Name isn’t one.');
    expect(viaProblem('Nope__c', ACCOUNT)).toBe('Account has no Nope__c field.');
  });
});

describe('mapProblems', () => {
  const none = { field: null, via: null };
  it('asks for at least one column', () => {
    expect(mapProblems(OPP, [none], 'insert', null)).toEqual(['Map at least one column to a field.']);
  });

  it('lists required fields an insert is missing', () => {
    expect(mapProblems(OPP, [{ field: 'Name', via: null }], 'insert', null)).toEqual(['Stage and Close Date are required. Map a column to each.']);
    expect(mapProblems(OPP, [{ field: 'Name', via: null }, { field: 'StageName', via: null }], 'insert', null)).toEqual(['Close Date is required. Map a column to it.']);
  });

  it('needs Id to update or delete, and the match field to upsert', () => {
    expect(mapProblems(OPP, [{ field: 'Name', via: null }], 'update', null)).toEqual(['Map a column to Id: updating finds each record by its Id.']);
    expect(mapProblems(OPP, [{ field: 'Name', via: null }], 'delete', null)).toEqual(['Map a column to Id: deleting finds each record by its Id.']);
    expect(mapProblems(OPP, [{ field: 'Name', via: null }], 'upsert', 'ERP_Key__c')).toEqual(['Map a column to ERP Key: upsert matches records by it.']);
    expect(mapProblems(OPP, [{ field: 'ERP_Key__c', via: null }], 'upsert', 'ERP_Key__c')).toEqual([]);
  });

  it('catches a field with two columns', () => {
    expect(mapProblems(OPP, [{ field: 'Id', via: null }, { field: 'Amount', via: null }, { field: 'Amount', via: null }], 'update', null)).toEqual(['Amount has more than one column. Pick one for each.']);
  });
});

describe('buildPlan', () => {
  it('describes each mapped column for the core', () => {
    const plan = buildPlan({
      info: OPP,
      map: [
        { field: 'Id', via: null },
        { field: null, via: null },
        { field: 'StageName', via: null },
        { field: 'AccountId', via: 'erp_id__c' },
      ],
      op: 'update',
      hardDelete: false,
      matchBy: null,
      related: (o) => (o === 'Account' ? ACCOUNT : null),
      clearBlanks: true,
      dates: 'auto',
      dayFirst: true,
      decimalComma: true,
    });
    expect(plan).toMatchObject({ object: 'Opportunity', operation: 'update', externalId: null, clearBlanks: true, dates: 'auto', dayFirst: true, decimalComma: true });
    expect(plan.fields).toHaveLength(3);
    expect(plan.fields[0]).toMatchObject({ column: 0, name: 'Id', type: 'id', key: true, required: false });
    expect(plan.fields[1]).toMatchObject({ column: 2, name: 'StageName', values: ['Prospecting', 'Closed Won'], key: false });
    expect(plan.fields[2]).toMatchObject({ column: 3, name: 'Account.ERP_Id__c', label: 'Account ID (ERP Id)', type: 'string', length: 12, values: null });
  });

  it('marks required fields on insert, the match field on upsert, and hard deletes', () => {
    const base = { info: OPP, hardDelete: true, related: () => null, clearBlanks: true, dates: 'mdy' as const, dayFirst: false, decimalComma: false };
    const insert = buildPlan({ ...base, map: [{ field: 'Name', via: null }], op: 'insert', matchBy: null });
    expect(insert.fields[0].required).toBe(true);
    expect(insert.clearBlanks).toBe(false);
    expect(insert.operation).toBe('insert');
    const upsert = buildPlan({ ...base, map: [{ field: 'ERP_Key__c', via: null }], op: 'upsert', matchBy: 'ERP_Key__c' });
    expect(upsert.externalId).toBe('ERP_Key__c');
    expect(upsert.fields[0].key).toBe(true);
    expect(buildPlan({ ...base, map: [{ field: 'Id', via: null }], op: 'delete', matchBy: null }).operation).toBe('hardDelete');
  });
});

describe('words', () => {
  it('counts records with the object’s labels', () => {
    expect(recordsText(1, OPP)).toBe('1 Opportunity');
    expect(recordsText(2480, OPP)).toBe(`${(2480).toLocaleString()} Opportunities`);
    expect(recordsText(3, null)).toBe('3 records');
    expect(recordsText(1, null)).toBe('1 record');
    expect(recordsText(2, { name: 'Thing__c', label: 'Thing' })).toBe('2 Thing records');
  });

  it('names the rows with a problem', () => {
    expect(problemText({ field: 'Email', message: 'isn’t an email address', count: 1, rows: [418] }, false)).toBe('Email isn’t an email address on line 418');
    expect(problemText({ field: 'Amount', message: 'isn’t a number', count: 7, rows: [2, 3, 4, 5, 6] }, true)).toBe('Amount isn’t a number on 7 rows (2, 3, 4, 5, 6, …)');
  });

  it('labels the run button', () => {
    expect(runText('update', 3, OPP, false)).toBe('Update 3 Opportunities');
    expect(runText('delete', 1, OPP, true)).toBe('Delete for good 1 Opportunity');
  });

  it('joins names into a sentence', () => {
    expect(listText([])).toBe('');
    expect(listText(['A'])).toBe('A');
    expect(listText(['A', 'B', 'C'])).toBe('A, B and C');
  });

  it('reads the date order from the language settings', () => {
    expect(dayFirstHere('en-US')).toBe(false);
    expect(dayFirstHere('en-GB')).toBe(true);
    expect(dayFirstHere('de-DE')).toBe(true);
  });

  it('reads the decimal point from the language settings', () => {
    expect(decimalCommaHere('en-US')).toBe(false);
    expect(decimalCommaHere('de-DE')).toBe(true);
    expect(decimalCommaHere('fr-FR')).toBe(true);
  });
});

describe('export', () => {
  it('builds the query from the picked fields, in the object’s order', () => {
    expect(exportQuery(OPP, new Set(['Amount', 'Id', 'Ship__c', 'Name']), '')).toBe('SELECT Id, Name, Amount FROM Opportunity');
    expect(exportQuery(OPP, new Set(['Id']), ' where IsWon = true ')).toBe('SELECT Id FROM Opportunity WHERE IsWon = true');
  });

  it('finds the columns a workbook writes as numbers and checkboxes', () => {
    expect(exportTypes(OPP, ['Id', 'amount', 'IsWon', 'Account.Name'])).toEqual({ numbers: ['amount'], booleans: ['IsWon'] });
    expect(exportTypes(null, ['Amount'])).toEqual({ numbers: [], booleans: [] });
  });

  it('names the file after the object and the day', () => {
    expect(exportName('Opportunity', new Date(2026, 0, 5))).toBe('Opportunity 2026-01-05');
  });

  it('stops queries the Bulk API can’t run', () => {
    expect(exportQueryProblem('')).toBe('Type a query first.');
    expect(exportQueryProblem('FIND {Acme}')).toBe('Start the query with SELECT.');
    expect(exportQueryProblem('SELECT Id, (SELECT Id FROM Contacts) FROM Account')).toMatch(/related lists/);
    expect(exportQueryProblem('SELECT COUNT() FROM Account')).toMatch(/totals/);
    expect(exportQueryProblem('SELECT StageName, SUM(Amount) FROM Opportunity GROUP BY StageName')).toMatch(/totals/);
    expect(exportQueryProblem('SELECT Id FROM Account LIMIT 10 OFFSET 5')).toMatch(/OFFSET/);
    expect(exportQueryProblem('SELECT TYPEOF What WHEN Account THEN Name END FROM Event')).toMatch(/TYPEOF/);
    // Words inside quoted values don't count.
    expect(exportQueryProblem("SELECT Id FROM Account WHERE Name = 'count(offset) (select x'")).toBeNull();
    expect(exportQueryProblem('SELECT Id, Account.Name FROM Contact WHERE CreatedDate = THIS_YEAR')).toBeNull();
  });
});
