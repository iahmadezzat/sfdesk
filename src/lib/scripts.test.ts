import { describe, expect, it } from 'vitest';
import { afterClose, debugText, filterLog, linesLabel, nextTitle, offsetOf, orderTabs, parseLog, scriptLine, selectedPart, unpadLog, type ApexTab } from './apex';
import { graphqlErrors, graphqlProblem, graphqlTables, graphqlWriteOperation } from './graphql';
import { mockApex, mockGraphql } from './mock-scripts';

describe('GraphQL checks', () => {
  it('refuses mutations and subscriptions, like the Rust core', () => {
    expect(graphqlWriteOperation('query { uiapi { query { Account { edges { node { Id } } } } } }')).toBeNull();
    expect(graphqlWriteOperation('mutation { uiapi { AccountCreate } }')).toBe('mutation');
    expect(graphqlWriteOperation('# mutation\nquery { a(where: "mutation") { b } }')).toBeNull();
    expect(graphqlWriteOperation('fragment F on X { y }\nsubscription S { z }')).toBe('subscription');
    expect(graphqlWriteOperation('query Q { mutation }')).toBeNull();
    expect(graphqlProblem('  ')).toBe('Type a GraphQL query first.');
    expect(graphqlProblem('mutation { x }')).toBe("The GraphQL page only reads data, so it doesn't run a mutation.");
  });
});

describe('GraphQL results', () => {
  const body = {
    data: {
      uiapi: {
        query: {
          Account: {
            edges: [
              { node: { Id: '001A', Name: { value: 'Acme' }, Owner: { Name: { value: 'Ana' } }, Contacts: { edges: [{}, {}] }, __typename: 'Account' } },
              { node: { Id: '001B', Name: { value: 'Globex' }, Owner: null, Industry: { value: null } } },
            ],
            totalCount: 1240,
          },
        },
        aggregate: { Opportunity: { edges: [{ node: { aggregate: { StageName: { value: 'Won' }, Amount: { sum: { value: 10 } } } } }] } },
      },
    },
    errors: [],
  };

  it('turns record lists into tables', () => {
    const [acc, agg] = graphqlTables(body);
    expect(acc.name).toBe('Account');
    expect(acc.totalCount).toBe(1240);
    expect(acc.columns).toEqual(['Id', 'Name', 'Owner.Name', 'Contacts', 'Owner', 'Industry']);
    expect(acc.rows[0]).toEqual(['001A', 'Acme', 'Ana', '2 records', null, null]);
    expect(acc.rows[1]).toEqual(['001B', 'Globex', null, null, null, null]);
    expect(agg.name).toBe('aggregate.Opportunity');
    expect(agg.columns).toEqual(['aggregate.StageName', 'aggregate.Amount.sum']);
  });

  it('reads errors with their place in the query', () => {
    expect(graphqlErrors({ errors: [{ message: 'Bad', locations: [{ line: 3, column: 7 }] }, { message: 'Other' }] })).toEqual([
      { message: 'Bad', line: 3, column: 7 },
      { message: 'Other', line: null, column: null },
    ]);
    expect(graphqlErrors('not json')).toEqual([]);
  });

  it('works with the preview answers', () => {
    const ok = mockGraphql('query { uiapi { query { Account(first: 3) { edges { node { Id Name { value } Owner { Name { value } } } } totalCount } } } }');
    expect(graphqlTables(ok.body)[0].rows).toHaveLength(3);
    const bad = mockGraphql('query { uiapi { query { Account { edges { node { Name Nope { value } } } } } } }');
    expect(graphqlErrors(bad.body).map((e) => e.message)).toEqual([
      expect.stringContaining('SubselectionRequired'),
      expect.stringContaining("Field 'Nope' in type 'Account' is undefined"),
    ]);
    expect(graphqlErrors(mockGraphql('query { uiapi {').body)[0].message).toContain('Invalid Syntax');
  });
});

const tab = (id: string, pinned = false): ApexTab => ({ id, title: `Script ${id}`, code: '', pinned });

