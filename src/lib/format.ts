// Format buttons for the SOQL, GraphQL and Apex editors. Each formatter only
// changes spacing, line breaks and the case of SOQL keywords: quoted values,
// comments and names are kept exactly as written.

import { oneLine, soqlComments, splitTopLevel } from './soql';

/** Format leaves this text as it is, for the reason in the message (shown to the person). */
export class CantFormat extends Error {}

// ---------------------------------------------------------------------------
// SOQL
// ---------------------------------------------------------------------------

const SOQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'WITH', 'GROUP', 'BY', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET', 'FOR', 'VIEW', 'REFERENCE', 'UPDATE', 'USING', 'SCOPE',
  'AND', 'OR', 'NOT', 'IN', 'LIKE', 'INCLUDES', 'EXCLUDES', 'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST', 'NULL', 'TRUE', 'FALSE', 'TYPEOF', 'WHEN', 'THEN', 'ELSE', 'END',
  'ROLLUP', 'CUBE', 'SECURITY_ENFORCED', 'USER_MODE', 'SYSTEM_MODE', 'DATA', 'CATEGORY', 'AT', 'ABOVE', 'BELOW', 'ABOVE_OR_BELOW', 'ALL', 'ROWS',
]);
const CLAUSE_START = new Set(['SELECT', 'FROM', 'WHERE', 'WITH', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET', 'FOR', 'USING']);

interface Piece {
  text: string;
  /** Depth in parentheses, outside quotes. */
  depth: number;
  word: boolean;
  /** Follows a dot, like Name in Owner.Name, so it is a name, never a keyword. */
  afterDot: boolean;
}

/** Splits a one-line query into words, quoted values and symbols, keeping its spaces as pieces. */
function pieces(line: string): Piece[] {
  const out: Piece[] = [];
  let depth = 0;
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === "'") {
      let j = i + 1;
      while (j < line.length && line[j] !== "'") j += line[j] === '\\' ? 2 : 1;
      out.push({ text: line.slice(i, j + 1), depth, word: false, afterDot: false });
      i = j + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j++;
      out.push({ text: line.slice(i, j), depth, word: true, afterDot: line[i - 1] === '.' });
      i = j;
    } else {
      if (c === ')') depth = Math.max(0, depth - 1);
      out.push({ text: c, depth, word: false, afterDot: false });
      if (c === '(') depth++;
      i++;
    }
  }
  return out;
}

const keywordCase = (p: Piece) => (p.word && !p.afterDot && SOQL_KEYWORDS.has(p.text.toUpperCase()) ? p.text.toUpperCase() : p.text);

/**
 * Lays a query out one clause per line, upper-cases its keywords, puts each field
 * on its own line when the list is long, and starts AND and OR conditions on new
 * lines. Subqueries in the field list are laid out the same way, indented.
 */
