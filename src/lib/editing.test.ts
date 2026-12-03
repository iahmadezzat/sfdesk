import { describe, expect, it } from 'vitest';
import { blockComments, deleteLines, duplicate, indentLines, moveLines, narrow, outdentLines, selectedLines, toggleBlockComment, toggleLineComment, type LineEdit } from './editing';

/**
 * Text with the selection marked: "[" and "]" around it, or "|" for a caret.
 * Returns the plain text and the selection.
 */
function parse(marked: string): { text: string; start: number; end: number } {
  const caret = marked.indexOf('|');
  if (caret >= 0) return { text: marked.slice(0, caret) + marked.slice(caret + 1), start: caret, end: caret };
  const start = marked.indexOf('[');
  const close = marked.indexOf(']');
  return { text: marked.slice(0, start) + marked.slice(start + 1, close) + marked.slice(close + 1), start, end: close - 1 };
}

/** The text after an edit, with its selection marked the same way. */
function show(text: string, ed: LineEdit | null): string | null {
  if (!ed) return null;
  const out = text.slice(0, ed.from) + ed.text + text.slice(ed.to);
  if (ed.start === ed.end) return `${out.slice(0, ed.start)}|${out.slice(ed.start)}`;
  return `${out.slice(0, ed.start)}[${out.slice(ed.start, ed.end)}]${out.slice(ed.end)}`;
}

/** Runs an edit on marked text and shows the result. */
function run(marked: string, f: (text: string, start: number, end: number) => LineEdit | null): string | null {
  const { text, start, end } = parse(marked);
  return show(text, f(text, start, end));
}

const lineComment = (marker = '//') => (t: string, s: number, e: number) => toggleLineComment(t, s, e, marker);

describe('selected lines', () => {
  it('covers whole lines, leaving out a last line the selection only reaches the start of', () => {
    const text = 'one\ntwo\nthree';
    expect(selectedLines(text, 5, 5)).toEqual({ from: 4, to: 7 });
    expect(selectedLines(text, 1, 6)).toEqual({ from: 0, to: 7 });
    expect(selectedLines(text, 0, 8)).toEqual({ from: 0, to: 7 });
    expect(selectedLines(text, 8, 13)).toEqual({ from: 8, to: 13 });
    expect(selectedLines('\nx', 0, 0)).toEqual({ from: 0, to: 0 });
  });
});

describe('line comments', () => {
  it('comments the line and moves down a line, as IntelliJ does', () => {
    expect(run('    Integer a| = 1;\n    Integer b = 2;', lineComment())).toBe('    // Integer a = 1;\n    Integer b| = 2;');
    expect(run('    // Integer a| = 1;\n    Integer b = 2;', lineComment())).toBe('    Integer a = 1;\n    Integer b = |2;');
  });

  it('keeps the caret on the last line', () => {
    expect(run('a\nSystem.debug(|1);', lineComment())).toBe('a\n// System.debug(|1);');
    expect(run('a\n// System.debug(|1);', lineComment())).toBe('a\nSystem.debug(|1);');
  });

  it('moves to the end of a shorter next line', () => {
    expect(run('System.debug(1);|\nx', lineComment())).toBe('// System.debug(1);\nx|');
    expect(run('abc|\n', lineComment())).toBe('// abc\n|');
  });

  it('comments selected lines at their smallest indent and keeps them selected', () => {
    const marked = '[if (a) {\n    b();\n}\n]rest';
    expect(run(marked, lineComment())).toBe('[// if (a) {\n//     b();\n// }\n]rest');
    expect(run('if (a) {\n    [b();\n    c();]\n}', lineComment())).toBe('if (a) {\n    [// b();\n    // c();]\n}');
  });

  it('uncomments when every line with text is a comment', () => {
    expect(run('[// a\n//b\n    // c]', lineComment())).toBe('[a\nb\n    c]');
    // A line that isn't one yet: all get commented.
    expect(run('[// a\nb]', lineComment())).toBe('[// // a\n// b]');
  });

  it('leaves blank lines alone', () => {
    expect(run('[a\n\n  \nb]', lineComment())).toBe('[// a\n\n  \n// b]');
    expect(run('[// a\n\n// b]', lineComment())).toBe('[a\n\nb]');
  });

  it('starts a comment on an empty line', () => {
    expect(run('a\n    |\nb', lineComment())).toBe('a\n    // |\nb');
    expect(run('|', lineComment())).toBe('// |');
    expect(run('[\n\n]x', lineComment())).toBeNull();
  });

  it('uses # in GraphQL', () => {
    expect(run('query {\n  [uiapi {\n    x\n  }]\n}', lineComment('#'))).toBe('query {\n  [# uiapi {\n  #   x\n  # }]\n}');
    expect(run('query {\n  [# uiapi {\n  #   x\n  # }]\n}', lineComment('#'))).toBe('query {\n  [uiapi {\n    x\n  }]\n}');
  });

  it('comments SOQL lines', () => {
    expect(run("SELECT Id\nFROM Account\nWHERE Name = 'A'|", lineComment())).toBe("SELECT Id\nFROM Account\n// WHERE Name = 'A'|");
  });

  it('takes the caret along when it is inside the marker', () => {
    const text = '// a\nb';
    expect(show(text, toggleLineComment(text, 1, 1, '//'))).toBe('a\nb|');
  });
});

