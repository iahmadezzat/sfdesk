import { describe, expect, it } from 'vitest';
import {
  accessText,
  childRelationships,
  companionOf,
  companions,
  defaultText,
  FIELD_BUDGET,
  fieldBadges,
  fieldType,
  filterObjects,
  isRequired,
  lookupFields,
  objectKind,
  objectQuery,
  onDeleteText,
  parentPath,
  picklistRows,
  relationMatches,
  shownFields,
  sizeText,
  subquery,
  targetsText,
} from './schema';
import { mockDescribe, mockObjects } from './mock-query';
import type { FieldInfo, ObjectInfo } from './soql';

const f = (name: string, type: string, more: Partial<FieldInfo> = {}): FieldInfo => ({ name, label: name, type, ...more });

describe('schema object list', () => {
  it('tells object kinds apart by name', () => {
    expect(objectKind('Account')).toBe('standard');
    expect(objectKind('Invoice__c')).toBe('custom');
    expect(objectKind('acme__Subscription__c')).toBe('custom');
    expect(objectKind('Region_Setting__mdt')).toBe('metadata');
    expect(objectKind('Order_Event__e')).toBe('event');
    expect(objectKind('Legacy_Order__x')).toBe('external');
    expect(objectKind('Reading__b')).toBe('big');
  });

  it('finds the objects Salesforce makes for other objects', () => {
    const names = new Set(['account', 'invoice__c', 'ns__thing__c', 'user', 'case']);
    expect(companionOf('AccountHistory', names)).toBe('Account');
    expect(companionOf('AccountShare', names)).toBe('Account');
    expect(companionOf('AccountFeed', names)).toBe('Account');
    expect(companionOf('AccountChangeEvent', names)).toBe('Account');
    expect(companionOf('Invoice__History', names)).toBe('Invoice__c');
    expect(companionOf('Invoice__ChangeEvent', names)).toBe('Invoice__c');
    expect(companionOf('ns__Thing__Share', names)).toBe('ns__Thing__c');
    expect(companionOf('UserFeed', names)).toBe('User');
    // Useful objects whose names only look like companions stay.
    expect(companionOf('LoginHistory', names)).toBeNull();
    expect(companionOf('NewsFeed', names)).toBeNull();
    expect(companionOf('History', names)).toBeNull();
    expect(companionOf('Account', names)).toBeNull();
    expect(companionOf('Other__History', names)).toBeNull();
  });

  it('hides companions until asked, and a search always finds them', () => {
    const names = ['Account', 'AccountHistory', 'AccountShare', 'Case', 'CaseComment', 'Invoice__c', 'Invoice__Share', 'LoginHistory', 'Region__mdt'];
    const hidden = companions(names);
    expect([...hidden].sort()).toEqual(['accounthistory', 'accountshare', 'invoice__share']);
    const base = { search: '', filter: 'all' as const, withCompanions: false, hidden };
    expect(filterObjects(names, base)).toEqual(['Account', 'Case', 'CaseComment', 'Invoice__c', 'LoginHistory', 'Region__mdt']);
    expect(filterObjects(names, { ...base, withCompanions: true })).toEqual(names);
    expect(filterObjects(names, { ...base, filter: 'custom' })).toEqual(['Invoice__c', 'Region__mdt']);
    expect(filterObjects(names, { ...base, filter: 'standard', withCompanions: true })).toEqual(['Account', 'AccountHistory', 'AccountShare', 'Case', 'CaseComment', 'LoginHistory']);
    // Companions come after the other matches.
    expect(filterObjects(names, { ...base, search: 'history' })).toEqual(['LoginHistory', 'AccountHistory']);
    expect(filterObjects(names, { ...base, search: 'account' })).toEqual(['Account', 'AccountHistory', 'AccountShare']);
  });

  it('puts the exact name first', () => {
    const names = ['Case', 'CaseComment', 'MyCase', 'Cases__c'];
    const opts = { filter: 'all' as const, withCompanions: false, hidden: new Set<string>() };
    expect(filterObjects(names, { ...opts, search: 'cases' })).toEqual(['Cases__c']);
    expect(filterObjects(names, { ...opts, search: 'casec' })).toEqual(['CaseComment']);
    expect(filterObjects(['CaseComment', 'Case__c', 'Case'], { ...opts, search: 'case' })).toEqual(['Case', 'CaseComment', 'Case__c']);
  });

  it('puts names that start with the search first and ignores underscores and spaces', () => {
    const names = ['Account', 'AccountContactRelation', 'Invoice_Line__c', 'PersonAccount', 'UserAccountLink'];
    const opts = { filter: 'all' as const, withCompanions: false, hidden: new Set<string>() };
    expect(filterObjects(names, { ...opts, search: 'acc' })).toEqual(['Account', 'AccountContactRelation', 'PersonAccount', 'UserAccountLink']);
    expect(filterObjects(names, { ...opts, search: 'invoice line' })).toEqual(['Invoice_Line__c']);
    expect(filterObjects(names, { ...opts, search: 'INVOICE_LINE' })).toEqual(['Invoice_Line__c']);
  });

  it('filters 2,000 objects quickly', () => {
    const names = Array.from({ length: 2000 }, (_, i) => (i % 4 === 0 ? `Obj${i}History` : `Obj${i}`));
    const hidden = companions(names);
    const at = performance.now();
    for (let i = 0; i < 20; i++) filterObjects(names, { search: 'obj1', filter: 'all', withCompanions: false, hidden });
    expect(performance.now() - at).toBeLessThan(500);
  });
});

