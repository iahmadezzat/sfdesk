// Checks SOQL while it is typed, the way Salesforce would when it runs:
// repeated fields, missing or extra commas, misspelled keywords, unclosed
// parentheses and quotes, values in the wrong form, and (once their describes
// are in) objects, fields and relationships that don't exist. Most problems
// come with a one-click fix. Pure: no network, no React.

import type { FieldInfo, ObjectInfo } from './soql';
import type { DescribeLookup } from './soql-complete';

export interface TextEdit {
  from: number;
  to: number;
  text: string;
}

export interface Problem {
  from: number;
  to: number;
  severity: 'error' | 'warning';
  message: string;
  fix?: { label: string; edits: TextEdit[] };
  /** Fixed by itself before a run, because Salesforce would refuse it and the fix is certain. */
  auto?: 'duplicate' | 'semicolon';
  /** Something still to be typed, like FROM or a closing quote. Shown when Run is pressed, not while typing. */
  incomplete?: boolean;
}

export interface LintOptions {
  describe?: DescribeLookup;
  /** Every object in the org, to catch a misspelled FROM. Leave out when unknown, and for the Tooling API. */
  objects?: readonly string[] | null;
}

export interface Lint {
  problems: Problem[];
  /** Objects to describe so their fields can be checked. */
  need: string[];
}

export const DATE_LITERALS: readonly string[] = [
  'YESTERDAY', 'TODAY', 'TOMORROW', 'LAST_WEEK', 'THIS_WEEK', 'NEXT_WEEK', 'LAST_MONTH', 'THIS_MONTH', 'NEXT_MONTH', 'LAST_90_DAYS', 'NEXT_90_DAYS',
  'THIS_QUARTER', 'LAST_QUARTER', 'NEXT_QUARTER', 'THIS_YEAR', 'LAST_YEAR', 'NEXT_YEAR', 'THIS_FISCAL_QUARTER', 'LAST_FISCAL_QUARTER', 'NEXT_FISCAL_QUARTER',
  'THIS_FISCAL_YEAR', 'LAST_FISCAL_YEAR', 'NEXT_FISCAL_YEAR',
];

/** Date literals that take a number, like LAST_N_DAYS:30. */
export const DATE_N: readonly string[] = [
  'LAST_N_DAYS', 'NEXT_N_DAYS', 'N_DAYS_AGO', 'LAST_N_WEEKS', 'NEXT_N_WEEKS', 'N_WEEKS_AGO', 'LAST_N_MONTHS', 'NEXT_N_MONTHS', 'N_MONTHS_AGO',
  'LAST_N_QUARTERS', 'NEXT_N_QUARTERS', 'N_QUARTERS_AGO', 'LAST_N_YEARS', 'NEXT_N_YEARS', 'N_YEARS_AGO', 'LAST_N_FISCAL_QUARTERS', 'NEXT_N_FISCAL_QUARTERS',
  'N_FISCAL_QUARTERS_AGO', 'LAST_N_FISCAL_YEARS', 'NEXT_N_FISCAL_YEARS', 'N_FISCAL_YEARS_AGO',
];

/** Functions as Salesforce writes them. */
const FUNCTION_NAMES = [
  'COUNT', 'COUNT_DISTINCT', 'SUM', 'AVG', 'MIN', 'MAX', 'FIELDS', 'toLabel', 'FORMAT', 'convertCurrency', 'convertTimezone', 'GROUPING', 'ROLLUP', 'CUBE',
  'CALENDAR_MONTH', 'CALENDAR_QUARTER', 'CALENDAR_YEAR', 'DAY_IN_MONTH', 'DAY_IN_WEEK', 'DAY_IN_YEAR', 'DAY_ONLY', 'FISCAL_MONTH', 'FISCAL_QUARTER', 'FISCAL_YEAR',
  'HOUR_IN_DAY', 'WEEK_IN_MONTH', 'WEEK_IN_YEAR', 'DISTANCE', 'GEOLOCATION',
];
const FUNCTIONS = new Set(FUNCTION_NAMES.map((f) => f.toUpperCase()));
const AGGREGATES = new Set(['COUNT', 'COUNT_DISTINCT', 'SUM', 'AVG', 'MIN', 'MAX']);

/** The order clauses must come in. */
const CLAUSE_ORDER = new Map(['SELECT', 'FROM', 'USING', 'WHERE', 'WITH', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET', 'FOR'].map((c, i) => [c, i]));
const clauseName = (u: string) => (u === 'GROUP' ? 'GROUP BY' : u === 'ORDER' ? 'ORDER BY' : u === 'USING' ? 'USING SCOPE' : u);
const AFTER_OBJECT = ['USING', 'WHERE', 'WITH', 'GROUP', 'ORDER', 'LIMIT', 'OFFSET', 'FOR'];
const COMPARE = new Set(['=', '!=', '<>', '<', '<=', '>', '>=']);
const TEXT_TYPES = new Set(['string', 'textarea', 'picklist', 'multipicklist', 'email', 'phone', 'url', 'id', 'reference', 'combobox', 'encryptedstring']);
const NUMBER_TYPES = new Set(['int', 'double', 'currency', 'percent', 'long']);
/** A currency amount in a multi-currency org, like USD5000. */
const CURRENCY = /^[A-Za-z]{3}-?\d+(\.\d+)?$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})$/;
const SCOPES = ['delegated', 'everything', 'mine', 'mine_and_my_groups', 'my_territory', 'my_team_territory', 'team'];

type Kind = 'word' | 'num' | 'date' | 'str' | 'dq' | 'op' | 'punct';
interface Tok {
  k: Kind;
  v: string;
  u: string;
  s: number;
  e: number;
  closed?: boolean;
}

const DATE_RE = /\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})?)?/y;

