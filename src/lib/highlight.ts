// Syntax colors for the code editors: Apex (with SOQL in brackets), SOQL and
// GraphQL. A small scanner, not a parser: it only has to tell comments, strings,
// numbers, keywords, types, functions and the like apart, and never fails.

export type Lang = 'apex' | 'soql' | 'graphql';

/**
 * c comment, s string, n number, k keyword, t type, f function, a annotation,
 * b constant (true, false, null, date literals, CONSTANTS), v variable; '' plain.
 */
export type TokenKind = 'c' | 's' | 'n' | 'k' | 't' | 'f' | 'a' | 'b' | 'v' | '';
export type Token = [TokenKind, string];

/** Longer text isn't colored: the editor stays quick. */
export const MAX_HIGHLIGHT = 300_000;

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const APEX_KEYWORDS = words(`abstract after before break catch class continue delete do else enum extends final finally for get global if implements
  insert instanceof interface merge new on override private protected public return set static super switch testmethod this throw transient
  trigger try undelete update upsert virtual void webservice when while with without sharing inherited as user system mode`);
const APEX_TYPES = words('blob boolean date datetime decimal double id integer long object string time list map set sobject');
const CONSTANTS = words('true false null');

const SOQL_KEYWORDS = words(`select from where and or not in includes excludes like order by asc desc nulls first last limit offset group having
  rollup cube with security_enforced user_mode system_mode typeof when then else end for view reference update tracking viewstat all rows
  using scope above below above_or_below at data category find returning`);
const DATE_LITERAL =
  /^(today|yesterday|tomorrow|(last|this|next)_(week|month|quarter|year|fiscal_quarter|fiscal_year)|(last|next)_90_days|(last|next)_n_(days|weeks|months|quarters|years|fiscal_quarters|fiscal_years)|n_(days|weeks|months|quarters|years|fiscal_quarters|fiscal_years)_ago)$/i;

const GRAPHQL_KEYWORDS = words('query mutation subscription fragment on');

const WORD = /[A-Za-z_][A-Za-z0-9_]*/y;
const NUMBER = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[lLdD]?/y;
const SOQL_DATE = /\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/y;
const SPACE = /\s*/y;

function at(re: RegExp, text: string, i: number): string | null {
  re.lastIndex = i;
  const m = re.exec(text);
  return m && m[0] ? m[0] : null;
}

/** A word followed by "(" (spaces allowed) is a call. */
function callAfter(text: string, end: number): boolean {
  SPACE.lastIndex = end;
  SPACE.exec(text);
  return text[SPACE.lastIndex] === '(';
}

const ALL_CAPS = /^[A-Z][A-Z0-9_]+$/;