describe('schema field types', () => {
  it('writes types the way Setup does', () => {
    expect(fieldType(f('Name', 'string', { length: 80 }))).toBe('Text(80)');
    expect(fieldType(f('Notes__c', 'textarea', { length: 255 }))).toBe('Text Area(255)');
    expect(fieldType(f('Notes__c', 'textarea', { length: 32768 }))).toBe('Long Text Area(32768)');
    expect(fieldType(f('Notes__c', 'textarea', { length: 32768, extraTypeInfo: 'richtextarea' }))).toBe('Rich Text Area(32768)');
    expect(fieldType(f('Amount', 'currency', { precision: 18, scale: 2 }))).toBe('Currency(16, 2)');
    expect(fieldType(f('Qty__c', 'double', { precision: 18 }))).toBe('Number(18, 0)');
    expect(fieldType(f('Probability', 'percent', { precision: 3 }))).toBe('Percent(3, 0)');
    expect(fieldType(f('NumberOfEmployees', 'int', { digits: 8 }))).toBe('Number(8, 0)');
    expect(fieldType(f('NumberOfEmployees', 'int'))).toBe('Number');
    expect(fieldType(f('IsActive', 'boolean'))).toBe('Checkbox');
    expect(fieldType(f('CreatedDate', 'datetime'))).toBe('Date/Time');
    expect(fieldType(f('Region__c', 'picklist'))).toBe('Picklist');
    expect(fieldType(f('Tags__c', 'multipicklist'))).toBe('Picklist (Multi-Select)');
    expect(fieldType(f('Id', 'id'))).toBe('ID');
    expect(fieldType(f('X__c', 'somethingNew'))).toBe('SomethingNew');
  });

  it('names lookups, master-details, formulas, roll-ups and auto numbers', () => {
    expect(fieldType(f('AccountId', 'reference', { referenceTo: ['Account'] }))).toBe('Lookup(Account)');
    expect(fieldType(f('Invoice__c', 'reference', { referenceTo: ['Invoice__c'], cascadeDelete: true, relationshipOrder: 0 }))).toBe('Master-Detail(Invoice__c)');
    expect(fieldType(f('Second__c', 'reference', { referenceTo: ['Other__c'], relationshipOrder: 1 }))).toBe('Master-Detail(Other__c)');
    expect(fieldType(f('WhatId', 'reference', { referenceTo: ['Account', 'Case', 'Contract', 'Opportunity', 'Order'] }))).toBe('Lookup(Account, Case, Contract +2)');
    expect(fieldType(f('Order__c', 'reference', { referenceTo: ['Order__x'] }))).toBe('External Lookup(Order__x)');
    expect(fieldType(f('Coach__c', 'reference', { referenceTo: ['User'], custom: true }), 'User')).toBe('Hierarchy');
    expect(fieldType(f('Coach__c', 'reference', { referenceTo: ['User'], custom: true }), 'Account')).toBe('Lookup(User)');
    expect(fieldType(f('Days__c', 'double', { calculated: true, calculatedFormula: 'TODAY() - X', precision: 18 }))).toBe('Formula (Number)');
    expect(fieldType(f('Hot__c', 'boolean', { calculated: true, calculatedFormula: 'Rating = "Hot"' }))).toBe('Formula (Checkbox)');
    expect(fieldType(f('Total__c', 'currency', { calculated: true, custom: true, precision: 18, scale: 2 }))).toBe('Roll-Up Summary (Currency)');
    // A standard calculated field without a formula is just its type.
    expect(fieldType(f('ExpectedRevenue', 'currency', { calculated: true, precision: 18, scale: 2 }))).toBe('Currency(16, 2)');
    expect(fieldType(f('CaseNumber', 'string', { autoNumber: true, length: 30 }))).toBe('Auto Number');
    expect(targetsText(['A', 'B'])).toBe('A, B');
  });

  it('marks required, unique, external ID, name, custom and read-only fields', () => {
    expect(fieldBadges(f('Name', 'string', { createable: true, updateable: true, nameField: true }))).toEqual(['required', 'nameField']);
    expect(fieldBadges(f('ERP__c', 'string', { createable: true, updateable: true, nillable: true, unique: true, externalId: true, custom: true }))).toEqual(['unique', 'externalId', 'custom']);
    expect(fieldBadges(f('Id', 'id'))).toEqual(['readOnly']);
    // Owner has a default, and a checkbox always has a value.
    expect(isRequired(f('OwnerId', 'reference', { createable: true, defaultedOnCreate: true }))).toBe(false);
    expect(isRequired(f('Active__c', 'boolean', { createable: true }))).toBe(false);
    expect(isRequired(f('Master__c', 'reference', { createable: true }))).toBe(true);
    expect(accessText(f('A', 'string', { createable: true, updateable: true }))).toBe('On create and edit');
    expect(accessText(f('A', 'string', { createable: true }))).toBe('On create only');
    expect(accessText(f('A', 'string'))).toBe('Never: read only');
  });

  it('searches, filters and sorts the field table', () => {
    const fields = [
      f('Name', 'string', { label: 'Account Name', length: 255, createable: true }),
      f('Industry', 'picklist', { label: 'Industry', nillable: true }),
      f('OwnerId', 'reference', { label: 'Owner', referenceTo: ['User'], nillable: true }),
      f('Score__c', 'double', { label: 'Score', custom: true, calculated: true, calculatedFormula: '1', nillable: true }),
    ];
    const sort = { key: 'label' as const, dir: 'asc' as const };
    const names = (o: Partial<Parameters<typeof shownFields>[1]>) => shownFields(fields, { search: '', filter: 'all', sort, ...o }).map((x) => x.name);
    expect(names({})).toEqual(['Name', 'Industry', 'OwnerId', 'Score__c']);
    expect(names({ sort: { key: 'name', dir: 'desc' } })).toEqual(['Score__c', 'OwnerId', 'Name', 'Industry']);
    expect(names({ sort: { key: 'type', dir: 'asc' } })).toEqual(['Score__c', 'OwnerId', 'Industry', 'Name']);
    expect(names({ search: 'lookup user' })).toEqual(['OwnerId']);
    expect(names({ search: 'NAME' })).toEqual(['Name']);
    expect(names({ filter: 'custom' })).toEqual(['Score__c']);
    expect(names({ filter: 'standard' })).toEqual(['Name', 'Industry', 'OwnerId']);
    expect(names({ filter: 'required' })).toEqual(['Name']);
    expect(names({ filter: 'lookups' })).toEqual(['OwnerId']);
    expect(names({ filter: 'calculated' })).toEqual(['Score__c']);
    expect(names({ filter: 'picklists' })).toEqual(['Industry']);
  });

  it('describes defaults, sizes and picklist values', () => {
    const region = f('Region__c', 'picklist', { picklistValues: ['EMEA', 'APAC'], picklistLabels: { EMEA: 'Europe, Middle East and Africa' }, picklistDefault: 'EMEA' });
    expect(picklistRows(region)).toEqual([
      { value: 'EMEA', label: 'Europe, Middle East and Africa', isDefault: true },
      { value: 'APAC', label: 'APAC', isDefault: false },
    ]);
    expect(defaultText(region)).toBe('Europe, Middle East and Africa (EMEA)');
    expect(defaultText(f('S', 'picklist', { picklistDefault: 'Gold' }))).toBe('Gold');
    expect(defaultText(f('Due__c', 'date', { defaultValueFormula: 'TODAY() + 30' }))).toBe('TODAY() + 30');
    expect(defaultText(f('Key__c', 'boolean', { defaultValue: true }))).toBe('Checked');
    expect(defaultText(f('Key__c', 'boolean'))).toBe('Unchecked');
    expect(defaultText(f('Code__c', 'string', { defaultValue: 'X1' }))).toBe('X1');
    expect(defaultText(f('Code__c', 'string'))).toBeNull();
    expect(sizeText(f('Name', 'string', { length: 80 }))).toBe('80 characters');
    expect(sizeText(f('Amount', 'currency', { precision: 18, scale: 2 }))).toBe('16 digits, 2 after the point');
    expect(sizeText(f('Count', 'double', { precision: 18 }))).toBe('18 digits');
    expect(sizeText(f('Employees', 'int', { digits: 8 }))).toBe('8 digits');
    expect(sizeText(f('OwnerId', 'reference', { length: 18 }))).toBeNull();
  });
});