export function formatSoql(q: string, indent = ''): string {
  // Laid out on new lines, a // comment would lose its place or hide the text after it.
  if (soqlComments(q).length) throw new CantFormat('Format leaves a query with // comments as it is, so no comment gets lost.');
  const line = oneLine(q);
  if (!line) return q;
  const ps = pieces(line);
  // Split into clauses at top-level clause words.
  const clauses: { head: string; body: Piece[] }[] = [];
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    const u = p.text.toUpperCase();
    if (p.word && !p.afterDot && p.depth === 0 && CLAUSE_START.has(u)) {
      let head = u;
      // Two-word clauses: GROUP BY, ORDER BY, USING SCOPE, FOR VIEW / UPDATE / REFERENCE.
      const next = ps.slice(i + 1).find((x) => x.text !== ' ');
      if (next?.word && ((u === 'GROUP' || u === 'ORDER') && next.text.toUpperCase() === 'BY' || (u === 'USING' && next.text.toUpperCase() === 'SCOPE') || (u === 'FOR' && ['VIEW', 'UPDATE', 'REFERENCE'].includes(next.text.toUpperCase())))) {
        head = `${u} ${next.text.toUpperCase()}`;
        i = ps.indexOf(next);
      }
      clauses.push({ head, body: [] });
    } else if (clauses.length) {
      clauses[clauses.length - 1].body.push(p);
    } else {
      // Text before SELECT: not a query we can lay out.
      return q;
    }
  }
  const inner = `${indent}    `;
  const text = (body: Piece[]) => body.map(keywordCase).join('').trim();
  const out: string[] = [];
  for (const c of clauses) {
    if (c.head === 'SELECT') {
      const fields = splitTopLevel(text(c.body)).map((f) => {
        // A subquery: (SELECT ... FROM Contacts)
        const sub = /^\(\s*(select\b[\s\S]*)\)$/i.exec(f);
        return sub ? `(\n${formatSoql(sub[1], `${inner}    `)}\n${inner})` : f;
      });
      const flat = `SELECT ${fields.join(', ')}`;
      if (!flat.includes('\n') && flat.length <= 72) out.push(`${indent}${flat}`);
      else out.push(`${indent}SELECT\n${fields.map((f) => `${inner}${f}`).join(',\n')}`);
    } else if (c.head === 'WHERE' || c.head === 'HAVING') {
      // AND and OR outside parentheses start a new line.
      let cur = '';
      const lines: string[] = [];
      for (const p of c.body) {
        const u = p.text.toUpperCase();
        if (p.word && !p.afterDot && p.depth === 0 && (u === 'AND' || u === 'OR')) {
          lines.push(cur.trim());
          cur = u;
        } else cur += keywordCase(p);
      }
      lines.push(cur.trim());
      out.push(`${indent}${c.head} ${lines[0]}${lines.slice(1).map((l) => `\n${inner}${l}`).join('')}`);
    } else {
      const body = text(c.body);
      out.push(`${indent}${c.head}${body ? ` ${body}` : ''}`);
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// GraphQL
// ---------------------------------------------------------------------------

type GqlKind = 'name' | 'string' | 'comment' | 'punct' | 'value';
interface GqlTok {
  k: GqlKind;
  v: string;
}

function gqlTokens(q: string): GqlTok[] | null {
  const out: GqlTok[] = [];
  let i = 0;
  while (i < q.length) {
    const c = q[i];
    if (/[\s,﻿]/.test(c)) {
      // Commas are optional in GraphQL; inside arguments they are put back.
      i++;
    } else if (c === '#') {
      const end = q.indexOf('\n', i);
      const stop = end < 0 ? q.length : end;
      out.push({ k: 'comment', v: q.slice(i, stop).trimEnd() });
      i = stop;
    } else if (q.startsWith('"""', i)) {
      const end = q.indexOf('"""', i + 3);
      if (end < 0) return null;
      out.push({ k: 'string', v: q.slice(i, end + 3) });
      i = end + 3;
    } else if (c === '"') {
      let j = i + 1;
      while (j < q.length && q[j] !== '"' && q[j] !== '\n') j += q[j] === '\\' ? 2 : 1;
      if (q[j] !== '"') return null;
      out.push({ k: 'string', v: q.slice(i, j + 1) });
      i = j + 1;
    } else if (q.startsWith('...', i)) {
      out.push({ k: 'punct', v: '...' });
      i += 3;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < q.length && /[A-Za-z0-9_]/.test(q[j])) j++;
      out.push({ k: 'name', v: q.slice(i, j) });
      i = j;
    } else if (/[-0-9]/.test(c)) {
      let j = i + 1;
      while (j < q.length && /[0-9.eE+-]/.test(q[j])) j++;
      out.push({ k: 'value', v: q.slice(i, j) });
      i = j;
    } else {
      out.push({ k: 'punct', v: c });
      i++;
    }
  }
  return out;
}

/**
 * Lays a GraphQL document out with one field per line, two-space indents, and
 * arguments kept on the field's line: Account(first: 5, where: { Name: { like: "A%" } }).
 * A blank line goes between operations and fragments. Text that can't be read
 * (an unclosed string) is left as it is.
 */
export function formatGraphql(q: string): string {
  const toks = gqlTokens(q);
  if (!toks || !toks.length) return q;
  const lines: string[] = [];
  let cur = '';
  let indent = 0;
  /** Open brackets inside arguments: (, { and [. */
  const stack: string[] = [];
  let prev: GqlTok | null = null;
  const newline = () => {
    if (cur.trim()) lines.push(cur.trimEnd());
    cur = '';
    prev = null;
  };
  const put = (s: string, space: boolean) => {
    if (!cur) cur = '  '.repeat(indent);
    else if (space) cur += ' ';
    cur += s;
  };
  for (let n = 0; n < toks.length; n++) {
    const tok = toks[n];
    const p = prev as GqlTok | null;
    if (tok.k === 'comment') {
      put(tok.v, true);
      newline();
      continue;
    }
    if (stack.length) {
      // Arguments and variable definitions stay on one line, with commas between items.
      const top = stack[stack.length - 1];
      const next = toks[n + 1];
      const startsValue = tok.k === 'value' || tok.k === 'string' || ['{', '[', '$'].includes(tok.v) || (tok.k === 'name' && next?.v !== ':');
      const comma = !!p && !['(', '{', '[', ':', '$', '=', '@'].includes(p.v) && ((tok.k === 'name' && next?.v === ':') || (tok.v === '$' && top === '(') || (top === '[' && startsValue));
      if (comma) cur += ',';
      const tight = !comma && ((!!p && p.k === 'punct' && ['(', '[', '$', '@'].includes(p.v)) || [')', ']', ':', '!'].includes(tok.v));
      put(tok.v, !tight);
      if (tok.v === '(' || tok.v === '{' || tok.v === '[') stack.push(tok.v);
      else if (tok.v === ')' || tok.v === '}' || tok.v === ']') stack.pop();
      prev = tok;
      continue;
    }
    if (tok.v === '{') {
      put('{', !!cur.trim());
      indent++;
      newline();
      continue;
    }
    if (tok.v === '}') {
      newline();
      indent = Math.max(0, indent - 1);
      put('}', false);
      newline();
      if (indent === 0) lines.push('');
      continue;
    }
    if (tok.v === '(') {
      stack.push('(');
      put('(', false);
      prev = tok;
      continue;
    }
    // In a selection set, each field or fragment starts its own line.
    const joins = p && (p.v === ':' || p.v === '@' || p.v === '...' || (p.k === 'name' && p.v === 'on') || tok.v === '@' || tok.v === ':' || (tok.k === 'name' && tok.v === 'on' && p.v === '...'));
    if (indent > 0 && p && !joins) newline();
    put(tok.v, !!p && tok.v !== ':' && p.v !== '@' && !(p.v === '...' && tok.v !== 'on'));
    prev = tok;
  }
  newline();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Apex
// ---------------------------------------------------------------------------

/**
 * Re-indents Apex by its braces, four spaces a level, and indents lines that
 * continue an open parenthesis or query one level more. Lines are not split or
 * joined, trailing spaces go, and runs of blank lines become one.
 */
export function formatApex(code: string): string {
  const lines = code.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let depth = 0;
  let open = 0; // ( and [ still open
  let block = false; // inside /* */
  let blank = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (++blank <= 1 && out.length) out.push('');
      continue;
    }
    blank = 0;
    if (block) {
      out.push(`${'    '.repeat(depth)}${line.startsWith('*') ? ' ' : ''}${line}`);
      if (line.includes('*/')) block = false;
      continue;
    }
    // Count braces outside strings and comments.
    let opens = 0;
    let closes = 0;
    let leading = 0;
    let seenCode = false;
    let parenAtStart = open;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '/' && line[i + 1] === '/') break;
      if (c === '/' && line[i + 1] === '*') {
        const end = line.indexOf('*/', i + 2);
        if (end < 0) {
          block = true;
          break;
        }
        i = end + 1;
        continue;
      }
      if (c === "'") {
        i++;
        while (i < line.length && line[i] !== "'") i += line[i] === '\\' ? 2 : 1;
        seenCode = true;
        continue;
      }
      if (c === '{') opens++;
      else if (c === '}') {
        if (!seenCode && opens === 0) leading++;
        else if (opens > 0) opens--;
        else closes++;
      } else if (c === '(' || c === '[') open++;
      else if (c === ')' || c === ']') open = Math.max(0, open - 1);
      if (c !== '}' && !/\s/.test(c)) seenCode = true;
    }
    if (/^[)\]]/.test(line)) parenAtStart = Math.max(0, parenAtStart - 1);
    const level = Math.max(0, depth - leading) + (parenAtStart > 0 ? 1 : 0);
    out.push(`${'    '.repeat(level)}${line}`);
    depth = Math.max(0, depth - leading - closes + opens);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}
