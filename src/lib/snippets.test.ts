import { describe, expect, it } from 'vitest';
import { findSaved, firstLine, MAX_TEXT, nameProblem, sameName, sameText, snippetsOf, suggestName, textProblem, withSnippet, type Snippet } from './snippets';

const sn = (id: string, kind: Snippet['kind'], name: string, text: string, tooling = false): Snippet => ({ id, kind, name, text, tooling, created: 1, updated: 1 });

const LIST: Snippet[] = [
  sn('s1', 'soql', 'Open cases', 'SELECT Id FROM Case WHERE IsClosed = false'),
  sn('s2', 'soql', 'Classes', 'SELECT Id, Name FROM ApexClass', true),
  sn('s3', 'apex', 'Reset demo data', '// Reset\n\ndelete [SELECT Id FROM Lead];'),
  sn('s4', 'graphql', 'Accounts', 'query { uiapi { query { Account { edges { node { Id } } } } } }'),
  sn('s5', 'soql', 'account list', 'SELECT Id FROM Account'),
];

describe('sameText', () => {
  it('ignores line endings and blank space at the ends', () => {
    expect(sameText('SELECT Id\r\nFROM Account\n', '  SELECT Id\nFROM Account')).toBe(true);
    expect(sameText('SELECT Id FROM Account', 'SELECT Id  FROM Account')).toBe(false);
  });
});

describe('findSaved', () => {
  it('finds the item with the same text and kind', () => {
    expect(findSaved(LIST, 'soql', 'SELECT Id FROM Case WHERE IsClosed = false\n')?.id).toBe('s1');
    expect(findSaved(LIST, 'apex', 'SELECT Id FROM Case WHERE IsClosed = false')).toBeNull();
    expect(findSaved(LIST, 'apex', '// Reset\r\n\r\ndelete [SELECT Id FROM Lead];')?.id).toBe('s3');
  });

  it('matches the Tooling API setting for SOQL', () => {
    expect(findSaved(LIST, 'soql', 'SELECT Id, Name FROM ApexClass', true)?.id).toBe('s2');
    expect(findSaved(LIST, 'soql', 'SELECT Id, Name FROM ApexClass', false)).toBeNull();
  });

  it('never matches empty text', () => {
    expect(findSaved([sn('x', 'apex', 'Blank', '   ')], 'apex', '  ')).toBeNull();
  });
});

describe('firstLine', () => {
  it('puts SOQL on one line', () => {
    expect(firstLine({ kind: 'soql', text: 'SELECT Id\n  FROM Account\n  LIMIT 5' })).not.toContain('\n');
    expect(firstLine({ kind: 'soql', text: 'SELECT Id\n  FROM Account' })).toContain('FROM Account');
  });

  it('shows the first line with text otherwise', () => {
    expect(firstLine({ kind: 'apex', text: '\n\n   // Reset\r\nmore' })).toBe('// Reset');
    expect(firstLine({ kind: 'graphql', text: '' })).toBe('');
  });
});

describe('textProblem', () => {
  it('needs some text, up to 100 KB', () => {
    expect(textProblem('  \n')).toMatch(/nothing to save/);
    expect(textProblem('a'.repeat(MAX_TEXT))).toBeNull();
    expect(textProblem('a'.repeat(MAX_TEXT + 1))).toMatch(/too long/);
    // Counted in bytes, like the Rust core: "é" is two.
    expect(textProblem('é'.repeat(MAX_TEXT / 2 + 1))).toMatch(/too long/);
  });
});

describe('nameProblem', () => {
  it('checks the name like the Rust core', () => {
    expect(nameProblem('  ', 'soql', LIST)).toMatch(/Give it a name/);
    expect(nameProblem('a'.repeat(80), 'soql', LIST)).toBeNull();
    expect(nameProblem('a'.repeat(81), 'soql', LIST)).toMatch(/80 characters/);
    expect(nameProblem('two\nlines', 'soql', LIST)).toMatch(/one line/);
  });

  it('keeps names unique for each kind, in any letter case', () => {
    expect(nameProblem('OPEN CASES', 'soql', LIST)).toBe('You already have a saved query named “Open cases”.');
    expect(nameProblem('Open cases', 'apex', LIST)).toBeNull();
    expect(nameProblem('Open cases ', 'soql', LIST, 's1')).toBeNull();
    expect(nameProblem('Reset demo data', 'apex', LIST)).toMatch(/saved script named/);
  });

  it('finds a name in any letter case', () => {
    expect(sameName(LIST, 'soql', ' Account List ')?.id).toBe('s5');
    expect(sameName(LIST, 'graphql', 'account list')).toBeNull();
  });
});

describe('suggestName', () => {
  it('names a query after its object, skipping names in use', () => {
    expect(suggestName('soql', 'SELECT Id FROM Contact', LIST)).toBe('Contact query');
    const list = [...LIST, sn('a', 'soql', 'Contact query', 'x'), sn('b', 'soql', 'contact query 2', 'y')];
    expect(suggestName('soql', 'select id from Contact', list)).toBe('Contact query 3');
    expect(suggestName('soql', 'SELECT', LIST)).toBe('');
  });

  it('names a GraphQL query after its first object', () => {
    expect(suggestName('graphql', 'query { uiapi { query { Opportunity(first: 5) { edges { node { Id } } } } } }', LIST)).toBe('Opportunity query');
    expect(suggestName('graphql', 'query { uiapi { query { Account { edges { node { Id } } } } } }', LIST)).toBe('Account query');
  });

  it('uses an Apex tab title unless it is the default one', () => {
    expect(suggestName('apex', 'System.debug(1);', LIST, 'Script 3')).toBe('');
    expect(suggestName('apex', 'System.debug(1);', LIST, 'Clean up leads')).toBe('Clean up leads');
    expect(suggestName('apex', 'System.debug(1);', LIST, 'reset demo data')).toBe('reset demo data 2');
  });
});

describe('snippetsOf', () => {
  it('lists one kind A to Z, narrowed by every word typed', () => {
    expect(snippetsOf(LIST, 'soql').map((s) => s.id)).toEqual(['s5', 's2', 's1']);
    expect(snippetsOf(LIST, 'soql', 'account').map((s) => s.id)).toEqual(['s5']);
    expect(snippetsOf(LIST, 'soql', 'select case').map((s) => s.id)).toEqual(['s1']);
    expect(snippetsOf(LIST, 'apex', 'nothing here')).toEqual([]);
  });
});

describe('withSnippet', () => {
  it('replaces an item in place or adds it at the end', () => {
    const changed = { ...LIST[1], name: 'Apex classes' };
    expect(withSnippet(LIST, changed).map((s) => s.name)[1]).toBe('Apex classes');
    expect(withSnippet(LIST, changed)).toHaveLength(LIST.length);
    expect(withSnippet(LIST, sn('s9', 'apex', 'New', 'x')).at(-1)?.id).toBe('s9');
  });
});