/** Text in single quotes, with backslash escapes; an unclosed one runs to the end of the line. */
function quoted(text: string, i: number, q: string): number {
  let j = i + 1;
  while (j < text.length && text[j] !== q && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
  return Math.min(text.length, text[j] === q ? j + 1 : j);
}

/** Pushes a token, joining it to the last one when they're the same kind. */
function push(out: Token[], kind: TokenKind, s: string) {
  const last = out[out.length - 1];
  if (last && last[0] === kind) last[1] += s;
  else out.push([kind, s]);
}

/** SOQL (or SOSL) from `i` until `stop` (a "]" closing the Apex brackets) or the end. Returns where it stopped. */
function soql(text: string, i: number, out: Token[], stop: boolean): number {
  let afterFrom = false;
  let depth = 0;
  while (i < text.length) {
    const ch = text[i];
    if (stop && ch === ']' && depth === 0) return i;
    if (ch === '[') depth++;
    else if (ch === ']') depth--;
    if (ch === "'") {
      const j = quoted(text, i, "'");
      push(out, 's', text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const j = text.indexOf('\n', i);
      const end = j < 0 ? text.length : j;
      push(out, 'c', text.slice(i, end));
      i = end;
      continue;
    }
    // Apex takes /* */ comments inside its brackets too.
    if (stop && ch === '/' && text[i + 1] === '*') {
      const j = text.indexOf('*/', i + 2);
      const end = j < 0 ? text.length : j + 2;
      push(out, 'c', text.slice(i, end));
      i = end;
      continue;
    }
    if (ch === ':' && /[A-Za-z_]/.test(text[i + 1] ?? '')) {
      const w = at(WORD, text, i + 1) ?? '';
      push(out, 'v', ':' + w);
      i += 1 + w.length;
      continue;
    }
    const date = /\d/.test(ch) ? at(SOQL_DATE, text, i) : null;
    const num = date ?? (/\d/.test(ch) ? at(NUMBER, text, i) : null);
    if (num) {
      push(out, 'n', num);
      i += num.length;
      continue;
    }
    const w = /[A-Za-z_]/.test(ch) ? at(WORD, text, i) : null;
    if (w) {
      const lower = w.toLowerCase();
      const end = i + w.length;
      let kind: TokenKind = '';
      if (CONSTANTS.has(lower) || DATE_LITERAL.test(w)) kind = 'b';
      else if (SOQL_KEYWORDS.has(lower)) kind = 'k';
      else if (callAfter(text, end)) kind = 'f';
      else if (afterFrom) kind = 't';
      push(out, kind, w);
      afterFrom = lower === 'from' || lower === 'typeof';
      i = end;
      continue;
    }
    if (!/\s/.test(ch) && ch !== ',') afterFrom = false;
    push(out, '', ch);
    i++;
  }
  return i;
}

function apex(text: string, out: Token[]) {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      const j = text.indexOf('\n', i);
      const end = j < 0 ? text.length : j;
      push(out, 'c', text.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const j = text.indexOf('*/', i + 2);
      const end = j < 0 ? text.length : j + 2;
      push(out, 'c', text.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "'") {
      const j = quoted(text, i, "'");
      push(out, 's', text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '@' && /[A-Za-z_]/.test(text[i + 1] ?? '')) {
      const w = at(WORD, text, i + 1) ?? '';
      push(out, 'a', '@' + w);
      i += 1 + w.length;
      continue;
    }
    // [SELECT ...] and [FIND ...] are SOQL and SOSL; other brackets index lists.
    if (ch === '[') {
      SPACE.lastIndex = i + 1;
      SPACE.exec(text);
      const first = at(WORD, text, SPACE.lastIndex)?.toLowerCase();
      push(out, '', '[');
      i++;
      if (first === 'select' || first === 'find') i = soql(text, i, out, true);
      continue;
    }
    const num = /\d/.test(ch) ? at(NUMBER, text, i) : null;
    if (num) {
      push(out, 'n', num);
      i += num.length;
      continue;
    }
    const w = /[A-Za-z_]/.test(ch) ? at(WORD, text, i) : null;
    if (w) {
      const lower = w.toLowerCase();
      const end = i + w.length;
      const capital = w[0] >= 'A' && w[0] <= 'Z';
      let kind: TokenKind = '';
      if (CONSTANTS.has(lower)) kind = 'b';
      else if (APEX_TYPES.has(lower) && (capital || !APEX_KEYWORDS.has(lower))) kind = 't';
      else if (APEX_KEYWORDS.has(lower)) kind = 'k';
      else if (ALL_CAPS.test(w)) kind = 'b';
      else if (callAfter(text, end)) kind = capital && /\bnew\s+$/.test(text.slice(Math.max(0, i - 24), i)) ? 't' : 'f';
      else if (capital) kind = 't';
      push(out, kind, w);
      i = end;
      continue;
    }
    push(out, '', ch);
    i++;
  }
}

function graphql(text: string, out: Token[]) {
  let i = 0;
  // Inside braces, "query" and the like are field names (uiapi { query { ... } }).
  let depth = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (ch === '#') {
      const j = text.indexOf('\n', i);
      const end = j < 0 ? text.length : j;
      push(out, 'c', text.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '"') {
      if (text.startsWith('"""', i)) {
        const j = text.indexOf('"""', i + 3);
        const end = j < 0 ? text.length : j + 3;
        push(out, 's', text.slice(i, end));
        i = end;
      } else {
        const j = quoted(text, i, '"');
        push(out, 's', text.slice(i, j));
        i = j;
      }
      continue;
    }
    if ((ch === '$' || ch === '@') && /[A-Za-z_]/.test(text[i + 1] ?? '')) {
      const w = at(WORD, text, i + 1) ?? '';
      push(out, ch === '$' ? 'v' : 'a', ch + w);
      i += 1 + w.length;
      continue;
    }
    const num = /\d/.test(ch) || (ch === '-' && /\d/.test(text[i + 1] ?? '')) ? at(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y, text, i) : null;
    if (num) {
      push(out, 'n', num);
      i += num.length;
      continue;
    }
    const w = /[A-Za-z_]/.test(ch) ? at(WORD, text, i) : null;
    if (w) {
      const end = i + w.length;
      let kind: TokenKind = '';
      if (CONSTANTS.has(w)) kind = 'b';
      else if (GRAPHQL_KEYWORDS.has(w) && depth === 0) kind = 'k';
      else if (w[0] >= 'A' && w[0] <= 'Z') kind = 't';
      else if (callAfter(text, end)) kind = 'f';
      push(out, kind, w);
      i = end;
      continue;
    }
    push(out, '', ch);
    i++;
  }
}

/** The text cut into colored pieces. Joined, they're the text again. */
export function tokenize(text: string, lang: Lang): Token[] {
  const out: Token[] = [];
  if (lang === 'apex') apex(text, out);
  else if (lang === 'soql') soql(text, 0, out, false);
  else graphql(text, out);
  return out;
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** HTML for the editor's colored layer: spans with classes hl-c, hl-s and so on (styles.css). */
export function highlightHtml(text: string, lang: Lang): string {
  let html = '';
  for (const [kind, s] of tokenize(text, lang)) html += kind ? `<span class="hl-${kind}">${escape(s)}</span>` : escape(s);
  // A last empty line still takes its height, as it does in the text area.
  return text.endsWith('\n') ? `${html} ` : html;
}