describe('Apex tabs', () => {
  it('keeps pinned tabs first', () => {
    expect(orderTabs([tab('1'), tab('2', true), tab('3'), tab('4', true)]).map((x) => x.id)).toEqual(['2', '4', '1', '3']);
  });

  it('names new tabs with the first free number', () => {
    expect(nextTitle([tab('1'), tab('3')])).toBe('Script 2');
    expect(nextTitle([])).toBe('Script 1');
  });

  it('picks the next tab after closing the open one', () => {
    const list = [tab('a'), tab('b'), tab('c')];
    expect(afterClose(list, 'b', 'b')).toBe('c');
    expect(afterClose(list, 'c', 'c')).toBe('b');
    expect(afterClose(list, 'a', 'c')).toBe('c');
    expect(afterClose([tab('a')], 'a', 'a')).toBeNull();
  });
});

describe('Running selected Apex', () => {
  const code = "Account a = new Account();\nSystem.debug('one');\n    Integer x = 1 / 0;\n    System.debug('two');\n\nSystem.debug('three');\n";
  const at = (s: string) => code.indexOf(s);
  const three = code.indexOf("\nSystem.debug('three");

  it('sends the selection on the lines and columns it has in the editor', () => {
    // Lines 3 and 4, selected from the start of line 3 to the start of line 5.
    const p = selectedPart(code, at('    Integer'), three);
    expect(p).toMatchObject({ first: 3, last: 4, padLines: 2, padFirst: '' });
    expect(p?.code).toBe("\n\n    Integer x = 1 / 0;\n    System.debug('two');\n");
    expect(p && linesLabel(p)).toBe('lines 3–4');
    // Same line count and line breaks up to the selection, so Salesforce's line numbers are the editor's.
    expect(p?.code.split('\n')[2]).toBe(code.split('\n')[2]);
  });

  it('keeps the column of a selection that starts inside a line', () => {
    const p = selectedPart(code, at('Integer'), at(' 1 / 0'));
    expect(p).toMatchObject({ first: 3, last: 3, padLines: 2, padFirst: '    ' });
    expect(p?.code).toBe('\n\n    Integer x =');
    expect(p && linesLabel(p)).toBe('line 3');
    const tabbed = selectedPart('a;\n\tb; c;\nd;', 7, 9);
    expect(tabbed).toMatchObject({ code: '\n\t   c;', padFirst: '\t   ' });
  });

  it('counts only lines with code, and runs the whole script when nothing or everything is selected', () => {
    // From the end of line 1 to the blank line 5: lines 2–4 have the code.
    // The blank end of line 1 isn't sent, so the first line sent has code on it.
    expect(selectedPart(code, at('();') + 3, three)).toMatchObject({ first: 2, last: 4, padLines: 1, padFirst: '' });
    expect(selectedPart('if (x) {\n        System.debug(1);\n}\nx++;', 8, 35)).toMatchObject({ code: '\n        System.debug(1);\n}', padLines: 1, padFirst: '' });
    expect(selectedPart(code, 5, 5)).toBeNull();
    expect(selectedPart(code, at('\n\nSystem'), three + 1)).toBeNull();
    expect(selectedPart(code, 0, code.length)).toBeNull();
    expect(selectedPart(`\n  ${code}  \n`, 1, code.length + 3)).toBeNull();
    // Offsets come from the text area, whose line breaks are \n, also for a script saved with \r\n.
    const crlf = code.replace(/\n/g, '\r\n');
    expect(selectedPart(crlf, at("System.debug('two"), at("System.debug('two") + 20)).toMatchObject({ code: "\n\n\n    System.debug('two');", first: 4, last: 4, padLines: 3, padFirst: '    ' });
    // Backwards selections work too.
    expect(selectedPart(code, at('System.debug'), 0)).toMatchObject({ first: 1, last: 1, padLines: 0 });
  });

  it('takes the padding back out of the log', () => {
    const p = { padLines: 2, padFirst: '    ' };
    const log = [
      '65.0 APEX_CODE,FINEST',
      'Execute Anonymous: ',
      'Execute Anonymous: ',
      'Execute Anonymous:     Integer x =',
      'Execute Anonymous: ',
      '14:05:00.001 (1812330)|EXECUTION_STARTED',
      'Execute Anonymous: ',
      '',
    ].join('\n');
    expect(unpadLog(log, p)).toBe(['65.0 APEX_CODE,FINEST', 'Execute Anonymous: Integer x =', 'Execute Anonymous: ', '14:05:00.001 (1812330)|EXECUTION_STARTED', 'Execute Anonymous: ', ''].join('\n'));
    // Windows line breaks, and a log that doesn't repeat the blank lines.
    expect(unpadLog('h\r\nExecute Anonymous:     x;\r\n', p)).toBe('h\r\nExecute Anonymous: x;\r\n');
    expect(unpadLog(log, { padLines: 0, padFirst: '' })).toBe(log);
  });

  it('gives the preview runs the editor line of a failure', () => {
    const p = selectedPart(code, at('    Integer'), code.length);
    const r = p && mockApex(p.code, 'me@x.example');
    expect(r).toMatchObject({ success: false, compiled: true, line: 3 });
    expect(r?.exceptionStackTrace).toContain('line 3');
    expect(unpadLog(r?.logs ?? '', p!).split('\n').filter((l) => l.startsWith('Execute Anonymous:'))).toEqual([
      'Execute Anonymous:     Integer x = 1 / 0;',
      "Execute Anonymous:     System.debug('two');",
      'Execute Anonymous: ',
      "Execute Anonymous: System.debug('three');",
      'Execute Anonymous: ',
    ]);
  });
});

