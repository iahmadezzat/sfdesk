// Line editing for the code editors, the way IntelliJ does it: comment lines in
// and out, block comments, duplicate, delete and move lines, and indent or
// outdent a selection. Pure: each function takes the text and the selection and
// returns one edit plus the selection after it (or null when there's nothing to
// do), so the editor can make it as a single step that Undo takes back.

export interface LineEdit {
  /** The text from `from` to `to` becomes `text`. */
  from: number;
  to: number;
  text: string;
  /** The selection after the edit. */
  start: number;
  end: number;
}

/**
 * The same edit cut down to the part that changes, so Undo puts back only that
 * (and selects only that) rather than the whole run of lines.
 */
export function narrow(text: string, ed: LineEdit): LineEdit {
  const old = text.slice(ed.from, ed.to);
  const n = Math.min(old.length, ed.text.length);
  let a = 0;
  while (a < n && old[a] === ed.text[a]) a++;
  let b = 0;
  while (b < n - a && old[old.length - 1 - b] === ed.text[ed.text.length - 1 - b]) b++;
  return { ...ed, from: ed.from + a, to: ed.to - b, text: ed.text.slice(a, ed.text.length - b) };
}

/** One change inside a run of lines: `del` characters at `at` become `ins`. */
interface Op {
  at: number;
  del: number;
  ins: string;
}

/** Start of the line that holds `pos`. */
export function lineStart(text: string, pos: number): number {
  // lastIndexOf reads a negative start as 0, which would find a line break at 0.
  return pos > 0 ? text.lastIndexOf('\n', pos - 1) + 1 : 0;
}

/** End of the line that holds `pos`, before its line break. */
export function lineEnd(text: string, pos: number): number {
  const eol = text.indexOf('\n', pos);
  return eol < 0 ? text.length : eol;
}

/**
 * The whole lines a selection touches: from the start of its first line to the
 * end of its last. A selection that ends at the very start of a line leaves that
 * line out, as when whole lines are picked by dragging down the left edge.
 */
export function selectedLines(text: string, start: number, end: number): { from: number; to: number } {
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
  return { from: lineStart(text, start), to: lineEnd(text, Math.max(start, last)) };
}

/** Makes the changes in `ops` (in order, not overlapping) to the lines from `from` to `to`. */
function apply(text: string, from: number, to: number, ops: Op[]) {
  let out = '';
  let pos = from;
  for (const op of ops) {
    out += text.slice(pos, op.at) + op.ins;
    pos = op.at + op.del;
  }
  out += text.slice(pos, to);
  /** Where a place in the old text ends up. `after` puts it after text inserted right at it. */
  const map = (p: number, after: boolean): number => {
    let delta = 0;
    for (const op of ops) {
      if (p < op.at || (p === op.at && !after && op.del === 0)) break;
      if (p < op.at + op.del || (p === op.at && op.del > 0)) return op.at + delta + (after ? op.ins.length : 0);
      delta += op.ins.length - op.del;
    }
    return p + delta;
  };
  return { text: out, map };
}

/** Text from `start` to `end` mapped through `ops`: a caret moves past inserted text, a selection keeps it inside. */
function edit(text: string, from: number, to: number, ops: Op[], start: number, end: number): LineEdit {
  const r = apply(text, from, to, ops);
  const caret = start === end;
  const s = r.map(start, caret);
  const e = caret ? s : r.map(end, true);
  return { from, to, text: r.text, start: s, end: e };
}

const indentOf = (line: string) => /^[ \t]*/.exec(line)?.[0].length ?? 0;

/**
 * ⌘/ (Ctrl+/): comments the selected lines out with `marker` (// or #), or back
 * in when every line with text on it already is one. The marker goes at the
 * smallest indent among the lines, followed by a space, and blank lines are left
 * alone. Without a selection the caret then moves down a line, as in IntelliJ,
 * so pressing it again comments the next line.
 */
export function toggleLineComment(text: string, start: number, end: number, marker: string): LineEdit | null {
  const { from, to } = selectedLines(text, start, end);
  const lines = text.slice(from, to).split('\n');
  const filled = lines.filter((l) => l.trim());
  if (!filled.length) {
    // An empty line: start a comment on it, ready to type.
    if (lines.length > 1) return null;
    const at = from + lines[0].length;
    const ins = `${marker} `;
    return { from, to, text: lines[0] + ins, start: at + ins.length, end: at + ins.length };
  }
  const commented = filled.every((l) => l.trimStart().startsWith(marker));
  const col = Math.min(...filled.map(indentOf));
  const ops: Op[] = [];
  let at = from;
  for (const line of lines) {
    if (line.trim()) {
      if (commented) {
        const i = indentOf(line);
        const rest = line.slice(i + marker.length);
        ops.push({ at: at + i, del: marker.length + (rest.startsWith(' ') ? 1 : 0), ins: '' });
      } else {
        ops.push({ at: at + col, del: 0, ins: `${marker} ` });
      }
    }
    at += line.length + 1;
  }
  const out = edit(text, from, to, ops, start, end);
  if (start === end) {
    // Down a line, keeping the column, unless this was the last line.
    const col0 = start - from;
    const next = to + 1;
    if (next <= text.length && lines.length === 1) {
      const nextLen = lineEnd(text, next) - next;
      const delta = out.text.length - (to - from);
      const caret = next + delta + Math.min(col0, nextLen);
      out.start = caret;
      out.end = caret;
    }
  }
  return out;
}

/** Where the /* … *\/ comments are in Apex, outside strings and // comments. An unclosed one runs to the end. */
export function blockComments(text: string): { from: number; to: number; closed: boolean }[] {
  const out: { from: number; to: number; closed: boolean }[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "'") {
      i++;
      while (i < text.length && text[i] !== "'" && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      i = lineEnd(text, i);
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const to = close < 0 ? text.length : close + 2;
      out.push({ from: i, to, closed: close >= 0 });
      i = to;
    } else i++;
  }
  return out;
}

