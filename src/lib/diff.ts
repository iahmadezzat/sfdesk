// Line diffs for the Deploy & Retrieve comparison: Myers' algorithm over lines,
// then over words inside lines that changed, with long unchanged stretches
// folded away.

export type RowKind = 'same' | 'add' | 'del';

export interface DiffRow {
  kind: RowKind;
  /** Line number on the old side (1-based), or null for an added line. */
  a: number | null;
  /** Line number on the new side (1-based), or null for a removed line. */
  b: number | null;
  text: string;
  /** Parts of the line that changed, as [start, end) offsets, for a line paired with its old or new version. */
  marks?: [number, number][];
}

export type DiffBlock = { kind: 'rows'; rows: DiffRow[] } | { kind: 'fold'; rows: DiffRow[] };

export interface Diff {
  rows: DiffRow[];
  added: number;
  removed: number;
  /** The files differ only in line endings, a byte order mark or the last line break. */
  sameText: boolean;
  /** Too different to line up in reasonable time: shown as all removed, then all added. */
  rough: boolean;
}

/** The lines of a text: Windows and old Mac line breaks count as one, a final line break adds no empty line. */
export function splitLines(text: string): string[] {
  const t = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (!t) return [];
  const lines = t.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

type Step = 0 | 1 | 2; // same, add (from b), del (from a)

/**
 * Myers' shortest edit script between `a` and `b`, as steps. Gives up (null)
 * past `maxD` edits, which keeps time and memory in check on unrelated files.
 */
function myers<T>(a: readonly T[], b: readonly T[], maxD: number): Step[] | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  if (max === 0) return [];
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  // The furthest x on each diagonal after each step d, for diagonals -d..d.
  const snaps: Int32Array[] = [];
  const limit = Math.min(max, maxD);
  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        snaps.push(v.slice(off - d, off + d + 1));
        return backtrack(snaps, n, m);
      }
    }
    snaps.push(v.slice(off - d, off + d + 1));
  }
  return null;
}

