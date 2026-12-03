import { describe, expect, it } from 'vitest';
import { completeSoql, opensSuggestions, type DescribeLookup } from './soql-complete';
import type { ObjectInfo } from './soql';

const f = (name: string, type: string, ref?: string[], rel?: string, picklistValues?: string[]) => ({ name, label: name, type, referenceTo: ref ?? [], relationshipName: rel ?? null, picklistValues });

const OBJECTS: Record<string, ObjectInfo> = {
  Account: {
    name: 'Account',
    fields: [f('Id', 'id'), f('Name', 'string'), f('Rating', 'picklist', [], undefined, ['Hot', 'Warm', "Rock'n"]), f('CreatedDate', 'datetime'), f('OwnerId', 'reference', ['User'], 'Owner'), f('AnnualRevenue', 'currency')],
    childRelationships: [{ relationshipName: 'Contacts', childSObject: 'Contact', field: 'AccountId' }],
  },
  User: { name: 'User', fields: [f('Id', 'id'), f('Name', 'string'), f('ManagerId', 'reference', ['User'], 'Manager'), f('IsActive', 'boolean')] },
  Contact: { name: 'Contact', fields: [f('Id', 'id'), f('Email', 'email'), f('AccountId', 'reference', ['Account'], 'Account')] },
  Task: { name: 'Task', fields: [f('Id', 'id'), f('WhatId', 'reference', ['Account', 'Opportunity'], 'What')] },
};

const describe_: DescribeLookup = (n) => OBJECTS[Object.keys(OBJECTS).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ''];
const opts = { objects: ['Account', 'Contact', 'Opportunity', 'Task', 'User'], describe: describe_ };

/** Completes at the "|" in the text. */
function at(textWithCaret: string, o = opts) {
  const caret = textWithCaret.indexOf('|');
  return completeSoql(textWithCaret.slice(0, caret) + textWithCaret.slice(caret + 1), caret, o);
}
const labels = (t: string) => at(t)?.items.map((i) => i.label) ?? [];