describe('schema relationships', () => {
  const info: ObjectInfo = {
    name: 'Account',
    fields: [
      f('ParentId', 'reference', { label: 'Parent', relationshipName: 'Parent', referenceTo: ['Account'] }),
      f('Name', 'string'),
      f('Case__c', 'reference', { label: 'Case', relationshipName: 'Case__r', referenceTo: ['Case'] }),
      f('Broken__c', 'reference', { label: 'Broken', referenceTo: [] }),
    ],
    childRelationships: [
      { relationshipName: 'Opportunities', childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
      { relationshipName: 'Contacts', childSObject: 'Contact', field: 'AccountId' },
      { relationshipName: 'Invoices__r', childSObject: 'Invoice__c', field: 'Account__c', restrictedDelete: true },
    ],
  };

  it('lists lookups and child relationships in order', () => {
    expect(lookupFields(info).map((x) => x.name)).toEqual(['Case__c', 'ParentId']);
    expect(childRelationships(info).map((c) => c.childSObject)).toEqual(['Contact', 'Invoice__c', 'Opportunity']);
  });

  it('writes the SOQL to follow them', () => {
    expect(parentPath('Owner', ['User'])).toBe('Owner.Name');
    expect(parentPath('Case__r', ['Case'])).toBe('Case__r.CaseNumber');
    expect(parentPath('What', ['Account', 'Case'])).toBe('What.Name');
    expect(subquery(info.childRelationships![0])).toBe('(SELECT Id FROM Opportunities)');
  });

  it('says what deleting the parent does', () => {
    const [opps, contacts, invoices] = info.childRelationships!;
    expect(onDeleteText(opps)).toBe('Deleted too');
    expect(onDeleteText(contacts)).toBe('Field cleared');
    expect(onDeleteText(invoices)).toBe('Blocks the delete');
  });

  it('searches every part of a row', () => {
    expect(relationMatches('', 'x')).toBe(true);
    expect(relationMatches('inv acc', 'Invoice__c', 'Account__c', null)).toBe(true);
    expect(relationMatches('contact', 'Invoice__c', undefined)).toBe(false);
  });
});

describe('query this object', () => {
  const info: ObjectInfo = {
    name: 'Account',
    fields: [
      f('Website', 'url'),
      f('Name', 'string', { nameField: true }),
      f('BillingAddress', 'address'),
      f('Id', 'id'),
      f('Logo__c', 'base64'),
      f('AnnualRevenue', 'currency'),
    ],
  };

  it('selects every readable field, Id and the name first', () => {
    expect(objectQuery(info, [], false)).toEqual({ text: 'SELECT Id, Name, AnnualRevenue, Website\nFROM Account\nLIMIT 100', fields: 4, total: 4 });
  });

  it('selects the picked fields, with Id', () => {
    expect(objectQuery(info, ['website', 'BillingAddress'], false).text).toBe('SELECT Id, BillingAddress, Website\nFROM Account\nLIMIT 100');
  });

  it('leaves Tooling metadata out', () => {
    const flow: ObjectInfo = { name: 'Flow', fields: [f('Id', 'id'), f('Metadata', 'complexvalue'), f('FullName', 'string'), f('Status', 'picklist')] };
    expect(objectQuery(flow, [], true).text).toBe('SELECT Id, Status\nFROM Flow\nLIMIT 100');
  });

  it('wraps long lists and stops at the budget', () => {
    const many: ObjectInfo = { name: 'Big__c', fields: [f('Id', 'id'), ...Array.from({ length: 900 }, (_, i) => f(`Field_Number_${String(i).padStart(3, '0')}__c`, 'string'))] };
    const q = objectQuery(many, [], false);
    expect(q.total).toBe(901);
    expect(q.fields).toBeLessThan(q.total);
    expect(q.text.startsWith('SELECT Id, Field_Number_000__c')).toBe(true);
    expect(q.text.split('\n').every((l) => l.length <= 84)).toBe(true);
    const list = q.text.replace(/\nFROM[\s\S]*$/, '');
    expect(list.length).toBeLessThanOrEqual(FIELD_BUDGET + 900);
  });

  it('works on the mock describes', () => {
    const lines = mockDescribe('Invoice_Line__c', false);
    expect(fieldType(lines.fields.find((x) => x.name === 'Invoice__c')!, lines.name)).toBe('Master-Detail(Invoice__c)');
    expect(fieldType(lines.fields.find((x) => x.name === 'Line_Total__c')!, lines.name)).toBe('Formula (Currency)');
    const account = mockDescribe('Account', false);
    expect(fieldBadges(account.fields.find((x) => x.name === 'ERP_Id__c')!)).toEqual(['unique', 'externalId', 'custom']);
    expect(objectQuery(account, [], false).text).not.toContain('BillingAddress');
    expect(companions(mockObjects()).has('accounthistory')).toBe(true);
  });
});