describe('block comments', () => {
  it('finds them outside strings and line comments', () => {
    const text = "a /* b */ c '/* d' // /* e\n/* f";
    expect(blockComments(text).map((b) => text.slice(b.from, b.to))).toEqual(['/* b */', '/* f']);
    expect(blockComments(text).map((b) => b.closed)).toEqual([true, false]);
  });

  it('wraps the selection, and unwraps it again', () => {
    expect(run('Integer [a = 1;]', toggleBlockComment)).toBe('Integer [/*a = 1;*/]');
    expect(run('Integer [/*a = 1;*/]', toggleBlockComment)).toBe('Integer [a = 1;]');
    expect(run('Integer [ /* a */ ]', toggleBlockComment)).toBe('Integer [  a  ]');
    expect(run('Integer /*[a = 1;]*/', toggleBlockComment)).toBe('Integer [a = 1;]');
    expect(run('[a\nb]', toggleBlockComment)).toBe('[/*a\nb*/]');
  });

  it('adds an empty one at the caret', () => {
    expect(run('a(|);', toggleBlockComment)).toBe('a(/*|*/);');
  });

  it('takes away the one the caret is in', () => {
    expect(run('a(/* x| */);', toggleBlockComment)).toBe('a( x| );');
    expect(run('a /* x\ny| */ b', toggleBlockComment)).toBe('a  x\ny|  b');
    expect(run('a /* open|', toggleBlockComment)).toBe('a  open|');
    // Just outside one, a new one goes in.
    expect(run('/* x */|', toggleBlockComment)).toBe('/* x *//*|*/');
  });
});

describe('duplicate', () => {
  it('copies the line under itself and moves the caret onto the copy', () => {
    expect(run('a\n  b|c\nd', duplicate)).toBe('a\n  bc\n  b|c\nd');
    expect(run('last|', duplicate)).toBe('last\nlast|');
    expect(run('|', duplicate)).toBe('\n|');
  });

  it('copies a selection after itself and selects the copy', () => {
    expect(run('x = [foo];', duplicate)).toBe('x = foo[foo];');
    expect(run('[a\n]b', duplicate)).toBe('a\n[a\n]b');
  });
});

describe('delete lines', () => {
  it('deletes the line and keeps the column on the next one', () => {
    expect(run('one\nt|wo\nthree', deleteLines)).toBe('one\nt|hree');
    expect(run('o|ne\nt', deleteLines)).toBe('t|');
  });

  it('deletes the last line and moves up', () => {
    expect(run('one\nthr|ee', deleteLines)).toBe('one|');
    expect(run('abcdef\nab|c', deleteLines)).toBe('ab|cdef');
    expect(run('o|nly', deleteLines)).toBe('|');
    expect(run('|', deleteLines)).toBeNull();
  });

  it('deletes every line a selection touches', () => {
    expect(run('a\nb[b\nc]c\nd', deleteLines)).toBe('a\nd|');
    expect(run('[a\nb\n]c', deleteLines)).toBe('|c');
  });
});

describe('move lines', () => {
  it('moves the line up or down with the caret', () => {
    expect(run('a\nb|b\nc', (t, s, e) => moveLines(t, s, e, -1))).toBe('b|b\na\nc');
    expect(run('a\nb|b\nc', (t, s, e) => moveLines(t, s, e, 1))).toBe('a\nc\nb|b');
  });

  it("doesn't move past the first or last line", () => {
    expect(run('a|\nb', (t, s, e) => moveLines(t, s, e, -1))).toBeNull();
    expect(run('a\nb|', (t, s, e) => moveLines(t, s, e, 1))).toBeNull();
  });

  it('moves selected lines together and keeps them selected', () => {
    expect(run('x\n[a\nb]\ny', (t, s, e) => moveLines(t, s, e, -1))).toBe('[a\nb]\nx\ny');
    expect(run('x\n[a\nb\n]y', (t, s, e) => moveLines(t, s, e, 1))).toBe('x\ny\n[a\nb]');
    expect(run('[a\n]b\nc', (t, s, e) => moveLines(t, s, e, 1))).toBe('b\n[a\n]c');
  });
});

describe('indent', () => {
  it('indents every selected line, not empty ones', () => {
    expect(run('[a\n\n  b]', (t, s, e) => indentLines(t, s, e, 4))).toBe('[    a\n\n      b]');
    expect(run('x[a\nb]', (t, s, e) => indentLines(t, s, e, 2))).toBe('  x[a\n  b]');
    expect(run('[a\n]b', (t, s, e) => indentLines(t, s, e, 2))).toBe('[  a\n]b');
    expect(run('[\n]', (t, s, e) => indentLines(t, s, e, 2))).toBeNull();
  });

  it('outdents by a level, or by a tab', () => {
    expect(run('[      a\n  b\nc\n\tz]', (t, s, e) => outdentLines(t, s, e, 4))).toBe('[  a\nb\nc\nz]');
    expect(run('    ab|c', (t, s, e) => outdentLines(t, s, e, 4))).toBe('ab|c');
    expect(run('  |  abc', (t, s, e) => outdentLines(t, s, e, 4))).toBe('|abc');
    expect(run('abc|', (t, s, e) => outdentLines(t, s, e, 4))).toBeNull();
  });
});

describe('narrow', () => {
  it('keeps only the part of an edit that changes', () => {
    const text = 'Integer a = 1;\nb';
    const ed = toggleLineComment(text, 3, 3, '//');
    expect(ed && narrow(text, ed)).toEqual({ from: 0, to: 0, text: '// ', start: ed?.start, end: ed?.end });
    const moved = moveLines('a\nb\nc', 2, 2, -1);
    expect(moved && narrow('a\nb\nc', moved)).toMatchObject({ from: 0, to: 3, text: 'b\na' });
    expect(narrow('aaa', { from: 0, to: 3, text: 'aaaa', start: 4, end: 4 })).toMatchObject({ from: 3, to: 3, text: 'a' });
  });
});
