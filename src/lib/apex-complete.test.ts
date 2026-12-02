import { describe, expect, it } from 'vitest';
import { apexContext, completeApex, declarations, opensApexSuggestions } from './apex-complete';
import type { DescribeLookup } from './soql-complete';
import type { ObjectInfo } from './soql';

const f = (name: string, type: string, ref?: string[], rel?: string) => ({ name, label: name, type, referenceTo: ref ?? [], relationshipName: rel ?? null });

const OBJECTS: Record<string, ObjectInfo> = {
  Account: { name: 'Account', fields: [f('Id', 'id'), f('Name', 'string'), f('OwnerId', 'reference', ['User'], 'Owner'), f('AnnualRevenue', 'currency')] },
  User: { name: 'User', fields: [f('Id', 'id'), f('Name', 'string'), f('Email', 'email')] },
  Contact: { name: 'Contact', fields: [f('Id', 'id'), f('Email', 'email'), f('AccountId', 'reference', ['Account'], 'Account')] },
};
const lookup: DescribeLookup = (n) => OBJECTS[Object.keys(OBJECTS).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ''];
const opts = { objects: ['Account', 'Contact', 'User'], describe: lookup };

/** Completes at the "|" in the text. */
function at(textWithCaret: string, o = opts) {
  const caret = textWithCaret.indexOf('|');
  return completeApex(textWithCaret.slice(0, caret) + textWithCaret.slice(caret + 1), caret, o);
}
const labels = (t: string) => at(t)?.items.map((i) => i.label) ?? [];

describe('Apex autocomplete', () => {
  it('offers keywords, classes, objects and variables', () => {
    expect(labels('Sys|')).toContain('System');
    expect(labels('Acc|')).toContain('Account');
    expect(labels('ret|')).toEqual(['return']);
    expect(labels("String greeting = 'hi';\ngre|")).toEqual(['greeting']);
  });

  it('offers methods of system classes', () => {
    const c = at('System.deb|');
    expect(c?.items[0].label).toBe('debug(msg)');
    // A statement of its own ends with a semicolon; the caret goes inside the parentheses.
    expect(c?.items[0].insert).toBe('debug();');
    expect(c?.items[0].back).toBe(2);
    expect(c?.from).toBe(7);
    expect(labels('UserInfo.getUs|')).toContain('getUserId()');
  });

  it('ends a statement with a semicolon, but not inside an expression', () => {
    const first = (t: string) => at(t)?.items[0];
    expect(first('List<Account> rows;\nInteger n = rows.si|')).toMatchObject({ insert: 'size();', back: 1 });
    expect(first('if (ok) {\n  System.deb|\n}')?.insert).toBe('debug();');
    expect(first('List<Account> rows;\nfor (Integer i = 0; i < rows.si|')?.insert).toBe('size()');
    expect(first('List<Account> rows;\nSystem.debug(rows.si|')?.insert).toBe('size()');
    expect(first('List<Account> rows;\nInteger n = rows.si|) + 1;')?.insert).toBe('size()');
    expect(first('List<Account> rows;\nSet<Integer> s = new Set<Integer>{ rows.si|')?.insert).toBe('size()');
    expect(first('List<Account> rows;\nrows.add(new Account());\nrows.cl|')?.insert).toBe('clear();');
  });

  it('offers the fields of a record variable and of related records', () => {
    const l = labels('Account acc = new Account();\nacc.|');
    expect(l).toContain('Name');
    expect(l).toContain('Owner');
    expect(l).toContain('put(field, value)');
    expect(labels('Account acc;\nacc.Owner.Em|')).toEqual(['Email']);
    expect(labels('for (Contact c : contacts) {\n  c.Account.|')).toContain('AnnualRevenue');
  });

  it('knows lists, maps, strings and list elements', () => {
    expect(labels('List<Account> rows = new List<Account>();\nrows.si|')).toEqual(['size()']);
    expect(labels('Map<Id, Account> byId;\nbyId.key|')[0]).toBe('keySet()');
    expect(labels("String s = 'a';\ns.toUp|")).toEqual(['toUpperCase()']);
    expect(labels('List<Account> rows;\nrows[0].Na|')).toEqual(['Name']);
  });

  it('offers only types after new', () => {
    const l = labels('Account a = new |');
    expect(l).toContain('Account');
    expect(l).toContain('List<>');
    expect(l).not.toContain('return');
  });

  it('asks for the fields it needs', () => {
    const c = completeApex('Lead l;\nl.', 10, { objects: ['Lead'], describe: () => undefined });
    expect(c?.need).toEqual(['Lead']);
    expect(c?.loading).toBe('Lead');
  });

  it('uses SOQL autocomplete inside a query', () => {
    expect(labels('List<Account> rows = [SELECT Na| FROM Account];')).toContain('Name');
    expect(labels('List<Account> rows = [|')).toEqual(['SELECT']);
    const c = at('for (Account a : [SELECT Id FROM Acc|]) {}');
    expect(c?.items[0].label).toBe('Account');
    expect(c?.from).toBe(33);
  });

  it('stays quiet in comments and strings', () => {
    expect(at('// System.|')).toBeNull();
    expect(at('/* acc.| */')).toBeNull();
    expect(at("String s = 'Sys|';")).toBeNull();
  });
});

describe('Apex context', () => {
  it('tells a query from a list index', () => {
    expect(apexContext('rows[0', 6).where.kind).toBe('code');
    expect(apexContext('x = [SELECT', 11).where.kind).toBe('soql');
    expect(apexContext('return [SELECT', 14).where.kind).toBe('soql');
    expect(apexContext("[SELECT Id FROM Account WHERE Name = ']'] x", 43).where.kind).toBe('code');
  });

  it('reads declarations, skipping comments, strings and queries', () => {
    const { code } = apexContext("Account a = [SELECT Id FROM Account LIMIT 1];\n// String fake;\nMap<Id, List<Contact>> byAccount;\nfor (Contact c : byAccount.get(a.Id)) {}\ntry {} catch (DmlException e) {}\nreturn x;", 1000);
    expect([...declarations(code)]).toEqual([
      ['a', 'Account'],
      ['byaccount', 'Map<Id,List<Contact>>'],
      ['c', 'Contact'],
      ['e', 'DmlException'],
    ]);
  });

  it('opens on letters, dots and after new', () => {
    expect(opensApexSuggestions('.', 'acc.')).toBe(true);
    expect(opensApexSuggestions(' ', 'Account a = new ')).toBe(true);
    expect(opensApexSuggestions(' ', 'Integer i = ')).toBe(false);
    expect(opensApexSuggestions(' ', 'x = [SELECT Id FROM ')).toBe(true);
    expect(opensApexSuggestions('a', "String s = 'a")).toBe(false);
  });
});
