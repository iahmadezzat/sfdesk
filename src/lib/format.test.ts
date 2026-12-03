import { describe, expect, it } from 'vitest';
import { CantFormat, formatApex, formatGraphql, formatSoql } from './format';

describe('formatSoql', () => {
  it('puts clauses on their own lines and upper-cases keywords', () => {
    expect(formatSoql("select id, name from account where name like 'a and b%' and (rating = 'Hot' or rating = 'Warm') order by name asc nulls last limit 10")).toBe(
      ["SELECT id, name", 'FROM account', "WHERE name LIKE 'a and b%'", "    AND (rating = 'Hot' OR rating = 'Warm')", 'ORDER BY name ASC NULLS LAST', 'LIMIT 10'].join('\n'),
    );
  });

  it('lists long field lists and subqueries one per line', () => {
    expect(formatSoql('SELECT Id, Name, Owner.Name, (SELECT Id, Email FROM Contacts) FROM Account')).toBe(
      ['SELECT', '    Id,', '    Name,', '    Owner.Name,', '    (', '        SELECT Id, Email', '        FROM Contacts', '    )', 'FROM Account'].join('\n'),
    );
  });

  it('keeps names after a dot and text it cannot read as they are', () => {
    expect(formatSoql('SELECT Owner.Order FROM Account')).toBe('SELECT Owner.Order\nFROM Account');
    expect(formatSoql('  not a query  ')).toBe('  not a query  ');
    expect(formatSoql(formatSoql('select id from account where a = 1 and b = 2'))).toBe(formatSoql('select id from account where a = 1 and b = 2'));
  });

  it('leaves a query with // comments alone, so none is lost', () => {
    expect(() => formatSoql('select id,\n// name,\nphone from account')).toThrow(CantFormat);
    expect(formatSoql("select id from account where website = 'https://a.com'")).toBe("SELECT id\nFROM account\nWHERE website = 'https://a.com'");
  });
});

describe('formatGraphql', () => {
  it('puts each field on its own line and keeps arguments on one', () => {
    expect(formatGraphql('query q($n: Int = 5) { uiapi { query { Account(first: $n where: { Name: { like: "A%" } }) { edges { node { Id Name { value } } } } } } }')).toBe(
      [
        'query q($n: Int = 5) {',
        '  uiapi {',
        '    query {',
        '      Account(first: $n, where: { Name: { like: "A%" } }) {',
        '        edges {',
        '          node {',
        '            Id',
        '            Name {',
        '              value',
        '            }',
        '          }',
        '        }',
        '      }',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('keeps fragments, directives, lists and comments', () => {
    expect(formatGraphql('fragment F on Account { Id ...G @include(if: $x) ... on Account { Name } }\n{ x(ids: ["a" "b"]) # note\n y }')).toBe(
      ['fragment F on Account {', '  Id', '  ...G @include(if: $x)', '  ... on Account {', '    Name', '  }', '}', '', '{', '  x(ids: ["a", "b"]) # note', '  y', '}'].join('\n'),
    );
  });

  it('leaves text with an unclosed string alone', () => {
    expect(formatGraphql('{ x(a: "open) }')).toBe('{ x(a: "open) }');
  });
});

describe('formatApex', () => {
  it('re-indents by braces and open parentheses', () => {
    const code = "for (Account a : accounts) {\nif (a.Name != null) {\n        System.debug(a.Name); // }\n}\n  else { System.debug('{'); }\n}\n\n\n\nMap<Id, Account> m = new Map<Id, Account>(\naccounts\n);  ";
    expect(formatApex(code)).toBe(
      ['for (Account a : accounts) {', '    if (a.Name != null) {', '        System.debug(a.Name); // }', '    }', "    else { System.debug('{'); }", '}', '', 'Map<Id, Account> m = new Map<Id, Account>(', '    accounts', ');'].join('\n'),
    );
  });

  it('indents the lines of a multi-line query', () => {
    expect(formatApex('List<Account> rows = [SELECT Id\nFROM Account\nLIMIT 5];')).toBe('List<Account> rows = [SELECT Id\n    FROM Account\n    LIMIT 5];');
  });
});