function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  const push = (k: Kind, s: number, e: number, closed?: boolean) => {
    const v = text.slice(s, e);
    out.push({ k, v, u: v.toUpperCase(), s, e, closed });
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      // A comment: sfDesk takes it out before the query runs.
      const eol = text.indexOf('\n', i);
      i = eol < 0 ? text.length : eol;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /\w/.test(text[j])) j++;
      push('word', i, j);
      i = j;
      continue;
    }
    const signed = (c === '-' || c === '+') && /\d/.test(text[i + 1] ?? '');
    if (/\d/.test(c) || signed) {
      DATE_RE.lastIndex = i;
      const d = signed ? null : DATE_RE.exec(text);
      if (d) {
        push('date', i, i + d[0].length);
        i += d[0].length;
        continue;
      }
      let j = i + 1;
      while (j < text.length && /[\d.]/.test(text[j])) j++;
      if (/[A-Za-z_]/.test(text[j] ?? '')) {
        // Like a record Id without quotes: 001xx000003DGb2AAA.
        while (j < text.length && /\w/.test(text[j])) j++;
        push('word', i, j);
      } else push('num', i, j);
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      const closed = j < text.length;
      const e = closed ? j + 1 : text.length;
      push(c === "'" ? 'str' : 'dq', i, e, closed);
      i = e;
      continue;
    }
    if (/[=!<>]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[=!<>]/.test(text[j])) j++;
      push('op', i, j);
      i = j;
      continue;
    }
    if ((c === '&' || c === '|') && text[i + 1] === c) {
      push('op', i, i + 2);
      i += 2;
      continue;
    }
    push('punct', i, i + 1);
    i++;
  }
  return out;
}

/** Edits between two words, counting a swap of neighbours (FORM, FROM) as one. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The keyword a word is a likely typo of, or null. */
function nearKeyword(word: string, list: readonly string[]): string | null {
  const w = word.toUpperCase();
  if (w.length < 2 || /[^A-Z_]/.test(w)) return null;
  let best: string | null = null;
  let bestD = Infinity;
  for (const k of list) {
    if (k === w) return null;
    const max = k.length >= 5 ? 2 : 1;
    if (k.length <= 2 && w[0] !== k[0]) continue;
    if (Math.abs(k.length - w.length) > max) continue;
    const d = editDistance(w, k);
    // A tie goes to the keyword with the same first letter: DSC is DESC, not ASC.
    const score = d + (w[0] === k[0] ? 0 : 0.5);
    if (d <= max && score < bestD) {
      best = k;
      bestD = score;
    }
  }
  return best;
}

/** The name a misspelled field, object or value most likely meant, or null. */
export function closestName(word: string, names: Iterable<string>): string | null {
  const w = word.toLowerCase();
  if (!w) return null;
  let best: string | null = null;
  let bestScore = Infinity;
  for (const n of names) {
    const l = n.toLowerCase();
    if (l === w) return n;
    let score: number;
    if (l === `${w}__c` || l === `${w}__r`) score = 0.5;
    else {
      const max = w.length <= 4 ? 1 : w.length <= 8 ? 2 : 3;
      if (Math.abs(l.length - w.length) > max) continue;
      const d = editDistance(w, l);
      if (d > max) continue;
      score = d + (l[0] === w[0] ? 0 : 0.5);
    }
    if (score < bestScore) {
      best = n;
      bestScore = score;
    }
  }
  return best;
}

/** A keyword in the case the person types in: from, From or FROM. */
function inCase(keyword: string, like: string): string {
  if (like === like.toLowerCase()) return keyword.toLowerCase();
  if (like.length > 1 && like[0] === like[0].toUpperCase() && like.slice(1) === like.slice(1).toLowerCase()) return keyword[0] + keyword.slice(1).toLowerCase();
  return keyword;
}

const eq = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

interface Scope {
  start: number;
  end: number;
  parent: Scope | null;
  /** A subquery in SELECT, which reads a child relationship rather than an object. */
  child: boolean;
  object: number | null;
  alias: string | null;
  info?: ObjectInfo | null;
  aggregate: boolean;
  /** Aliases given in SELECT, which GROUP BY, HAVING and ORDER BY may use. */
  aliases: Set<string>;
  /** A FIELDS(ALL) or FIELDS(CUSTOM) call, which needs LIMIT 200 or less. */
  fieldsAll: number | null;
}

interface Item {
  s: number;
  e: number;
  comma: number | null;
}

/** Thrown to read the query again once a misspelled keyword has been taken as the keyword it was meant to be. */
class Again {}

