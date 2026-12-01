// Searching a table of results: which rows hold the text, and where in a cell to
// mark it. Everything is pure. A cell matches as the table shows it: numbers and
// dates as their text, related fields (Owner.Name) as their own columns.

import { cellText, type Cell } from './soql';

const NON_ASCII = /[^\x00-\x7f]/;
const NON_ASCII_ALL = /[^\x00-\x7f]/g;
const bareCache = new Map<string, string>();

/** One lower-case letter without its accent (é → e), or the letter itself when that would take more than one unit. */
function bare(ch: string): string {
  let out = bareCache.get(ch);
  if (out === undefined) {
    const lower = ch.toLowerCase();
    const one = lower.length === 1 ? lower : ch;
    const base = one.normalize('NFD').replace(/[̀-ͯ]/g, '');
    const baseLower = base.toLowerCase();
    out = base.length === 1 && baseLower.length === 1 ? baseLower : one;
    bareCache.set(ch, out);
  }
  return out;
}

/**
 * Text folded for matching: lower case and without accents, so "garcia" finds
 * "García". Each UTF-16 unit stays one unit, so a position in the folded text is
 * the same position in the original.
 */
export function fold(s: string): string {
  const lower = s.toLowerCase();
  // A few letters (like İ) grow when lowered: fold those one by one.
  if (lower.length !== s.length) return s.replace(/[\s\S]/g, bare);
  return NON_ASCII.test(lower) ? lower.replace(NON_ASCII_ALL, bare) : lower;
}

/**
 * The search box's text as terms, folded: each word, or "a phrase" in quotes.
 * A row matches when it holds every term, in any of its cells.
 */
export function searchTerms(text: string): string[] {
  const out: string[] = [];
  // Control characters can't be typed; they also keep a term from spanning two cells.
  const clean = text.replace(/[\u0000-\u001f]/g, ' ');
  for (const m of clean.matchAll(/["“”]([^"“”]*)["“”]?|([^\s"“”]+)/g)) {
    const term = fold((m[1] ?? m[2] ?? '').trim());
    if (term && !out.includes(term)) out.push(term);
  }
  return out;
}

/** Between two cells in a row's search text. No term can hold it, so no match spans two cells. */
const SEP = '\u0000';
const rowCache = new WeakMap<readonly Cell[], string>();

/** All of a row's cells as one folded text, worked out once per row. */
export function rowText(row: readonly Cell[]): string {
  let text = rowCache.get(row);
  if (text === undefined) {
    let joined = '';
    for (const v of row) joined += cellText(v) + SEP;
    text = fold(joined);
    rowCache.set(row, text);
  }
  return text;
}

export function rowMatches(row: readonly Cell[], terms: readonly string[]): boolean {
  if (!terms.length) return true;
  const text = rowText(row);
  for (const term of terms) if (!text.includes(term)) return false;
  return true;
}

/** The rows that hold every term, in their order. With no terms, the rows themselves. */
export function filterRows<R extends readonly Cell[]>(rows: readonly R[], terms: readonly string[]): R[] {
  if (!terms.length) return rows as R[];
  return rows.filter((r) => rowMatches(r, terms));
}

/** Positions of the rows that hold every term, for lists that line up with the rows (like the records behind them). */
export function matchingIndexes(rows: readonly (readonly Cell[])[], terms: readonly string[]): number[] {
  const out: number[] = [];
  rows.forEach((r, i) => {
    if (rowMatches(r, terms)) out.push(i);
  });
  return out;
}

/** How much of a cell's text gets marks. A cell shows far less than this; the rest only shows in its tooltip. */
export const MARK_LIMIT = 2000;
/** Most marks in one cell. */
const MAX_MARKS = 100;

/** Where the terms are in a text: sorted [start, end) ranges, overlapping ones joined. */
export function matchRanges(text: string, terms: readonly string[], limit = MARK_LIMIT): [number, number][] {
  if (!terms.length || !text) return [];
  const hay = fold(text.length > limit ? text.slice(0, limit) : text);
  const found: [number, number][] = [];
  for (const term of terms) {
    for (let at = hay.indexOf(term); at >= 0 && found.length < MAX_MARKS * 4; at = hay.indexOf(term, at + 1)) found.push([at, at + term.length]);
  }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [s, e] of found) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else if (out.length < MAX_MARKS) out.push([s, e]);
  }
  return out;
}

export interface TextPart {
  text: string;
  hit: boolean;
}

/** A cell's text cut into plain and matching parts, for drawing the marks. */
export function markParts(text: string, terms: readonly string[], limit = MARK_LIMIT): TextPart[] {
  const ranges = matchRanges(text, terms, limit);
  if (!ranges.length) return [{ text, hit: false }];
  const out: TextPart[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s > at) out.push({ text: text.slice(at, s), hit: false });
    out.push({ text: text.slice(s, e), hit: true });
    at = e;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}