/**
 * ⌥⌘/ (Ctrl+Shift+/): wraps the selection in /* *\/, or unwraps it when it
 * already is one. With no selection, takes away the block comment the caret is
 * in, or adds an empty one with the caret inside.
 */
export function toggleBlockComment(text: string, start: number, end: number): LineEdit | null {
  if (start === end) {
    const inside = blockComments(text).find((b) => b.from < start && (start < b.to || !b.closed));
    if (inside) {
      const ops: Op[] = [{ at: inside.from, del: 2, ins: '' }];
      if (inside.closed) ops.push({ at: inside.to - 2, del: 2, ins: '' });
      return edit(text, inside.from, inside.to, ops, start, end);
    }
    return { from: start, to: end, text: '/**/', start: start + 2, end: start + 2 };
  }
  const sel = text.slice(start, end);
  const lead = sel.length - sel.trimStart().length;
  const trail = sel.length - sel.trimEnd().length;
  const inner = sel.trim();
  if (inner.length >= 4 && inner.startsWith('/*') && inner.endsWith('*/')) {
    const s = start + lead;
    const e = end - trail;
    return { from: s, to: e, text: inner.slice(2, -2), start, end: end - 4 };
  }
  if (text.slice(start - 2, start) === '/*' && text.slice(end, end + 2) === '*/') {
    return { from: start - 2, to: end + 2, text: sel, start: start - 2, end: end - 2 };
  }
  return { from: start, to: end, text: `/*${sel}*/`, start, end: end + 4 };
}

/**
 * ⌘D (Ctrl+D): with no selection, a copy of the line goes under it and the caret
 * moves onto the copy. A selection is copied right after itself, and the copy is
 * selected, so pressing it again adds another.
 */
export function duplicate(text: string, start: number, end: number): LineEdit {
  if (start !== end) {
    const sel = text.slice(start, end);
    return { from: end, to: end, text: sel, start: end, end: end + sel.length };
  }
  const from = lineStart(text, start);
  const to = lineEnd(text, start);
  const line = text.slice(from, to);
  const caret = start + line.length + 1;
  return { from: to, to, text: `\n${line}`, start: caret, end: caret };
}

/** ⌘⌫ on a Mac: deletes the lines the selection touches. The caret stays in its column on the line that moves up. */
export function deleteLines(text: string, start: number, end: number): LineEdit | null {
  if (!text) return null;
  const { from, to } = selectedLines(text, start, end);
  const col = start - lineStart(text, start);
  if (to < text.length) {
    // The line break after the lines goes too; the next line moves up to `from`.
    const next = text.slice(to + 1, lineEnd(text, to + 1));
    const caret = from + Math.min(col, next.length);
    return { from, to: to + 1, text: '', start: caret, end: caret };
  }
  if (from > 0) {
    // The last lines: the line break before them goes, and the caret moves up.
    const prevStart = lineStart(text, from - 1);
    const caret = prevStart + Math.min(col, from - 1 - prevStart);
    return { from: from - 1, to, text: '', start: caret, end: caret };
  }
  return { from, to, text: '', start: 0, end: 0 };
}

/** ⌥⇧↑ / ⌥⇧↓ (Alt+Shift+↑/↓): moves the lines the selection touches up or down one line, selection and all. */
export function moveLines(text: string, start: number, end: number, dir: -1 | 1): LineEdit | null {
  const { from, to } = selectedLines(text, start, end);
  const block = text.slice(from, to);
  if (dir < 0) {
    if (from === 0) return null;
    const prevStart = lineStart(text, from - 1);
    const prev = text.slice(prevStart, from - 1);
    const shift = prev.length + 1;
    return { from: prevStart, to, text: `${block}\n${prev}`, start: start - shift, end: end - shift };
  }
  if (to >= text.length) return null;
  const nextEnd = lineEnd(text, to + 1);
  const next = text.slice(to + 1, nextEnd);
  const shift = next.length + 1;
  return { from, to: nextEnd, text: `${next}\n${block}`, start: start + shift, end: Math.min(text.length, end + shift) };
}

/** Tab with a selection: indents every line it touches by `size` spaces. Empty lines stay empty. */
export function indentLines(text: string, start: number, end: number, size: number): LineEdit | null {
  const { from, to } = selectedLines(text, start, end);
  const pad = ' '.repeat(size);
  const ops: Op[] = [];
  let at = from;
  for (const line of text.slice(from, to).split('\n')) {
    if (line) ops.push({ at, del: 0, ins: pad });
    at += line.length + 1;
  }
  if (!ops.length) return null;
  const r = apply(text, from, to, ops);
  // The selection grows to keep whole lines whole: a start at the line's start stays there.
  return { from, to, text: r.text, start: r.map(start, start !== lineStart(text, start)), end: r.map(end, true) };
}

/** Shift+Tab: takes one level (`size` spaces, or a tab) off every line the selection touches. */
export function outdentLines(text: string, start: number, end: number, size: number): LineEdit | null {
  const { from, to } = selectedLines(text, start, end);
  const ops: Op[] = [];
  let at = from;
  for (const line of text.slice(from, to).split('\n')) {
    const n = line.startsWith('\t') ? 1 : Math.min(size, /^ */.exec(line)?.[0].length ?? 0);
    if (n) ops.push({ at, del: n, ins: '' });
    at += line.length + 1;
  }
  if (!ops.length) return null;
  const r = apply(text, from, to, ops);
  return { from, to, text: r.text, start: r.map(start, false), end: r.map(end, false) };
}