export function lintSoql(text: string, opts: LintOptions = {}): Lint {
  const toks = tokenize(text);
  const need = new Set<string>();
  if (!toks.length) return { problems: [], need: [] };

  const problem = (list: Problem[], from: Tok, to: Tok, message: string, more: Partial<Problem> = {}) => list.push({ from: from.s, to: to.e, severity: 'error', message, ...more });
  const change = (t: Tok, text: string, label = `Change to ${text}`) => ({ label, edits: [{ from: t.s, to: t.e, text }] });
  const insert = (at: number, text: string, label: string) => ({ label, edits: [{ from: at, to: at, text }] });

  // Quotes and parentheses first: until they pair up, nothing after them reads reliably.
  const structural: Problem[] = [];
  for (const t of toks) {
    if ((t.k !== 'str' && t.k !== 'dq') || t.closed) continue;
    const eol = text.indexOf('\n', t.s);
    const at = text.slice(0, eol < 0 ? text.length : eol).trimEnd().length;
    structural.push({ from: t.s, to: Math.max(t.s + 1, at), severity: 'error', message: 'This text has no closing quote.', fix: insert(at, t.v[0], 'Close the quote'), incomplete: eol < 0 });
  }
  const match = new Map<number, number>();
  const stack: number[] = [];
  toks.forEach((t, i) => {
    if (t.k !== 'punct') return;
    if (t.v === '(') stack.push(i);
    else if (t.v === ')') {
      const open = stack.pop();
      if (open === undefined) problem(structural, t, t, 'This ) has no ( before it.', { fix: change(t, '', 'Remove it') });
      else match.set(open, i);
    }
  });
  for (const i of stack) problem(structural, toks[i], toks[i], 'This ( is never closed.', { incomplete: true });
  if (structural.length) return { problems: structural, need: [] };

  let end = toks.length;
  const semicolon: Problem[] = [];
  if (toks[end - 1].v === ';' && toks[end - 1].k === 'punct') {
    end--;
    problem(semicolon, toks[end], toks[end], "SOQL doesn't end with a semicolon.", { fix: change(toks[end], '', 'Remove it'), auto: 'semicolon' });
  }
  const lastTok = end - 1;
  /** A keyword to add, in the case the query is written in. */
  const kwCase = (keyword: string) => inCase(keyword, toks[0].v);
  const isLast = (i: number) => i >= lastTok;

  const fixed = new Map<number, string>();
  const typos: Problem[] = [];
  let problems: Problem[] = [];

  const U = (i: number) => fixed.get(i) ?? toks[i]?.u ?? '';
  const isWord = (i: number) => toks[i]?.k === 'word';
  const isPunct = (i: number, v: string) => toks[i]?.k === 'punct' && toks[i].v === v;
  const dotAdj = (i: number) => isPunct(i - 1, '.') || isPunct(i + 1, '.');
  const add = (from: Tok, to: Tok, message: string, more: Partial<Problem> = {}) => problem(problems, from, to, message, more);
  const show = (t: Tok) => (t.k === 'str' ? `the text ${t.v}` : `“${t.v}”`);
  const unexpected = (i: number) => {
    const t = toks[i];
    if (t.k === 'dq') return doubleQuotes(t);
    if (t.k === 'op' && (t.v === '&&' || t.v === '||')) {
      const w = t.v === '&&' ? 'AND' : 'OR';
      return add(t, t, `Use ${w} to join conditions.`, { fix: change(t, w) });
    }
    add(t, t, `${show(t)[0].toUpperCase()}${show(t).slice(1)} doesn't belong here.`, { incomplete: isLast(i) });
  };
  const doubleQuotes = (t: Tok) => {
    // Keeps the text's escapes, drops the one a " needed and adds one before each bare '.
    const inner = t.v.slice(1, -1).replace(/\\([\s\S])|'/g, (m, c?: string) => (c === undefined ? "\\'" : c === '"' ? '"' : m));
    add(t, t, 'Use single quotes for text in SOQL.', { fix: change(t, `'${inner}'`, 'Use single quotes') });
  };
  /** Takes a misspelled keyword as the keyword and reads the query again. */
  const typo = (i: number, keyword: string) => {
    if (fixed.has(i)) return;
    const t = toks[i];
    const right = inCase(keyword, t.v);
    fixed.set(i, keyword);
    typos.push({ from: t.s, to: t.e, severity: 'error', message: `Did you mean ${keyword}?`, fix: change(t, right) });
    throw new Again();
  };
  const describe = (name: string): ObjectInfo | null => {
    if (!opts.describe) return null;
    const d = opts.describe(name);
    if (d === undefined) {
      need.add(name);
      return null;
    }
    return d === 'loading' || d === 'error' ? null : d;
  };
  const knownObject = (name: string) => !opts.objects?.length || opts.objects.some((n) => eq(n, name));

  /** Fields split at commas outside parentheses, keeping TYPEOF … END together. */
  const splitItems = (a: number, b: number, typeOf = false): Item[] => {
    const out: Item[] = [];
    let s = a;
    let comma: number | null = null;
    for (let i = a; i < b; i++) {
      if (isPunct(i, '(')) {
        i = match.get(i) as number;
      } else if (typeOf && isWord(i) && U(i) === 'TYPEOF') {
        while (i < b && U(i) !== 'END') i = isPunct(i, '(') ? (match.get(i) as number) + 1 : i + 1;
      } else if (isPunct(i, ',')) {
        out.push({ s, e: i, comma });
        comma = i;
        s = i + 1;
      }
    }
    out.push({ s, e: b, comma });
    return out;
  };

  /** Reads Owner.Manager.Name: the word tokens, and where the path ends. */
  const readPath = (i: number, e: number) => {
    const words = [i];
    let j = i + 1;
    let dangling = false;
    while (j < e && isPunct(j, '.')) {
      if (j + 1 < e && isWord(j + 1)) {
        words.push(j + 1);
        j += 2;
      } else {
        dangling = true;
        j++;
        break;
      }
    }
    return { words, next: j, dangling };
  };

  /** A field path followed by an operator: the start of a condition. */
  const startsCondition = (i: number, e: number) => {
    if (!isWord(i)) return false;
    const { next, dangling } = readPath(i, e);
    if (dangling || next >= e) return false;
    const n = toks[next];
    return n.k === 'op' || (n.k === 'word' && ['LIKE', 'IN', 'INCLUDES', 'EXCLUDES', 'NOT'].includes(U(next)));
  };

  const extraComma = (items: Item[], k: number, b: number, scope: Scope) => {
    const last = k === items.length - 1;
    const at = last ? items[k].comma : items[k + 1].comma;
    if (at === null) return;
    const t = toks[at];
    const before = last && b < scope.end && isWord(b) && CLAUSE_ORDER.has(U(b)) ? ` before ${clauseName(U(b))}` : '';
    add(t, t, last || k === 0 ? `Remove this comma${before}.` : 'Remove the extra comma.', { fix: change(t, '', 'Remove it'), incomplete: last && isLast(at) });
  };

  const infoOf = (sc: Scope): ObjectInfo | null => {
    if (sc.info !== undefined) return sc.info;
    sc.info = null;
    if (sc.object === null) return null;
    const name = toks[sc.object].v;
    if (sc.child) {
      const p = sc.parent ? infoOf(sc.parent) : null;
      const rel = p?.childRelationships?.find((r) => eq(r.relationshipName, name));
      sc.info = rel ? describe(rel.childSObject) : null;
    } else if (knownObject(name)) sc.info = describe(name);
    return sc.info;
  };

  const isFieldOf = (info: ObjectInfo | null, word: string) => !!info?.fields.some((f) => eq(f.name, word) || eq(f.relationshipName, word));

  /** Checks a field path against the describes, following relationships. Returns the field, if it is known. */
  const checkPath = (sc: Scope, words: number[]): FieldInfo | null => {
    let info = infoOf(sc);
    if (!info) return null;
    let steps = words;
    if (steps.length > 1 && eq(toks[steps[0]].v, sc.alias)) steps = steps.slice(1);
    else if (steps.length > 1 && eq(toks[steps[0]].v, info.name) && !info.fields.some((f) => eq(f.relationshipName, info?.name))) steps = steps.slice(1);
    for (let k = 0; k < steps.length - 1; k++) {
      const t = toks[steps[k]];
      // Sharing access, which no describe lists.
      if (eq(t.v, 'UserRecordAccess')) return null;
      const f: FieldInfo | undefined = info.fields.find((x) => eq(x.relationshipName, t.v));
      if (!f) {
        const lookup = info.fields.find((x) => eq(x.name, t.v) && x.relationshipName);
        if (lookup?.relationshipName) {
          add(t, t, `Use ${lookup.relationshipName} to reach fields of the related record.`, { fix: change(t, lookup.relationshipName) });
        } else {
          const s = closestName(t.v, info.fields.map((x) => x.relationshipName).filter((x): x is string => !!x));
          add(t, t, `${info.name} has no relationship ${t.v}.${s ? ` Did you mean ${s}?` : ''}`, { fix: s ? change(t, s) : undefined, incomplete: isLast(steps[k]) });
        }
        return null;
      }
      const refs = f.referenceTo ?? [];
      // A lookup to several objects (like Owner or What) can't be checked further.
      if (refs.length !== 1) return null;
      info = describe(refs[0]);
      if (!info) return null;
    }
    const last = steps[steps.length - 1];
    const t = toks[last];
    const field = info.fields.find((f) => eq(f.name, t.v));
    if (field) return field;
    const rel = info.fields.find((f) => eq(f.relationshipName, t.v) && f.referenceTo?.length);
    if (rel) {
      add(t, t, `${t.v} is a relationship. Use ${rel.name} for its Id, or ${t.v}.Name for one of its fields.`, { fix: change(t, rel.name), incomplete: isLast(last) });
      return null;
    }
    const s = closestName(t.v, info.fields.map((f) => f.name));
    add(t, t, `${info.name} has no field ${t.v}.${s ? ` Did you mean ${s}?` : ''}`, { fix: s ? change(t, s) : undefined, incomplete: isLast(last) });
    return null;
  };

  /** A function call: its name, and the fields it is given. */
  const call = (sc: Scope, i: number) => {
    const t = toks[i];
    const open = i + 1;
    const close = match.get(open) as number;
    const u = U(i);
    if (!FUNCTIONS.has(u)) {
      const s = closestName(t.v, FUNCTION_NAMES);
      add(t, t, `SOQL has no function ${t.v}.${s ? ` Did you mean ${s}?` : ''}`, { fix: s ? change(t, s) : undefined });
      return;
    }
    if (u === 'FIELDS') {
      const arg = open + 1;
      const kinds = ['ALL', 'STANDARD', 'CUSTOM'];
      if (close === arg + 1 && kinds.includes(U(arg))) {
        if (U(arg) !== 'STANDARD') sc.fieldsAll = i;
        return;
      }
      const s = close === arg + 1 && isWord(arg) ? nearKeyword(toks[arg].v, kinds) : null;
      add(t, toks[close], 'FIELDS takes ALL, STANDARD or CUSTOM.', { fix: s ? change(toks[arg], s) : undefined });
      return;
    }
    if (u === 'GEOLOCATION') return;
    for (const arg of splitItems(open + 1, close)) {
      if (arg.s >= arg.e || !isWord(arg.s)) continue;
      if (isPunct(arg.s + 1, '(') && arg.s + 1 < arg.e) call(sc, arg.s);
      else {
        const p = readPath(arg.s, arg.e);
        if (p.next === arg.e && !p.dangling) checkPath(sc, p.words);
      }
    }
  };

  const dangling = (words: number[]) => {
    const t = toks[words[words.length - 1]];
    add(t, t, `Add a field after ${t.v}.`, { incomplete: isLast(words[words.length - 1] + 1) });
  };

  const missingComma = (i: number) => {
    const t = toks[i];
    add(t, t, `Add a comma before ${t.v}.`, { fix: insert(toks[i - 1].e, ',', 'Add the comma') });
  };

  const selectItem = (sc: Scope, it: Item, seen: Set<string>) => {
    let i = it.s;
    const e = it.e;
    const t = toks[i];
    if (isPunct(i, '*')) {
      add(t, t, 'SOQL has no *. Name the fields, or use FIELDS(STANDARD).', { fix: change(t, 'FIELDS(STANDARD)', 'Use FIELDS(STANDARD)') });
      i++;
    } else if (isPunct(i, '(')) {
      const close = match.get(i) as number;
      if (U(i + 1) === 'SELECT') analyze({ start: i + 1, end: close, parent: sc, child: true, object: null, alias: null, aggregate: false, aliases: new Set(), fieldsAll: null });
      else unexpected(i);
      i = close + 1;
    } else if (isWord(i) && U(i) === 'TYPEOF') {
      return;
    } else if (isWord(i) && isPunct(i + 1, '(') && i + 1 < e) {
      call(sc, i);
      i = (match.get(i + 1) as number) + 1;
      if (i < e && isWord(i) && !dotAdj(i)) {
        sc.aliases.add(toks[i].u);
        i++;
      }
    } else if (isWord(i)) {
      const p = readPath(i, e);
      if (p.dangling) return dangling(p.words);
      checkPath(sc, p.words);
      i = p.next;
      // In a GROUP BY query a field can have an alias: SELECT Industry ind, COUNT(Id) FROM Account GROUP BY Industry.
      if (i < e && isWord(i) && !isPunct(i + 1, '.') && sc.aggregate && !isFieldOf(infoOf(sc), toks[i].v)) {
        sc.aliases.add(toks[i].u);
        i++;
      } else {
        let key = p.words.map((w) => toks[w].v.toLowerCase());
        if (key.length > 1 && eq(key[0], sc.alias)) key = key.slice(1);
        const k = key.join('.');
        if (seen.has(k)) {
          const from = toks[it.comma !== null ? it.comma - 1 : it.s - 1];
          const last = toks[p.words[p.words.length - 1]];
          add(t, last, `${text.slice(t.s, last.e)} is already in the list. Salesforce won't run a query that reads a field twice.`, {
            fix: { label: 'Remove it', edits: [{ from: from.e, to: last.e, text: '' }] },
            auto: 'duplicate',
          });
        } else seen.add(k);
      }
    } else {
      if (t.k === 'dq') return doubleQuotes(t);
      add(t, t, `SELECT lists fields, not ${t.k === 'str' || t.k === 'num' || t.k === 'date' ? 'values' : show(t)}.`);
      return;
    }
    if (i < e) {
      if (isWord(i) || isPunct(i, '(') || isPunct(i, '*')) {
        missingComma(i);
        selectItem(sc, { s: i, e, comma: null }, seen);
      } else unexpected(i);
    }
  };

  /** WHERE and HAVING: conditions joined by AND and OR, in parentheses or not. */
  const conditions = (sc: Scope, kw: number, a: number, b: number, having: boolean) => {
    if (a >= b) return add(toks[kw], toks[kw], `Add a condition after ${toks[kw].u}.`, { incomplete: isLast(kw) });
    const later = having ? ['AND', 'OR', 'ORDER', 'LIMIT', 'OFFSET', 'FOR'] : ['AND', 'OR', 'WITH', 'GROUP', 'ORDER', 'LIMIT', 'OFFSET', 'FOR'];

    const quoted = (t: Tok, field: FieldInfo | null) => {
      if (!field || t.v.length < 2) return;
      const inner = t.v.slice(1, -1);
      const ty = field.type;
      let what: string | null = null;
      let to: string | null = null;
      if (ty === 'date' || ty === 'datetime') {
        what = ty === 'date' ? 'Dates' : 'Dates and times';
        if (DATE_LITERALS.includes(inner.toUpperCase())) to = inner.toUpperCase();
        else if (/^\d{4}-\d{2}-\d{2}$/.test(inner)) to = ty === 'date' ? inner : `${inner}T00:00:00Z`;
        else if (ty === 'datetime' && DATETIME.test(inner)) to = inner;
      } else if (NUMBER_TYPES.has(ty)) {
        what = 'Numbers';
        if (/^-?\d+(\.\d+)?$/.test(inner)) to = inner;
      } else if (ty === 'boolean') {
        what = 'Checkbox values';
        if (/^(true|false)$/i.test(inner)) to = inner.toLowerCase();
      }
      if (what) add(t, t, `${what} don't take quotes in SOQL.`, { fix: to ? change(t, to) : undefined });
    };

    const value = (i: number, e: number, field: FieldInfo | null): number => {
      const t = toks[i];
      const textField = !!field && TEXT_TYPES.has(field.type);
      switch (t.k) {
        case 'str':
          quoted(t, field);
          return i + 1;
        case 'dq':
          doubleQuotes(t);
          return i + 1;
        case 'num':
        case 'date':
          if (textField) add(t, t, 'Put text values in single quotes.', { fix: change(t, `'${t.v}'`, 'Add quotes') });
          return i + 1;
        case 'word': {
          const u = U(i);
          if (['NULL', 'TRUE', 'FALSE'].includes(u) || DATE_LITERALS.includes(u) || CURRENCY.test(t.v)) return i + 1;
          if (['AND', 'OR', 'NOT'].includes(u) || CLAUSE_ORDER.has(u)) {
            add(toks[i - 1], toks[i - 1], 'Add a value to compare with.');
            return -1;
          }
          if (DATE_N.includes(u)) {
            if (isPunct(i + 1, ':') && i + 2 < e && toks[i + 2].k === 'num') return i + 3;
            add(t, t, `Add a number after ${t.v}, like ${t.v}:7.`, { incomplete: isLast(i) || (isPunct(i + 1, ':') && isLast(i + 1)) });
            return isPunct(i + 1, ':') ? i + 2 : i + 1;
          }
          const dateField = !!field && (field.type === 'date' || field.type === 'datetime');
          const s = dateField || t.v.includes('_') ? closestName(u, [...DATE_LITERALS, ...DATE_N]) : null;
          if (s) add(t, t, `Did you mean ${s}?`, { fix: change(t, s) });
          else add(t, t, `Put text values in single quotes: '${t.v}'.`, { fix: change(t, `'${t.v}'`, 'Add quotes'), incomplete: isLast(i) });
          return isPunct(i + 1, ':') && i + 2 < e && toks[i + 2].k === 'num' ? i + 3 : i + 1;
        }
        case 'punct':
          if (t.v === ':' && isWord(i + 1) && i + 1 < e) {
            add(t, toks[i + 1], 'Bind variables like :name only work in Apex.', { severity: 'warning' });
            return i + 2;
          }
          break;
        default:
          break;
      }
      unexpected(i);
      return -1;
    };
    const isValue = (i: number) => {
      const t = toks[i];
      return !!t && (t.k === 'str' || t.k === 'dq' || t.k === 'num' || t.k === 'date' || (t.k === 'word' && ['NULL', 'TRUE', 'FALSE', ...DATE_LITERALS, ...DATE_N].includes(U(i))));
    };

    const list = (i: number, e: number, field: FieldInfo | null): number => {
      const t = toks[i];
      if (isPunct(i, ':')) return value(i, e, field);
      if (!isPunct(i, '(')) {
        add(t, t, "Put the values in parentheses, like IN ('a', 'b').");
        return -1;
      }
      const close = match.get(i) as number;
      if (U(i + 1) === 'SELECT') {
        analyze({ start: i + 1, end: close, parent: sc, child: false, object: null, alias: null, aggregate: false, aliases: new Set(), fieldsAll: null });
        return close + 1;
      }
      const items = splitItems(i + 1, close);
      if (items.length === 1 && items[0].s >= items[0].e) {
        add(t, toks[close], 'Add the values to the list.');
        return close + 1;
      }
      items.forEach((it, k) => {
        if (it.s >= it.e) return extraComma(items, k, close, sc);
        let j = it.s;
        while (j < it.e) {
          const r = value(j, it.e, field);
          if (r < 0 || r >= it.e) break;
          if (!isValue(r)) {
            unexpected(r);
            break;
          }
          missingComma(r);
          j = r;
        }
      });
      return close + 1;
    };

    const cond = (i: number, e: number): number => {
      if (isWord(i) && U(i) === 'NOT') {
        i++;
        if (i >= e) {
          add(toks[i - 1], toks[i - 1], 'Add a condition after NOT.', { incomplete: isLast(i - 1) });
          return -1;
        }
      }
      const t = toks[i];
      if (isPunct(i, '(')) {
        const close = match.get(i) as number;
        if (U(i + 1) === 'SELECT') {
          unexpected(i);
          return -1;
        }
        if (close === i + 1) {
          add(t, toks[close], 'Add a condition inside the parentheses.');
          return -1;
        }
        return expr(i + 1, close) ? close + 1 : -1;
      }
      let field: FieldInfo | null = null;
      if (isWord(i) && isPunct(i + 1, '(') && i + 1 < e) {
        call(sc, i);
        i = (match.get(i + 1) as number) + 1;
      } else if (isWord(i)) {
        const p = readPath(i, e);
        if (p.dangling) {
          dangling(p.words);
          return -1;
        }
        if (!(p.words.length === 1 && sc.aliases.has(t.u))) field = checkPath(sc, p.words);
        i = p.next;
      } else {
        if (t.k === 'dq') doubleQuotes(t);
        else add(t, t, `Start the condition with a field, not ${show(t)}.`);
        return -1;
      }
      if (i >= e) {
        add(toks[i - 1], toks[i - 1], "Add a comparison, like = 'value'.", { incomplete: isLast(i - 1) });
        return -1;
      }
      const o = toks[i];
      let inList = false;
      if (o.k === 'op') {
        if (o.v === '==') add(o, o, 'Use = to compare.', { fix: change(o, '=') });
        else if (!COMPARE.has(o.v)) {
          add(o, o, `SOQL has no ${o.v}. Compare with =, !=, <, <=, > or >=.`);
          return -1;
        }
        i++;
      } else if (isWord(i)) {
        const u = U(i);
        if (u === 'NOT' && U(i + 1) === 'IN' && i + 1 < e) {
          inList = true;
          i += 2;
        } else if (u === 'IN' || u === 'INCLUDES' || u === 'EXCLUDES') {
          inList = true;
          i++;
        } else if (u === 'LIKE') {
          i++;
        } else if (u === 'NOT' && U(i + 1) === 'LIKE') {
          add(o, toks[i + 1], "SOQL has no NOT LIKE. Put NOT before the field: NOT Name LIKE 'A%'.");
          return -1;
        } else {
          const kw = nearKeyword(o.v, ['LIKE', 'IN', 'INCLUDES', 'EXCLUDES']);
          if (kw) typo(i, kw);
          add(o, o, `Add an operator, like = or LIKE, before ${o.v}.`, { incomplete: isLast(i) });
          return -1;
        }
      } else if (isValue(i)) {
        add(o, o, 'Add an operator, like =, before this value.', { fix: insert(o.s, '= ', 'Add =') });
      } else {
        unexpected(i);
        return -1;
      }
      if (i >= e) {
        add(toks[i - 1], toks[i - 1], 'Add a value to compare with.', { incomplete: isLast(i - 1) });
        return -1;
      }
      return inList ? list(i, e, field) : value(i, e, field);
    };

    const expr = (i: number, e: number): boolean => {
      for (;;) {
        const r = cond(i, e);
        if (r < 0) return false;
        i = r;
        if (i >= e) return true;
        const t = toks[i];
        if (isWord(i) && (U(i) === 'AND' || U(i) === 'OR')) {
          if (i + 1 >= e) {
            add(t, t, `Add a condition after ${U(i)}.`, { incomplete: isLast(i) });
            return false;
          }
          i++;
          continue;
        }
        if (t.k === 'op' && (t.v === '&&' || t.v === '||')) {
          unexpected(i);
          if (i + 1 >= e) return false;
          i++;
          continue;
        }
        if (isWord(i)) {
          const kw = nearKeyword(t.v, later);
          if (kw) typo(i, kw);
          if (startsCondition(i, e)) {
            add(t, t, 'Add AND or OR before this condition.', { fix: insert(t.s, `${kwCase('AND')} `, 'Add AND') });
            continue;
          }
        }
        unexpected(i);
        return false;
      }
    };

    expr(a, b);
  };

  /** GROUP BY and ORDER BY: fields and functions, separated by commas. */
  const fieldList = (sc: Scope, a: number, b: number, empty: string, after: readonly string[], tail?: (i: number, e: number) => number) => {
    if (a >= b) return add(toks[a - 1], toks[a - 1], empty, { incomplete: isLast(a - 1) });
    const items = splitItems(a, b);
    items.forEach((it, k) => {
      if (it.s >= it.e) return extraComma(items, k, b, sc);
      let i = it.s;
      while (i < it.e) {
        const t = toks[i];
        if (isWord(i) && isPunct(i + 1, '(') && i + 1 < it.e) {
          call(sc, i);
          i = (match.get(i + 1) as number) + 1;
        } else if (isWord(i)) {
          const p = readPath(i, it.e);
          if (p.dangling) return dangling(p.words);
          if (!(p.words.length === 1 && sc.aliases.has(t.u))) checkPath(sc, p.words);
          i = p.next;
        } else return unexpected(i);
        if (tail) i = tail(i, it.e);
        if (i < 0 || i >= it.e) return;
        const n = toks[i];
        if (!isWord(i)) return unexpected(i);
        const typoOf = nearKeyword(n.v, after);
        if (typoOf) typo(i, typoOf);
        missingComma(i);
      }
    });
  };

  const orderTail = (i: number, e: number): number => {
    if (i < e && isWord(i) && (U(i) === 'ASC' || U(i) === 'DESC')) i++;
    if (i < e && isWord(i) && U(i) === 'NULLS') {
      i++;
      if (i < e && (U(i) === 'FIRST' || U(i) === 'LAST')) return i + 1;
      if (i < e && isWord(i)) {
        const kw = nearKeyword(toks[i].v, ['FIRST', 'LAST']);
        if (kw) typo(i, kw);
      }
      add(toks[i - 1], toks[i - 1], 'Add FIRST or LAST after NULLS.', { incomplete: isLast(i - 1) });
      return -1;
    }
    return i;
  };

  const numberClause = (kw: number, a: number, b: number, name: string, after: readonly string[], max?: number) => {
    const k = toks[kw];
    if (a >= b) return add(k, k, `Add a number after ${name}, like ${name} 100.`, { incomplete: isLast(kw) });
    const t = toks[a];
    if (isPunct(a, ':') && isWord(a + 1)) return add(t, toks[a + 1], 'Bind variables like :name only work in Apex.', { severity: 'warning' });
    if (t.k !== 'num' || !/^\d+$/.test(t.v)) return add(t, t, `${name} takes a whole number, like ${name} 100.`);
    if (max !== undefined && Number(t.v) > max) add(t, t, `${name} can be at most ${max.toLocaleString('en-US')}.`, { fix: change(t, String(max)) });
    if (a + 1 < b) {
      if (isWord(a + 1)) {
        const s = nearKeyword(toks[a + 1].v, after);
        if (s) typo(a + 1, s);
      }
      unexpected(a + 1);
    }
  };

  /** One option word, like the scope after USING SCOPE: suggests the nearest when it's not one of them. */
  const option = (kw: number, a: number, b: number, options: readonly string[], empty: string, severity: 'error' | 'warning' = 'error') => {
    if (a >= b) return add(toks[kw], toks[kw], empty, { incomplete: isLast(kw) });
    const t = toks[a];
    if (!isWord(a) || options.some((o) => eq(o, t.v))) return;
    const s = closestName(t.v, options);
    add(t, t, s ? `Did you mean ${s}?` : `${t.v} isn't one of ${options.join(', ')}.`, { fix: s ? change(t, s) : undefined, severity: s ? 'error' : severity, incomplete: isLast(a) });
  };

  /** Reads one query or subquery. */
  const analyze = (sc: Scope) => {
    const { start, end: stop } = sc;
    if (start >= stop) return;
    if (U(start) !== 'SELECT') {
      const kw = isWord(start) ? nearKeyword(toks[start].v, ['SELECT']) : null;
      if (kw) typo(start, kw);
      add(toks[start], toks[start], 'Start the query with SELECT.', { incomplete: isLast(start) });
      return;
    }

    // The clauses at this level, skipping subqueries and the object after FROM.
    const clauses: { u: string; at: number; body: number }[] = [{ u: 'SELECT', at: start, body: start + 1 }];
    let typeOf = false;
    for (let i = start + 1; i < stop; i++) {
      if (isPunct(i, '(')) {
        i = match.get(i) as number;
        continue;
      }
      if (!isWord(i) || dotAdj(i)) continue;
      const u = U(i);
      if (u === 'TYPEOF') typeOf = true;
      else if (u === 'END') typeOf = false;
      if (typeOf || !CLAUSE_ORDER.has(u) || u === 'SELECT') continue;
      const prev = clauses[clauses.length - 1];
      if (prev.u === 'FROM' && i === prev.body) continue;
      let body = i + 1;
      if (u === 'GROUP' || u === 'ORDER' || u === 'USING') {
        const second = u === 'USING' ? 'SCOPE' : 'BY';
        if (i + 1 < stop && U(i + 1) === second) body = i + 2;
        else {
          if (i + 1 < stop && isWord(i + 1)) {
            const kw = nearKeyword(toks[i + 1].v, [second]);
            if (kw) typo(i + 1, kw);
          }
          add(toks[i], toks[i], `Add ${second} after ${toks[i].u}.`, { fix: insert(toks[i].e, ` ${inCase(second, toks[i].v)}`, `Add ${second}`), incomplete: isLast(i) });
        }
      }
      clauses.push({ u, at: i, body });
    }

    let maxAt = 0;
    let maxName = 'SELECT';
    const seen = new Set<string>();
    for (const c of clauses.slice(1)) {
      const t = toks[c.at];
      const at = CLAUSE_ORDER.get(c.u) ?? 0;
      if (seen.has(c.u)) add(t, t, c.u === 'WHERE' ? 'A query has one WHERE. Join the conditions with AND or OR.' : `A query has one ${clauseName(c.u)}.`);
      else if (at < maxAt) add(t, t, `${clauseName(c.u)} goes before ${maxName}.`);
      seen.add(c.u);
      if (at > maxAt) {
        maxAt = at;
        maxName = clauseName(c.u);
      }
    }

    const range = (k: number) => ({ a: clauses[k].body, b: k + 1 < clauses.length ? clauses[k + 1].at : stop });
    const fromAt = clauses.findIndex((c) => c.u === 'FROM');
    const selectEnd = range(0).b;

    if (fromAt < 0) {
      // A misspelled FROM after the fields, like FORM or FRM.
      for (let i = start + 2; i < selectEnd; i++) {
        if (isPunct(i, '(')) {
          i = match.get(i) as number;
          continue;
        }
        if (isWord(i) && !dotAdj(i) && !isPunct(i - 1, ',') && nearKeyword(toks[i].v, ['FROM'])) typo(i, 'FROM');
      }
      const last = toks[Math.max(start, selectEnd - 1)];
      add(last, last, sc.child ? 'Add FROM and the relationship to read, like FROM Contacts.' : 'Add FROM and the object to read.', { incomplete: isLast(selectEnd - 1) });
    } else {
      const { a, b } = range(fromAt);
      const kw = toks[clauses[fromAt].at];
      if (a >= b || !isWord(a)) {
        add(kw, kw, sc.child ? 'Add the relationship to read after FROM, like Contacts.' : 'Add the object to read after FROM.', { incomplete: a >= b && isLast(clauses[fromAt].at) });
      } else {
        sc.object = a;
        const o = toks[a];
        if (sc.child) {
          const parent = sc.parent ? infoOf(sc.parent) : null;
          const rels = parent?.childRelationships ?? [];
          if (parent && !rels.some((r) => eq(r.relationshipName, o.v))) {
            const byObject = rels.find((r) => eq(r.childSObject, o.v));
            const s = byObject ? null : closestName(o.v, rels.map((r) => r.relationshipName));
            if (byObject) add(o, o, `Use the relationship name ${byObject.relationshipName} here, not the object name.`, { fix: change(o, byObject.relationshipName) });
            else add(o, o, `${parent.name} has no child relationship ${o.v}.${s ? ` Did you mean ${s}?` : ''}`, { fix: s ? change(o, s) : undefined, incomplete: isLast(a) });
          }
        } else if (!knownObject(o.v)) {
          const s = closestName(o.v, opts.objects ?? []);
          add(o, o, `This org has no object ${o.v}.${s ? ` Did you mean ${s}?` : ''}`, { fix: s ? change(o, s) : undefined, incomplete: isLast(a) });
        }
        let i = a + 1;
        if (i < b && isWord(i)) {
          if (i + 1 < b) {
            const k = nearKeyword(toks[i].v, AFTER_OBJECT);
            if (k) typo(i, k);
          }
          if (startsCondition(i, b)) {
            add(toks[i], toks[i], 'Add WHERE before this condition.', { fix: insert(toks[i].s, `${kwCase('WHERE')} `, 'Add WHERE') });
            i = b;
          } else sc.alias = toks[i++].v;
        }
        if (i < b && !isPunct(i, ',')) {
          if (isWord(i)) {
            const k = nearKeyword(toks[i].v, AFTER_OBJECT);
            if (k) typo(i, k);
          }
          if (startsCondition(i, b)) add(toks[i], toks[i], 'Add WHERE before this condition.', { fix: insert(toks[i].s, `${kwCase('WHERE')} `, 'Add WHERE') });
          else unexpected(i);
        }
      }
    }

    // Aggregate queries allow aliases on fields.
    const { a: sa, b: sb } = range(0);
    const items = splitItems(sa, sb, true);
    sc.aggregate = clauses.some((c) => c.u === 'GROUP') || items.some((it) => isWord(it.s) && isPunct(it.s + 1, '(') && AGGREGATES.has(U(it.s)));
    if (items.length === 1 && items[0].s >= items[0].e) {
      const kw = toks[start];
      const from = fromAt >= 0 ? toks[clauses[fromAt].at] : null;
      add(kw, kw, 'Add the fields to read after SELECT, like Id.', { fix: from ? insert(from.s, 'Id ', 'Add Id') : undefined, incomplete: isLast(start) });
    } else {
      const seenFields = new Set<string>();
      items.forEach((it, k) => {
        if (it.s >= it.e) extraComma(items, k, sb, sc);
        else selectItem(sc, it, seenFields);
      });
    }

    clauses.forEach((c, k) => {
      const { a, b } = range(k);
      switch (c.u) {
        case 'WHERE':
          return conditions(sc, c.at, a, b, false);
        case 'HAVING':
          return conditions(sc, c.at, a, b, true);
        case 'GROUP':
          return fieldList(sc, a, b, 'Add a field to group by.', ['HAVING', 'ORDER', 'LIMIT', 'OFFSET', 'FOR']);
        case 'ORDER':
          return fieldList(sc, a, b, 'Add a field to sort by.', ['ASC', 'DESC', 'NULLS', 'LIMIT', 'OFFSET', 'FOR'], orderTail);
        case 'LIMIT':
          return numberClause(c.at, a, b, 'LIMIT', ['OFFSET', 'FOR']);
        case 'OFFSET':
          return numberClause(c.at, a, b, 'OFFSET', ['FOR'], 2000);
        case 'WITH':
          return option(c.at, a, b, ['SECURITY_ENFORCED', 'USER_MODE', 'SYSTEM_MODE', 'DATA'], 'Add SECURITY_ENFORCED or USER_MODE after WITH.', 'warning');
        case 'USING':
          return option(c.at, a, b, SCOPES, 'Add a scope after USING SCOPE, like mine.');
        case 'FOR':
          return option(c.at, a, b, ['VIEW', 'REFERENCE', 'UPDATE'], 'Add VIEW or REFERENCE after FOR.');
        default:
          return undefined;
      }
    });

    // FIELDS(ALL) and FIELDS(CUSTOM) need LIMIT 200 or less.
    if (sc.fieldsAll !== null && !sc.parent) {
      const call = toks[sc.fieldsAll];
      const close = toks[match.get(sc.fieldsAll + 1) as number];
      const what = text.slice(call.s, close.e);
      const lim = clauses.find((c) => c.u === 'LIMIT');
      const n = lim && toks[lim.body]?.k === 'num' ? toks[lim.body] : null;
      if (!lim) {
        const after = clauses.find((c) => c.u === 'OFFSET' || c.u === 'FOR');
        const at = after ? toks[after.at].s : toks[stop - 1].e;
        const add200 = after ? `${kwCase('LIMIT')} 200 ` : `${text.includes('\n') ? '\n' : ' '}${kwCase('LIMIT')} 200`;
        add(call, close, `${what} needs LIMIT 200 or less.`, { fix: insert(at, add200, 'Add LIMIT 200') });
      } else if (n && Number(n.v) > 200) {
        add(n, n, `${what} needs LIMIT 200 or less.`, { fix: change(n, '200') });
      }
    }
  };

  for (let pass = 0; pass < 12; pass++) {
    problems = [];
    try {
      analyze({ start: 0, end, parent: null, child: false, object: null, alias: null, aggregate: false, aliases: new Set(), fieldsAll: null });
      break;
    } catch (e) {
      if (!(e instanceof Again)) throw e;
    }
  }

  const all = [...typos, ...problems, ...semicolon].sort((x, y) => x.from - y.from || x.to - y.to);
  const out: Problem[] = [];
  for (const p of all) if (!out.some((q) => q.from === p.from && q.to === p.to && q.message === p.message)) out.push(p);
  return { problems: out, need: [...need] };
}

/** Applies edits that don't overlap, from the end so earlier positions stay right. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let out = text;
  let limit = Infinity;
  for (const e of [...edits].sort((x, y) => y.from - x.from || y.to - x.to)) {
    if (e.to > limit) continue;
    out = out.slice(0, e.from) + e.text + out.slice(e.to);
    limit = e.from;
  }
  return out;
}

/**
 * Makes the fixes that are always right before a run: removes fields that are
 * read twice and a semicolon at the end. Returns the new query and a sentence
 * saying what changed, or null when nothing did.
 */
export function autoFix(text: string, problems: readonly Problem[]): { text: string; note: string | null } {
  const auto = problems.filter((p) => p.auto && p.fix);
  if (!auto.length) return { text, note: null };
  const dups = auto.filter((p) => p.auto === 'duplicate');
  const parts: string[] = [];
  if (dups.length === 1) parts.push(`Removed ${text.slice(dups[0].from, dups[0].to)}, which was in the field list twice.`);
  else if (dups.length > 1) parts.push(`Removed ${dups.length} fields that were in the field list twice.`);
  if (auto.some((p) => p.auto === 'semicolon')) parts.push('Removed the semicolon at the end.');
  return { text: applyEdits(text, auto.flatMap((p) => p.fix?.edits ?? [])), note: parts.join(' ') };
}