function backtrack(snaps: Int32Array[], n: number, m: number): Step[] {
  const out: Step[] = [];
  let x = n;
  let y = m;
  for (let d = snaps.length - 1; d > 0; d--) {
    const prev = snaps[d - 1];
    const at = (k: number) => prev[k + d - 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const pk = down ? k + 1 : k - 1;
    const px = at(pk);
    const py = px - pk;
    // Back along the diagonal to where the edit landed.
    while (down ? y > py + 1 : x > px + 1) {
      out.push(0);
      x--;
      y--;
    }
    if (down) {
      out.push(1);
      y--;
    } else {
      out.push(2);
      x--;
    }
  }
  while (x > 0 && y > 0) {
    out.push(0);
    x--;
    y--;
  }
  return out.reverse();
}

/** Lines past which no line is paired word by word. */
const MAX_MARK_LINE = 2000;

/** Words, runs of spaces and single other characters: what a change inside a line is made of. */
const tokens = (s: string) => s.match(/[A-Za-z0-9_$]+|\s+|[^A-Za-z0-9_$\s]/g) ?? [];

/** The changed parts of `next` against `prev`, or none when the lines have too little in common. */
export function lineMarks(prev: string, next: string): { prev: [number, number][]; next: [number, number][] } | null {
  if (prev.length > MAX_MARK_LINE || next.length > MAX_MARK_LINE) return null;
  const a = tokens(prev);
  const b = tokens(next);
  const steps = myers(a, b, 400);
  if (!steps) return null;
  const pm: [number, number][] = [];
  const nm: [number, number][] = [];
  let i = 0;
  let j = 0;
  let pa = 0;
  let pb = 0;
  let common = 0;
  const add = (list: [number, number][], from: number, to: number) => {
    const last = list[list.length - 1];
    if (last && last[1] === from) last[1] = to;
    else list.push([from, to]);
  };
  for (const s of steps) {
    if (s === 0) {
      common += a[i].trim() ? a[i].length : 0;
      pa += a[i++].length;
      pb += b[j++].length;
    } else if (s === 2) {
      add(pm, pa, pa + a[i].length);
      pa += a[i++].length;
    } else {
      add(nm, pb, pb + b[j].length);
      pb += b[j++].length;
    }
  }
  const longer = Math.max(prev.trim().length, next.trim().length);
  if (!longer || common / longer < 0.4) return null;
  return { prev: pm, next: nm };
}

/**
 * The diff of two texts, old to new. Lines compare without their line endings.
 * `maxD` caps the work on files that share little.
 */
export function diffTexts(oldText: string, newText: string, maxD = 4000): Diff {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  // Common lines at the start and end need no search.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let post = 0;
  while (post < a.length - pre && post < b.length - pre && a[a.length - 1 - post] === b[b.length - 1 - post]) post++;
  const midA = a.slice(pre, a.length - post);
  const midB = b.slice(pre, b.length - post);
  let steps = myers(midA, midB, maxD);
  const rough = steps === null;
  if (!steps) steps = [...midA.map((): Step => 2), ...midB.map((): Step => 1)];
  const rows: DiffRow[] = [];
  for (let i = 0; i < pre; i++) rows.push({ kind: 'same', a: i + 1, b: i + 1, text: a[i] });
  let i = pre;
  let j = pre;
  // Changes are grouped: the removed lines of a stretch, then the added ones.
  let dels: DiffRow[] = [];
  let adds: DiffRow[] = [];
  const flush = () => {
    const pairs = Math.min(dels.length, adds.length);
    for (let p = 0; p < pairs; p++) {
      const m = lineMarks(dels[p].text, adds[p].text);
      if (m) {
        dels[p].marks = m.prev;
        adds[p].marks = m.next;
      }
    }
    rows.push(...dels, ...adds);
    dels = [];
    adds = [];
  };
  for (const s of steps) {
    if (s === 0) {
      flush();
      rows.push({ kind: 'same', a: i + 1, b: j + 1, text: a[i] });
      i++;
      j++;
    } else if (s === 2) {
      dels.push({ kind: 'del', a: i + 1, b: null, text: a[i] });
      i++;
    } else {
      adds.push({ kind: 'add', a: null, b: j + 1, text: b[j] });
      j++;
    }
  }
  flush();
  for (let k = 0; k < post; k++) rows.push({ kind: 'same', a: a.length - post + k + 1, b: b.length - post + k + 1, text: a[a.length - post + k] });
  const added = rows.filter((r) => r.kind === 'add').length;
  const removed = rows.filter((r) => r.kind === 'del').length;
  return { rows, added, removed, sameText: added === 0 && removed === 0, rough };
}

/** The rows with unchanged stretches longer than twice `context` folded away. */
export function foldRows(rows: DiffRow[], context = 3): DiffBlock[] {
  const out: DiffBlock[] = [];
  let run: DiffRow[] = [];
  const push = (kind: DiffBlock['kind'], list: DiffRow[]) => {
    if (!list.length) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.rows.push(...list);
    else out.push({ kind, rows: [...list] });
  };
  const close = (atStart: boolean, atEnd: boolean) => {
    const keepHead = atStart ? 0 : context;
    const keepTail = atEnd ? 0 : context;
    if (run.length > keepHead + keepTail + 1) {
      push('rows', run.slice(0, keepHead));
      push('fold', run.slice(keepHead, run.length - keepTail));
      push('rows', run.slice(run.length - keepTail));
    } else push('rows', run);
    run = [];
  };
  let first = true;
  for (const r of rows) {
    if (r.kind === 'same') run.push(r);
    else {
      close(first, false);
      first = false;
      push('rows', [r]);
    }
  }
  close(first, true);
  // A text with no changes at all stays as it is.
  if (out.length === 1 && out[0].kind === 'fold') return [{ kind: 'rows', rows: out[0].rows }];
  return out;
}
