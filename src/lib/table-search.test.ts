import { describe, expect, it } from 'vitest';
import type { Cell } from './soql';
import { filterRows, fold, markParts, matchingIndexes, matchRanges, rowMatches, rowText, searchTerms } from './table-search';

const rows: Cell[][] = [
  ['001A', 'Acme Corp', 'Paris', 125000.5, true, '2026-11-30T09:15:00.000+0000'],
  ['001B', 'García Müller', 'São Paulo', 42, false, null],
  ['001C', 'Globex', 'Cairo', null, null, '{"type":"Text","label":"Region"}'],
];

describe('table search', () => {
  it('folds case and accents without moving positions', () => {
    expect(fold('García Müller')).toBe('garcia muller');
    expect(fold('SÃO PAULO')).toBe('sao paulo');
    expect(fold('Ærøskøbing')).toBe('ærøskøbing');
    // İ lowers to two units; folding keeps it at one.
    expect(fold('İstanbul')).toBe('istanbul');
    expect(fold('İstanbul').length).toBe('İstanbul'.length);
    // Hangul and kana keep their letters.
    expect(fold('한국 が')).toBe('한국 が');
    expect(fold('😀 Ok').length).toBe('😀 Ok'.length);
  });

  it('reads words and quoted phrases as terms', () => {
    expect(searchTerms('')).toEqual([]);
    expect(searchTerms('   ')).toEqual([]);
    expect(searchTerms('Acme  PARIS')).toEqual(['acme', 'paris']);
    expect(searchTerms('"São Paulo" 42')).toEqual(['sao paulo', '42']);
    expect(searchTerms('“closed won”')).toEqual(['closed won']);
    expect(searchTerms('"half typed')).toEqual(['half typed']);
    expect(searchTerms('"')).toEqual([]);
    expect(searchTerms('acme ACME')).toEqual(['acme']);
    expect(searchTerms('a\u0000b')).toEqual(['a', 'b']);
  });

  it('matches cells as shown: text, numbers, booleans, dates and nested values', () => {
    const find = (q: string) => filterRows(rows, searchTerms(q)).map((r) => r[0]);
    expect(find('acme')).toEqual(['001A']);
    expect(find('garcia')).toEqual(['001B']);
    expect(find('são')).toEqual(['001B']);
    expect(find('125000.5')).toEqual(['001A']);
    expect(find('2026-11')).toEqual(['001A']);
    expect(find('true')).toEqual(['001A']);
    expect(find('false')).toEqual(['001B']);
    expect(find('region')).toEqual(['001C']);
    expect(find('001')).toEqual(['001A', '001B', '001C']);
    expect(find('nowhere')).toEqual([]);
  });

  it('needs every term, anywhere in the row, but not across two cells', () => {
    const find = (q: string) => filterRows(rows, searchTerms(q)).map((r) => r[0]);
    expect(find('acme paris')).toEqual(['001A']);
    expect(find('acme cairo')).toEqual([]);
    expect(find('"corp paris"')).toEqual([]);
    expect(find('"acme corp"')).toEqual(['001A']);
    // Empty cells add nothing to search: "null" isn't in the row.
    expect(find('null')).toEqual([]);
  });

  it('gives back the same rows when there is nothing to search', () => {
    expect(filterRows(rows, [])).toBe(rows);
    expect(rowMatches(rows[0], [])).toBe(true);
    expect(matchingIndexes(rows, searchTerms('o'))).toEqual([0, 1, 2]);
    expect(matchingIndexes(rows, searchTerms('globex'))).toEqual([2]);
  });

  it('works out each row once', () => {
    const row: Cell[] = ['Ana', 12];
    const first = rowText(row);
    expect(rowText(row)).toBe(first);
    expect(first).toBe('ana\u000012\u0000');
  });

  it('finds where to mark, joining overlaps', () => {
    expect(matchRanges('Acme Corp', ['acme'])).toEqual([[0, 4]]);
    expect(matchRanges('Acme Corp', ['acme', 'corp'])).toEqual([
      [0, 4],
      [5, 9],
    ]);
    expect(matchRanges('banana', ['ana'])).toEqual([[1, 6]]);
    expect(matchRanges('aaa', ['aa'])).toEqual([[0, 3]]);
    expect(matchRanges('Acme', ['cm', 'acm'])).toEqual([[0, 3]]);
    expect(matchRanges('Acme', [])).toEqual([]);
    expect(matchRanges('', ['a'])).toEqual([]);
  });

  it('marks the original text, accents and case kept', () => {
    expect(markParts('García Müller', searchTerms('garcia muller'))).toEqual([
      { text: 'García', hit: true },
      { text: ' ', hit: false },
      { text: 'Müller', hit: true },
    ]);
    expect(markParts('İstanbul', ['stan'])).toEqual([
      { text: 'İ', hit: false },
      { text: 'stan', hit: true },
      { text: 'bul', hit: false },
    ]);
    expect(markParts('Paris', ['x'])).toEqual([{ text: 'Paris', hit: false }]);
  });

  it('marks only the start of a long cell', () => {
    const long = `${'x'.repeat(50)}acme${'y'.repeat(5000)}acme`;
    const parts = markParts(long, ['acme'], 100);
    expect(parts.filter((p) => p.hit)).toEqual([{ text: 'acme', hit: true }]);
    expect(parts.map((p) => p.text).join('')).toBe(long);
  });

  it('keeps 50,000 rows quick', () => {
    const big: Cell[][] = Array.from({ length: 50_000 }, (_, i) => [`001${i}`, `Company ${i % 97} Müller`, i * 1.5, i % 3 ? null : true, '2026-11-30T00:00:00.000+0000', `City ${i % 13}`]);
    const start = performance.now();
    filterRows(big, searchTerms('company'));
    const indexed = performance.now();
    const hits = filterRows(big, searchTerms('müller "company 42"'));
    const searched = performance.now() - indexed;
    expect(hits.length).toBeGreaterThan(400);
    expect(indexed - start).toBeLessThan(1500);
    // After the first search, each search only reads the rows' cached text.
    expect(searched).toBeLessThan(200);
  });
});
