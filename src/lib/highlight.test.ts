import { describe, expect, it } from 'vitest';
import { CODE_THEME_KEYS, CODE_THEMES, codePalette, isCodeTheme } from './code-themes';
import { highlightHtml, tokenize, type Lang, type TokenKind } from './highlight';

/** The words of a kind, in order. */
const of = (text: string, lang: Lang, kind: TokenKind) => tokenize(text, lang).filter(([k]) => k === kind).map(([, s]) => s.trim());

describe('highlight', () => {
  it('gives back exactly the text', () => {
    const samples: [string, Lang][] = [
      ["public class A {\n  // hi\n  String s = 'it\\'s';\n  List<Account> a = [SELECT Id FROM Account WHERE Name = :s];\n}\n", 'apex'],
      ["SELECT Id, (SELECT Id FROM Contacts) FROM Account WHERE CreatedDate = LAST_N_DAYS:30 AND Name LIKE 'A%'", 'soql'],
      ['query q($n: Int = 5) {\n  uiapi { query { Account(first: $n) @include(if: true) { edges { node { Id } } } } }\n} # end', 'graphql'],
      ["'unclosed\n/* also unclosed", 'apex'],
      ['', 'soql'],
    ];
    for (const [text, lang] of samples) expect(tokenize(text, lang).map(([, s]) => s).join('')).toBe(text);
  });

  it('colors Apex', () => {
    const text = "@AuraEnabled\npublic static List<Account> find(String key) {\n  /* note */ Integer n = 5; // why\n  Account a = new Account(Name = 'x');\n  return [SELECT Id FROM Account WHERE Name = :key LIMIT :n];\n}";
    expect(of(text, 'apex', 'a')).toEqual(['@AuraEnabled']);
    expect(of(text, 'apex', 'k')).toEqual(['public', 'static', 'new', 'return', 'SELECT', 'FROM', 'WHERE', 'LIMIT']);
    expect(of(text, 'apex', 'c')).toEqual(['/* note */', '// why']);
    expect(of(text, 'apex', 's')).toEqual(["'x'"]);
    expect(of(text, 'apex', 'n')).toEqual(['5']);
    expect(of(text, 'apex', 'f')).toEqual(['find']);
    expect(of(text, 'apex', 'v')).toEqual([':key', ':n']);
    expect(of(text, 'apex', 't')).toContain('Account');
    expect(of(text, 'apex', 't')).toContain('Integer');
  });

  it('colors comments inside the SOQL brackets of Apex', () => {
    const text = 'List<Account> a = [SELECT Id FROM Account /* ORDER BY Name ] */ // LIMIT 5\n LIMIT 1];\nInteger b = 1;';
    expect(of(text, 'apex', 'c')).toEqual(['/* ORDER BY Name ] */', '// LIMIT 5']);
    expect(of(text, 'apex', 't')).toContain('Integer');
    // On the Query page, /* */ isn't a comment: Salesforce would refuse it.
    expect(of('SELECT Id /* x */ FROM Account', 'soql', 'c')).toEqual([]);
  });

  it('keeps brackets that index a list out of SOQL', () => {
    expect(of('Integer x = list[0]; String[] names = new String[]{};', 'apex', 'k')).toEqual(['new']);
    expect(of('set; Set<Id> ids; private Integer MAX_ROWS = 5;', 'apex', 'k')).toEqual(['set', 'private']);
    expect(of('private Integer MAX_ROWS = 5;', 'apex', 'b')).toEqual(['MAX_ROWS']);
  });

  it('colors SOQL', () => {
    const text = "SELECT Name, COUNT(Id) FROM Account WHERE CreatedDate > 2024-01-01T00:00:00Z AND IsDeleted = false AND CloseDate = THIS_QUARTER GROUP BY Name";
    expect(of(text, 'soql', 'f')).toEqual(['COUNT']);
    expect(of(text, 'soql', 't')).toEqual(['Account']);
    expect(of(text, 'soql', 'n')).toEqual(['2024-01-01T00:00:00Z']);
    expect(of(text, 'soql', 'b')).toEqual(['false', 'THIS_QUARTER']);
    expect(of(text, 'soql', 'k')).toEqual(['SELECT', 'FROM', 'WHERE', 'AND', 'AND', 'GROUP', 'BY']);
  });

  it('colors GraphQL', () => {
    const text = 'query accounts($n: Int) { uiapi { query { Account(first: $n) @include(if: true) { edges { node { Name { value } } } } } } }';
    expect(of(text, 'graphql', 'k')).toEqual(['query']);
    expect(of(text, 'graphql', 'v')).toEqual(['$n', '$n']);
    expect(of(text, 'graphql', 'a')).toEqual(['@include']);
    expect(of(text, 'graphql', 'b')).toEqual(['true']);
  });

  it('escapes HTML and keeps a last empty line', () => {
    expect(highlightHtml("String s = '<b>&';\n", 'apex')).toBe('<span class="hl-t">String</span> s = <span class="hl-s">\'&lt;b&gt;&amp;\'</span>;\n ');
  });

  it('has a light and a dark palette for every theme', () => {
    for (const k of CODE_THEME_KEYS) {
      expect(codePalette(k, true).dark).toBe(true);
      expect(codePalette(k, false).dark).toBe(!!CODE_THEMES[k].light === false);
    }
    expect(codePalette('nope', false)).toBe(CODE_THEMES.sfdesk.light);
    expect(isCodeTheme('dracula')).toBe(true);
    expect(isCodeTheme('__proto__')).toBe(false);
  });
});
