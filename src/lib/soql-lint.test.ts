import { describe, expect, it } from 'vitest';
import type { DescribeLookup } from './soql-complete';
import type { ObjectInfo } from './soql';
import { applyEdits, autoFix, closestName, editDistance, lintSoql, type Problem } from './soql-lint';

const f = (name: string, type: string, ref?: string[], rel?: string) => ({ name, label: name, type, referenceTo: ref ?? [], relationshipName: rel ?? null });

const OBJECTS: Record<string, ObjectInfo> = {
  Account: {
    name: 'Account',
    fields: [
      f('Id', 'id'),
      f('Name', 'string'),
      f('Industry', 'picklist'),
      f('Type', 'picklist'),
      f('CreatedDate', 'datetime'),
      f('LastActivityDate', 'date'),
      f('OwnerId', 'reference', ['User'], 'Owner'),
      f('ParentId', 'reference', ['Account'], 'Parent'),
      f('AnnualRevenue', 'currency'),
      f('NumberOfEmployees', 'int'),
      f('IsDeleted', 'boolean'),
      f('Region__c', 'picklist'),
      f('Location__c', 'location'),
    ],
    childRelationships: [
      { relationshipName: 'Contacts', childSObject: 'Contact', field: 'AccountId' },
      { relationshipName: 'Opportunities', childSObject: 'Opportunity', field: 'AccountId' },
    ],
  },
  User: { name: 'User', fields: [f('Id', 'id'), f('Name', 'string'), f('Email', 'email'), f('ManagerId', 'reference', ['User'], 'Manager'), f('IsActive', 'boolean')] },
  Contact: { name: 'Contact', fields: [f('Id', 'id'), f('Name', 'string'), f('Email', 'email'), f('AccountId', 'reference', ['Account'], 'Account'), f('Account__c', 'reference', ['Account'], 'Account__r')] },
  Opportunity: { name: 'Opportunity', fields: [f('Id', 'id'), f('Name', 'string'), f('Amount', 'currency'), f('StageName', 'picklist'), f('CloseDate', 'date'), f('AccountId', 'reference', ['Account'], 'Account')] },
  Task: { name: 'Task', fields: [f('Id', 'id'), f('Subject', 'string'), f('WhatId', 'reference', ['Account', 'Opportunity'], 'What'), f('OwnerId', 'reference', ['User', 'Group'], 'Owner')] },
};

const lookup: DescribeLookup = (n) => OBJECTS[Object.keys(OBJECTS).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ''];
const opts = { objects: ['Account', 'Contact', 'Opportunity', 'Task', 'User', 'Order'], describe: lookup };

const lint = (q: string, o: Parameters<typeof lintSoql>[1] = opts) => lintSoql(q, o).problems;
/** Messages, with the text each one marks. */
const marks = (q: string, o?: Parameters<typeof lintSoql>[1]) => lint(q, o).map((p) => `${q.slice(p.from, p.to)}: ${p.message}`);
const fixed = (q: string, p: Problem | undefined) => (p?.fix ? applyEdits(q, p.fix.edits) : q);
const live = (q: string) => lint(q).filter((p) => !p.incomplete);

