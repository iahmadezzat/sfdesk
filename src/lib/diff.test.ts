import { describe, expect, it } from 'vitest';
import { diffTexts, foldRows, lineMarks, splitLines, type DiffRow } from './diff';

const kinds = (rows: DiffRow[]) => rows.map((r) => `${r.kind[0]}${r.a ?? '-'}:${r.b ?? '-'} ${r.text}`);

describe('splitLines', () => {
  it('treats line endings alike and drops the last empty line', () => {
    expect(splitLines('a\r\nb\rc\n')).toEqual(['a', 'b', 'c']);
    expect(splitLines('﻿a')).toEqual(['a']);
    expect(splitLines('')).toEqual([]);
    expect(splitLines('\n')).toEqual(['']);
  });
});

describe('diffTexts', () => {
  it('finds the lines that changed, with line numbers on both sides', () => {
    const d = diffTexts('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n');
    expect(kinds(d.rows)).toEqual(['s1:1 a', 'd2:- b', 'a-:2 B', 's3:3 c', 's4:4 d', 'a-:5 e']);
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.sameText).toBe(false);
  });

  it('says when only line endings differ', () => {
    const d = diffTexts('a\r\nb\r\n', 'a\nb');
    expect(d.sameText).toBe(true);
    expect(d.rows.every((r) => r.kind === 'same')).toBe(true);
  });

  it('handles empty sides', () => {
    expect(kinds(diffTexts('', 'x\ny').rows)).toEqual(['a-:1 x', 'a-:2 y']);
    expect(kinds(diffTexts('x', '').rows)).toEqual(['d1:- x']);
    expect(diffTexts('', '').rows).toEqual([]);
  });

  it('finds a shortest edit in the middle of the file', () => {
    const old = ['public class A {', '  void one() {}', '  void two() {}', '  void three() {}', '}'].join('\n');
    const next = ['public class A {', '  void one() {}', '  void three() {}', '  void four() {}', '}'].join('\n');
    const d = diffTexts(old, next);
    expect(d.removed).toBe(1);
    expect(d.added).toBe(1);
    expect(kinds(d.rows).filter((k) => !k.startsWith('s'))).toEqual(['d3:- ' + '  void two() {}', 'a-:4 ' + '  void four() {}']);
  });

  it('agrees with the texts it compares on random edits', () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 60; round++) {
      const a = Array.from({ length: rand(30) }, () => 'abcde'[rand(5)]);
      const b = Array.from({ length: rand(30) }, () => 'abcde'[rand(5)]);
      const d = diffTexts(a.join('\n'), b.join('\n'));
      expect(d.rows.filter((r) => r.kind !== 'add').map((r) => r.text)).toEqual(a);
      expect(d.rows.filter((r) => r.kind !== 'del').map((r) => r.text)).toEqual(b);
    }
  });

  it('falls back to remove-then-add past the edit limit', () => {
    const d = diffTexts('a\nb\nc', 'x\ny\nz', 2);
    expect(d.rough).toBe(true);
    expect(kinds(d.rows)).toEqual(['d1:- a', 'd2:- b', 'd3:- c', 'a-:1 x', 'a-:2 y', 'a-:3 z']);
  });
});

describe('lineMarks', () => {
  it('marks the words that changed', () => {
    const m = lineMarks('Integer limit = 50;', 'Integer limit = 200;');
    expect(m).toEqual({ prev: [[16, 18]], next: [[16, 19]] });
  });

  it('skips lines with little in common', () => {
    expect(lineMarks('completely different', 'nothing alike here at all')).toBeNull();
  });

  it('marks paired lines inside a diff', () => {
    const d = diffTexts('x = 1;\n', 'x = 2;\n');
    expect(d.rows[0].marks).toEqual([[4, 5]]);
    expect(d.rows[1].marks).toEqual([[4, 5]]);
  });
});

describe('foldRows', () => {
  const lines = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `line ${i + from}`).join('\n');

  it('folds long unchanged stretches, keeping context around changes', () => {
    const old = lines(20);
    const next = old.replace('line 10', 'line ten');
    const blocks = foldRows(diffTexts(old, next).rows, 3);
    expect(blocks.map((b) => `${b.kind}:${b.rows.length}`)).toEqual(['fold:6', 'rows:8', 'fold:7']);
  });

  it('keeps short stretches and unchanged files whole', () => {
    expect(foldRows(diffTexts(lines(5), lines(5)).rows).map((b) => b.kind)).toEqual(['rows']);
    const d = diffTexts('a\nb\nc', 'a\nB\nc');
    expect(foldRows(d.rows).map((b) => `${b.kind}:${b.rows.length}`)).toEqual(['rows:4']);
  });
});