describe('Apex debug logs', () => {
  const log = [
    '65.0 APEX_CODE,FINEST;APEX_PROFILING,INFO',
    'Execute Anonymous: System.debug(1);',
    '14:05:00.001 (1812330)|EXECUTION_STARTED',
    '14:05:00.002 (2012330)|USER_DEBUG|[3]|DEBUG|Acme Corp',
    '14:05:00.003 (2212330)|USER_DEBUG|[4]|INFO|{',
    '  "Name" : "x"',
    '}',
    '14:05:00.004 (2412330)|LIMIT_USAGE_FOR_NS|(default)|',
    '  Number of SOQL queries: 1 out of 100',
    '14:05:00.005 (2612330)|FATAL_ERROR|System.MathException: Divide by 0',
    '',
  ].join('\n');

  it('splits the log into entries, joining continuation lines', () => {
    const e = parseLog(log);
    expect(e.map((x) => x.event)).toEqual([null, null, 'EXECUTION_STARTED', 'USER_DEBUG', 'USER_DEBUG', 'LIMIT_USAGE_FOR_NS', 'FATAL_ERROR']);
    expect(e[3]).toMatchObject({ line: 3, level: 'DEBUG', text: 'Acme Corp', time: '14:05:00.002' });
    expect(e[4].text).toBe('{\n  "Name" : "x"\n}');
    expect(e[5].text).toBe('(default)|\n  Number of SOQL queries: 1 out of 100');
  });

  it('filters to debug lines and searches', () => {
    const e = parseLog(log);
    expect(filterLog(e, true, '').map((x) => x.text)).toEqual(['Acme Corp', '{\n  "Name" : "x"\n}']);
    expect(filterLog(e, true, 'acme')).toHaveLength(1);
    expect(filterLog(e, false, 'fatal')).toHaveLength(1);
    expect(debugText(e)).toBe('[3] DEBUG Acme Corp\n[4] INFO {\n  "Name" : "x"\n}');
  });

  it('finds the script line of an exception and the caret offset of a line', () => {
    expect(scriptLine('AnonymousBlock: line 4, column 1')).toEqual({ line: 4, column: 1 });
    expect(scriptLine('Class.Foo.bar: line 9, column 1')).toBeNull();
    expect(offsetOf('ab\ncde\nf', 2, 2)).toBe(4);
    expect(offsetOf('ab\ncde\nf', 9, 1)).toBe(8);
    expect(offsetOf('ab\ncde', 1, 99)).toBe(2);
  });

  it('works with the preview runs', () => {
    const ok = mockApex("for (Integer i = 0; i < 2; i++) {\n    System.debug('hi ' + i);\n}\nSystem.debug(LoggingLevel.WARN, 'done');", 'me@x.example');
    expect(ok.success).toBe(true);
    const debug = filterLog(parseLog(ok.logs ?? ''), true, '');
    expect(debug.map((x) => [x.level, x.text])).toEqual([
      ['DEBUG', 'hi 0'],
      ['DEBUG', 'hi 1'],
      ['WARN', 'done'],
    ]);
    const bad = mockApex('if (true) {\n  System.debug(1);\n', 'me@x.example');
    expect(bad).toMatchObject({ success: false, compiled: false });
    const thrown = mockApex('Integer x = 1;\nInteger y = x / 0;', 'me@x.example');
    expect(thrown).toMatchObject({ success: false, compiled: true, exceptionMessage: 'System.MathException: Divide by 0' });
    expect(scriptLine(thrown.exceptionStackTrace)).toEqual({ line: 2, column: 1 });
  });
});