describe('SOQL checker', () => {
  it('passes queries that Salesforce runs', () => {
    const good = [
      'SELECT Id, Name FROM Account',
      'select id, name from account where name = \'Acme\' limit 10',
      'SELECT Id, Name, Owner.Name, Owner.Manager.Email FROM Account WHERE Industry = \'Energy\' ORDER BY Name DESC NULLS LAST LIMIT 100 OFFSET 20',
      'SELECT Id, (SELECT Id, Email FROM Contacts WHERE Email != null), (SELECT Amount FROM Opportunities) FROM Account',
      'SELECT Industry, COUNT(Id) total FROM Account GROUP BY Industry HAVING COUNT(Id) > 1 ORDER BY COUNT(Id) DESC',
      'SELECT Industry ind, MAX(AnnualRevenue) FROM Account GROUP BY Industry',
      'SELECT COUNT() FROM Account WHERE CreatedDate = LAST_N_DAYS:30',
      'SELECT Id FROM Account WHERE CreatedDate > 2024-01-01T00:00:00Z AND LastActivityDate < 2024-02-01',
      'SELECT Id FROM Account WHERE CreatedDate = THIS_FISCAL_QUARTER OR CreatedDate = N_WEEKS_AGO:2',
      "SELECT Id FROM Account WHERE (Name LIKE 'A%' OR Name LIKE 'B%') AND NOT Industry IN ('Energy', 'Media')",
      'SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Contact WHERE Email = null)',
      "SELECT Id FROM Account WHERE Id NOT IN ('001000000000001', '001000000000002')",
      'SELECT Id FROM Account WHERE AnnualRevenue > USD5000 AND NumberOfEmployees >= -1 AND IsDeleted = false',
      'SELECT Id, toLabel(Industry), FORMAT(AnnualRevenue) rev, convertCurrency(AnnualRevenue) FROM Account',
      'SELECT CALENDAR_YEAR(CreatedDate), COUNT(Id) FROM Account GROUP BY ROLLUP(CALENDAR_YEAR(CreatedDate))',
      "SELECT Id FROM Account WHERE DISTANCE(Location__c, GEOLOCATION(37.77, -122.41), 'mi') < 20",
      'SELECT FIELDS(STANDARD) FROM Account',
      'SELECT FIELDS(ALL) FROM Account LIMIT 200',
      'SELECT a.Name FROM Account a WHERE a.Industry != null',
      'SELECT Id FROM Account USING SCOPE mine WHERE Name != null WITH SECURITY_ENFORCED',
      'SELECT Id FROM Account FOR VIEW',
      'SELECT TYPEOF What WHEN Account THEN Phone, NumberOfEmployees WHEN Opportunity THEN Amount ELSE Name END FROM Task',
      'SELECT What.Name, What.Type, Owner.Name FROM Task',
      'SELECT Id, Region__c FROM Account WHERE Region__c INCLUDES (\'East\', \'West;North\')',
      'SELECT Id, UserRecordAccess.HasEditAccess FROM Account',
      'SELECT Id FROM Order ORDER BY Id',
      'SELECT Id FROM Account WHERE HOUR_IN_DAY(convertTimezone(CreatedDate)) > 8',
      'SELECT Id FROM Contact WHERE Account.Owner.IsActive = true AND Account__r.Name != null',
      'SELECT Id FROM Account WHERE Name = \'It\\\'s\'',
      '  SELECT Id\n  FROM Account\n  WHERE Name = \'x\'\n  LIMIT 5  ',
    ];
    for (const q of good) expect([q, marks(q)]).toEqual([q, []]);
  });

  it('skips // comments, which sfDesk takes out before a run', () => {
    expect(marks("// Recent ones\nSELECT Id,\n  // Nmae,, FORM\n  Name // the name\nFROM Account WHERE Name = 'https://acme.com'")).toEqual([]);
    // A comment doesn't hide a mistake on the next line.
    expect(marks('SELECT Id // ok\nFORM Account')[0]).toMatch(/^FORM: /);
  });

  it('is quiet before the describes load, and asks for them', () => {
    const r = lintSoql('SELECT Id, Nmae, Owner.Name FROM Account', { objects: opts.objects, describe: () => undefined });
    expect(r.problems).toEqual([]);
    expect(r.need).toEqual(['Account']);
    const owner = lintSoql('SELECT Owner.Nmae FROM Account', { describe: (n) => (n === 'Account' ? OBJECTS.Account : undefined) });
    expect(owner.problems).toEqual([]);
    expect(owner.need).toEqual(['User']);
  });

  it('marks a field read twice, and removes it before a run', () => {
    const q = 'SELECT Id, Name, Industry, name, Owner.Name, owner.name, Id FROM Account';
    const dups = lint(q).filter((p) => p.auto === 'duplicate');
    expect(dups.map((p) => q.slice(p.from, p.to))).toEqual(['name', 'owner.name', 'Id']);
    expect(dups[0].message).toBe("name is already in the list. Salesforce won't run a query that reads a field twice.");
    expect(fixed(q, dups[0])).toBe('SELECT Id, Name, Industry, Owner.Name, owner.name, Id FROM Account');
    const all = autoFix(q, lint(q));
    expect(all.text).toBe('SELECT Id, Name, Industry, Owner.Name FROM Account');
    expect(all.note).toBe('Removed 3 fields that were in the field list twice.');
    expect(autoFix('SELECT Id,\n  Name,\n  Id\nFROM Account;', lint('SELECT Id,\n  Name,\n  Id\nFROM Account;'))).toEqual({
      text: 'SELECT Id,\n  Name\nFROM Account',
      note: 'Removed Id, which was in the field list twice. Removed the semicolon at the end.',
    });
    // A field next to its alias form is the same field.
    expect(marks('SELECT a.Name, Name FROM Account a')).toEqual(["Name: Name is already in the list. Salesforce won't run a query that reads a field twice."]);
    // Fields in a subquery are their own list.
    expect(marks('SELECT Name, (SELECT Name FROM Contacts) FROM Account')).toEqual([]);
    expect(marks('SELECT Name, (SELECT Name, name FROM Contacts) FROM Account')).toHaveLength(1);
  });

  it('finds missing and extra commas', () => {
    let q = 'SELECT Id Name FROM Account';
    expect(marks(q)).toEqual(['Name: Add a comma before Name.']);
    expect(fixed(q, lint(q)[0])).toBe('SELECT Id, Name FROM Account');
    expect(marks('SELECT Id, Name Industry Type FROM Account')).toEqual(['Industry: Add a comma before Industry.', 'Type: Add a comma before Type.']);
    expect(marks('SELECT (SELECT Id FROM Contacts) Name FROM Account')).toEqual(['Name: Add a comma before Name.']);
    q = 'SELECT Id, Name, FROM Account';
    expect(marks(q)).toEqual([',: Remove this comma before FROM.']);
    expect(fixed(q, lint(q)[0])).toBe('SELECT Id, Name FROM Account');
    expect(marks('SELECT Id,, Name FROM Account')).toEqual([',: Remove the extra comma.']);
    expect(marks('SELECT , Id FROM Account')).toEqual([',: Remove this comma.']);
    expect(marks('SELECT Id FROM Account ORDER BY Name Industry')).toEqual(['Industry: Add a comma before Industry.']);
    expect(marks("SELECT Id FROM Account WHERE Name IN ('a' 'b')")).toEqual(["'b': Add a comma before 'b'."]);
    // An alias isn't a missing comma, unless it's a field.
    expect(marks('SELECT Industry ind, COUNT(Id) FROM Account GROUP BY Industry')).toEqual([]);
    expect(marks('SELECT Industry Name, COUNT(Id) FROM Account GROUP BY Industry')).toEqual(['Name: Add a comma before Name.']);
  });

  it('suggests the keyword a typo meant', () => {
    const cases: [string, string, string][] = [
      ['SELECT Id, Name FORM Account', 'FORM', 'SELECT Id, Name FROM Account'],
      ['SELECT Id FRM Account', 'FRM', 'SELECT Id FROM Account'],
      ['SELCT Id FROM Account', 'SELCT', 'SELECT Id FROM Account'],
      ["SELECT Id FROM Account WHER Name = 'x'", 'WHER', "SELECT Id FROM Account WHERE Name = 'x'"],
      ["SELECT Id FROM Account WEHRE Name = 'x'", 'WEHRE', "SELECT Id FROM Account WHERE Name = 'x'"],
      ['SELECT Id FROM Account ODER BY Name', 'ODER', 'SELECT Id FROM Account ORDER BY Name'],
      ['SELECT Id FROM Account LIMT 10', 'LIMT', 'SELECT Id FROM Account LIMIT 10'],
      ["SELECT Id FROM Account WHERE Name = 'x' ADN Type = 'y'", 'ADN', "SELECT Id FROM Account WHERE Name = 'x' AND Type = 'y'"],
      ["SELECT Id FROM Account WHERE Name = 'x' LIMT 5", 'LIMT', "SELECT Id FROM Account WHERE Name = 'x' LIMIT 5"],
      ['SELECT Id FROM Account ORDER BY Name DSC', 'DSC', 'SELECT Id FROM Account ORDER BY Name DESC'],
      ['SELECT Id FROM Account ORDER BY Name LIMT 5', 'LIMT', 'SELECT Id FROM Account ORDER BY Name LIMIT 5'],
      ["SELECT Id FROM Account WHERE Name LIKEE 'A%'", 'LIKEE', "SELECT Id FROM Account WHERE Name LIKE 'A%'"],
      ['SELECT Id FROM Account GROUP BY Name HAVNG COUNT(Id) > 1', 'HAVNG', 'SELECT Id FROM Account GROUP BY Name HAVING COUNT(Id) > 1'],
      ['select id form account', 'form', 'select id from account'],
    ];
    for (const [q, word, want] of cases) {
      const p = lint(q).find((x) => x.message.startsWith('Did you mean'));
      expect([q, p && q.slice(p.from, p.to)]).toEqual([q, word]);
      expect(fixed(q, p)).toBe(want);
      // Once fixed, nothing is left.
      expect([want, marks(want)]).toEqual([want, []]);
    }
    // Two typos in one query.
    expect(marks("SELECT Id FROM Account WHER Name = 'x' ODER BY Name").map((m) => m.split(':')[0])).toEqual(['WHER', 'ODER']);
  });

  it('checks objects, fields and relationships once described', () => {
    let q = 'SELECT Id, Nmae FROM Account';
    expect(marks(q)).toEqual(['Nmae: Account has no field Nmae. Did you mean Name?']);
    expect(fixed(q, lint(q)[0])).toBe('SELECT Id, Name FROM Account');
    expect(marks('SELECT Region FROM Account')).toEqual(['Region: Account has no field Region. Did you mean Region__c?']);
    expect(marks('SELECT Id FROM Acount')).toEqual(['Acount: This org has no object Acount. Did you mean Account?']);
    expect(marks('SELECT Id FROM Account WHERE Owner.Emial = null')).toEqual(['Emial: User has no field Emial. Did you mean Email?']);
    expect(marks('SELECT Ownr.Name FROM Account')).toEqual(['Ownr: Account has no relationship Ownr. Did you mean Owner?']);
    q = 'SELECT OwnerId.Name FROM Account';
    expect(marks(q)).toEqual(['OwnerId: Use Owner to reach fields of the related record.']);
    expect(fixed(q, lint(q)[0])).toBe('SELECT Owner.Name FROM Account');
    expect(fixed('SELECT Account__c.Name FROM Contact', lint('SELECT Account__c.Name FROM Contact')[0])).toBe('SELECT Account__r.Name FROM Contact');
    expect(marks('SELECT Owner FROM Account')).toEqual(['Owner: Owner is a relationship. Use OwnerId for its Id, or Owner.Name for one of its fields.']);
    expect(marks('SELECT Id, (SELECT Id FROM Contact) FROM Account')).toEqual(['Contact: Use the relationship name Contacts here, not the object name.']);
    expect(marks('SELECT Id, (SELECT Id FROM Contcts) FROM Account')).toEqual(['Contcts: Account has no child relationship Contcts. Did you mean Contacts?']);
    expect(marks('SELECT Id, (SELECT Emial FROM Contacts) FROM Account')).toEqual(['Emial: Contact has no field Emial. Did you mean Email?']);
    expect(marks('SELECT COUNT(Nmae) FROM Account')).toEqual(['Nmae: Account has no field Nmae. Did you mean Name?']);
    expect(marks('SELECT Id FROM Account ORDER BY Nmae')).toEqual(['Nmae: Account has no field Nmae. Did you mean Name?']);
    expect(marks('SELECT CONT(Id) FROM Account')).toEqual(['CONT: SOQL has no function CONT. Did you mean COUNT?']);
    // The Tooling API has objects sf can't list, so any name goes.
    expect(marks('SELECT Id FROM ApexClas', { describe: lookup })).toEqual([]);
  });

  it('checks values against the field type', () => {
    let q = "SELECT Id FROM Account WHERE CreatedDate > '2024-01-01'";
    expect(marks(q)).toEqual(["'2024-01-01': Dates and times don't take quotes in SOQL."]);
    expect(fixed(q, lint(q)[0])).toBe('SELECT Id FROM Account WHERE CreatedDate > 2024-01-01T00:00:00Z');
    expect(fixed("SELECT Id FROM Account WHERE NumberOfEmployees = '5'", lint("SELECT Id FROM Account WHERE NumberOfEmployees = '5'")[0])).toBe('SELECT Id FROM Account WHERE NumberOfEmployees = 5');
    expect(fixed("SELECT Id FROM Account WHERE IsDeleted = 'TRUE'", lint("SELECT Id FROM Account WHERE IsDeleted = 'TRUE'")[0])).toBe('SELECT Id FROM Account WHERE IsDeleted = true');
    q = 'SELECT Id FROM Account WHERE Name = Acme';
    expect(marks(q)).toEqual(["Acme: Put text values in single quotes: 'Acme'."]);
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name = 'Acme'");
    expect(fixed('SELECT Id FROM Account WHERE Id = 001xx000003DGb2', lint('SELECT Id FROM Account WHERE Id = 001xx000003DGb2')[0])).toBe("SELECT Id FROM Account WHERE Id = '001xx000003DGb2'");
    q = 'SELECT Id FROM Account WHERE Name = "Acme"';
    expect(marks(q)).toEqual(['"Acme": Use single quotes for text in SOQL.']);
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name = 'Acme'");
    q = `SELECT Id FROM Account WHERE Name = "O'Brien \\"Jr\\" it\\'s"`;
    expect(fixed(q, lint(q)[0])).toBe(`SELECT Id FROM Account WHERE Name = 'O\\'Brien "Jr" it\\'s'`);
    q = 'SELECT Id FROM Account WHERE Name LIKE "a\\_b\\\\"';
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name LIKE 'a\\_b\\\\'");
    q = 'SELECT Id FROM Account WHERE CreatedDate = LAST_N_DAY:7';
    expect(marks(q)).toEqual(['LAST_N_DAY: Did you mean LAST_N_DAYS?']);
    expect(live('SELECT Id FROM Account WHERE CreatedDate = LAST_N_DAYS')).toEqual([]);
    expect(lint('SELECT Id FROM Account WHERE CreatedDate = LAST_N_DAYS')[0].message).toBe('Add a number after LAST_N_DAYS, like LAST_N_DAYS:7.');
  });

  it('checks operators and joins', () => {
    let q = "SELECT Id FROM Account WHERE Name == 'x'";
    expect(marks(q)).toEqual(['==: Use = to compare.']);
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name = 'x'");
    q = "SELECT Id FROM Account WHERE Name = 'x' && Type = 'y'";
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name = 'x' AND Type = 'y'");
    q = "SELECT Id FROM Account WHERE Name = 'x' Type = 'y'";
    expect(marks(q)).toEqual(['Type: Add AND or OR before this condition.']);
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name = 'x' AND Type = 'y'");
    q = "SELECT Id FROM Account Name = 'x'";
    expect(marks(q)).toEqual(['Name: Add WHERE before this condition.']);
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name = 'x'");
    q = "SELECT Id FROM Account WHERE Name 'x'";
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name = 'x'");
    expect(marks("SELECT Id FROM Account WHERE Name NOT LIKE 'A%'")).toEqual(["NOT LIKE: SOQL has no NOT LIKE. Put NOT before the field: NOT Name LIKE 'A%'."]);
    expect(marks("SELECT Id FROM Account WHERE Name IN 'a'")).toEqual(["'a': Put the values in parentheses, like IN ('a', 'b')."]);
    expect(marks("SELECT Id FROM Account WHERE Name = 'x' AND ORDER BY Name")).toEqual(['AND: Add a condition after AND.']);
    expect(lint('SELECT Id FROM Account WHERE Id IN :ids')[0]).toMatchObject({ severity: 'warning', message: 'Bind variables like :name only work in Apex.' });
  });

  it('checks clauses', () => {
    expect(marks("SELECT Id FROM Account LIMIT 10 WHERE Name = 'x'")).toEqual(['WHERE: WHERE goes before LIMIT.']);
    expect(marks("SELECT Id FROM Account WHERE Name = 'x' WHERE Type = 'y'")).toEqual(['WHERE: A query has one WHERE. Join the conditions with AND or OR.']);
    let q = 'SELECT Id FROM Account ORDER Name';
    expect(marks(q)).toEqual(['ORDER: Add BY after ORDER.']);
    expect(fixed(q, lint(q)[0])).toBe('SELECT Id FROM Account ORDER BY Name');
    expect(marks('SELECT Id FROM Account LIMIT ten')).toEqual(['ten: LIMIT takes a whole number, like LIMIT 100.']);
    q = 'SELECT Id FROM Account LIMIT 10 OFFSET 5000';
    expect(marks(q)).toEqual(['5000: OFFSET can be at most 2,000.']);
    expect(fixed(q, lint(q)[0])).toBe('SELECT Id FROM Account LIMIT 10 OFFSET 2000');
    q = 'SELECT FIELDS(ALL) FROM Account';
    expect(marks(q)).toEqual(['FIELDS(ALL): FIELDS(ALL) needs LIMIT 200 or less.']);
    expect(fixed(q, lint(q)[0])).toBe('SELECT FIELDS(ALL) FROM Account LIMIT 200');
    expect(fixed('SELECT FIELDS(CUSTOM)\nFROM Account\nLIMIT 500', lint('SELECT FIELDS(CUSTOM)\nFROM Account\nLIMIT 500')[0])).toBe('SELECT FIELDS(CUSTOM)\nFROM Account\nLIMIT 200');
    q = 'SELECT * FROM Account';
    expect(fixed(q, lint(q)[0])).toBe('SELECT FIELDS(STANDARD) FROM Account');
    expect(marks('SELECT Id FROM Account WITH SECURITY_ENFORCE')).toEqual(['SECURITY_ENFORCE: Did you mean SECURITY_ENFORCED?']);
    q = 'SELECT FROM Account';
    expect(fixed(q, lint(q)[0])).toBe('SELECT Id FROM Account');
    expect(marks('SELECT Id FROM Account;')).toEqual([";: SOQL doesn't end with a semicolon."]);
  });

  it('checks quotes and parentheses first', () => {
    let q = "SELECT Id FROM Account WHERE Name = 'Acme\nLIMIT 10";
    expect(marks(q)).toEqual(["'Acme: This text has no closing quote."]);
    expect(fixed(q, lint(q)[0])).toBe("SELECT Id FROM Account WHERE Name = 'Acme'\nLIMIT 10");
    q = 'SELECT Id FROM Account WHERE (Name = null))';
    expect(marks(q)).toEqual(['): This ) has no ( before it.']);
    expect(fixed(q, lint(q)[0])).toBe('SELECT Id FROM Account WHERE (Name = null)');
    expect(marks('SELECT Id, (SELECT Id FROM Contacts FROM Account')).toEqual(['(: This ( is never closed.']);
  });

  it('waits for the end of what is being typed', () => {
    // Unfinished at the end: shown only when Run is pressed.
    for (const q of ['SELECT', 'SELECT Id, Na', 'SELECT Id,', 'SELECT Id FROM', 'SELECT Id FROM Acc', "SELECT Id FROM Account WHERE Name = 'Ac", 'SELECT Id FROM Account WHERE', 'SELECT Id FROM Account WHERE Name =', 'SELECT Id FROM Account WHERE Name = \'x\' AND', 'SELECT Id FROM Account ORDER BY', 'SELECT Id FROM Account LIMIT', 'SELECT Owner.', 'SELECT Id, (SELECT Id FROM Contacts']) {
      expect([q, live(q).map((p) => p.message)]).toEqual([q, []]);
      expect(lint(q).length).toBeGreaterThan(0);
    }
    // Problems before the caret show right away.
    expect(live('SELECT Id Name, Ind').map((p) => p.message)).toEqual(['Add a comma before Name.']);
    expect(live('SELECT Id, Nmae, Ind FROM Account').map((p) => p.message)).toEqual(['Account has no field Nmae. Did you mean Name?', 'Account has no field Ind. Did you mean Id?']);
  });
});

describe('editDistance and closestName', () => {
  it('counts a swap as one edit', () => {
    expect(editDistance('FORM', 'FROM')).toBe(1);
    expect(editDistance('WHER', 'WHERE')).toBe(1);
    expect(editDistance('abc', 'abc')).toBe(0);
  });
  it('finds the nearest name', () => {
    expect(closestName('Nmae', ['Id', 'Name', 'Industry'])).toBe('Name');
    expect(closestName('region', ['Region__c'])).toBe('Region__c');
    expect(closestName('Zzz', ['Id', 'Name'])).toBeNull();
  });
});