describe('SOQL autocomplete', () => {
  it('starts with SELECT', () => {
    expect(labels('|')).toEqual(['SELECT']);
    expect(labels('sel|')).toEqual(['SELECT']);
  });

  it('offers fields of the FROM object, even when FROM comes later', () => {
    const l = labels('SELECT | FROM Account');
    expect(l[0]).toBe('Id');
    expect(l).toContain('Name');
    expect(l).toContain('Owner');
    expect(l).toContain('COUNT()');
    expect(l).toContain('Contacts');
    expect(labels('SELECT Id, Na| FROM Account')[0]).toBe('Name');
  });

  it('matches the start of words inside a name', () => {
    expect(labels('SELECT rev| FROM Account')).toEqual(['AnnualRevenue']);
    expect(labels('SELECT date| FROM Account')).toContain('CreatedDate');
  });

  it('replaces the whole word at the caret', () => {
    const c = at('SELECT Na|me FROM Account');
    expect([c?.from, c?.to, c?.prefix]).toEqual([7, 11, 'Na']);
  });

  it('follows relationships', () => {
    const owner = at('SELECT Owner.| FROM Account');
    expect(owner?.items.map((i) => i.label)).toEqual(expect.arrayContaining(['Id', 'Name', 'ManagerId', 'Manager', 'IsActive']));
    expect(owner?.from).toBe(13);
    expect(labels('SELECT Owner.Manager.Is| FROM Account')).toEqual(['IsActive']);
    const rel = at('SELECT Own| FROM Account')?.items.find((i) => i.kind === 'relationship');
    expect(rel).toMatchObject({ label: 'Owner', insert: 'Owner.', again: true, detail: '→ User' });
  });

  it('uses common fields for polymorphic relationships', () => {
    expect(labels('SELECT What.| FROM Task')).toContain('Name');
  });

  it('asks for fields it has not loaded yet', () => {
    const c = completeSoql('SELECT  FROM Lead', 7, opts);
    expect(c?.need).toEqual(['Lead']);
    expect(c?.loading).toBe('Lead');
    expect(c?.items.map((i) => i.label)).toContain('COUNT()');
    expect(completeSoql('SELECT Id FROM Lead ', 20, opts)?.loading).toBeNull();
  });

  it('offers objects after FROM, and clauses after the object', () => {
    expect(labels('SELECT Id FROM |')).toEqual(opts.objects);
    expect(labels('SELECT Id FROM Acc|')).toEqual(['Account']);
    expect(labels('SELECT Id FROM Account |')).toContain('WHERE');
    expect(labels('SELECT Id FROM Account ORD|')).toEqual(['ORDER BY']);
    expect(labels('SELECT Id F|')).toEqual(['FROM']);
  });

  it('offers child relationships in a subquery', () => {
    expect(labels('SELECT Id, (SELECT Id FROM |) FROM Account')).toEqual(['Contacts']);
    expect(labels('SELECT Id, (SELECT Em| FROM Contacts) FROM Account')).toEqual(['Email']);
    const sub = at('SELECT Id, Cont| FROM Account')?.items.find((i) => i.kind === 'child');
    expect(sub?.insert).toBe('(SELECT Id FROM Contacts)');
  });

  it('reads the object of a semi-join subquery from its own FROM', () => {
    expect(labels('SELECT Id FROM Account WHERE Id IN (SELECT Acc| FROM Contact)')).toEqual(['Account', 'AccountId']);
  });

  it('completes WHERE: fields, operators, values, then AND and OR', () => {
    expect(labels('SELECT Id FROM Account WHERE |')).toContain('Rating');
    expect(labels('SELECT Id FROM Account WHERE Name L|')).toEqual(['LIKE']);
    expect(labels("SELECT Id FROM Account WHERE Rating = |")).toEqual(["'Hot'", "'Warm'", "'Rock'n'", 'null']);
    expect(at("SELECT Id FROM Account WHERE Rating = |")?.items[2].insert).toBe("'Rock\\'n'");
    expect(labels('SELECT Id FROM Account WHERE CreatedDate > LAST_|')).toContain('LAST_N_DAYS:n');
    expect(labels('SELECT Id FROM Account WHERE CreatedDate = TODAY |')).toContain('AND');
    expect(labels("SELECT Id FROM Account WHERE Name = 'x' |")).toEqual(expect.arrayContaining(['AND', 'OR', 'ORDER BY', 'LIMIT']));
    expect(labels('SELECT Id FROM Account WHERE Owner.IsActive = |')).toEqual(['true', 'false', 'null']);
  });

  it('completes picklist values inside quotes and IN lists', () => {
    const c = at("SELECT Id FROM Account WHERE Rating = 'W|");
    expect(c?.items.map((i) => [i.label, i.insert])).toEqual([['Warm', "Warm'"]]);
    expect(c?.from).toBe(39);
    const closed = at("SELECT Id FROM Account WHERE Rating = 'W|'");
    expect(closed?.items[0].insert).toBe('Warm');
    expect(labels("SELECT Id FROM Account WHERE Rating IN ('Hot', |")).toContain("'Warm'");
    expect(labels("SELECT Id FROM Account WHERE Rating NOT IN ('Hot', 'W|")).toEqual(['Warm']);
  });

  it('completes ORDER BY and GROUP BY', () => {
    expect(labels('SELECT Id FROM Account ORDER BY |')).toContain('Name');
    expect(labels('SELECT Id FROM Account ORDER BY Name |')).toEqual(expect.arrayContaining(['ASC', 'DESC', 'NULLS LAST', 'LIMIT']));
    expect(labels('SELECT Id FROM Account ORDER BY Name DESC N|')).toEqual(['NULLS FIRST', 'NULLS LAST']);
    expect(labels('SELECT Rating, COUNT(Id) FROM Account GROUP BY |')).toContain('Rating');
    expect(labels('SELECT Rating FROM Account GROUP BY Rating H|')).toEqual(['HAVING']);
  });

  it('offers fields inside functions', () => {
    expect(labels('SELECT SUM(Ann|) FROM Account')).toEqual(['AnnualRevenue']);
    expect(labels('SELECT FIELDS(|) FROM Account')).toEqual(['ALL', 'STANDARD', 'CUSTOM']);
  });

  it('offers nothing inside a comment, and reads past comments elsewhere', () => {
    expect(at('SELECT Id // Na|\nFROM Account')).toBeNull();
    expect(at('SELECT Id, // FROM Contact\nNa| FROM Account')?.items[0]?.label).toBe('Name');
    expect(at('// note\nSELECT Id FROM Account WHERE Rat|')?.items[0]?.label).toBe('Rating');
  });

  it('says FROM is needed before fields can be offered', () => {
    expect(at('SELECT Na|')?.hint).toBe('Add FROM and an object to see its fields.');
    expect(labels('SELECT Own| FROM Account').slice(0, 2)).toEqual(['Owner', 'OwnerId']);
  });

  it('stays quiet when the word is complete, or there is nothing to add', () => {
    expect(at('SELECT Id FROM Account LIMIT 1|')).toBeNull();
    expect(at('SELECT Id FROM Account|')).toBeNull();
  });
});

describe('when typing opens suggestions', () => {
  it('opens on letters, dots, quotes and after keywords', () => {
    expect(opensSuggestions('a', 'SELECT a')).toBe(true);
    expect(opensSuggestions('.', 'SELECT Owner.')).toBe(true);
    expect(opensSuggestions(' ', 'SELECT Id FROM ')).toBe(true);
    expect(opensSuggestions(' ', 'SELECT Id ')).toBe(false);
    expect(opensSuggestions('1', 'LIMIT 1')).toBe(false);
  });
});
