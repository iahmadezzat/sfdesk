// Autocomplete for the SOQL editor: works out what can come at the caret
// (an object, a field of the FROM object or of a related one, a child
// relationship, a keyword, a picklist value) from the text around it.

import { sortFields, type FieldInfo, type ObjectInfo } from './soql';

export type SuggestKind = 'field' | 'relationship' | 'object' | 'child' | 'keyword' | 'function' | 'value' | 'variable' | 'class' | 'method';

export interface Suggestion {
  label: string;
  insert: string;
  kind: SuggestKind;
  /** Hint on the right: the field type, or the object a relationship points to. */
  detail?: string;
  /** Shown under the list for the highlighted item. */
  doc?: string;
  /** The field type, for the icon. */
  type?: string;
  /** Show suggestions again after inserting, like after "Owner." or "FROM ". */
  again?: boolean;
  /** How far before the end of the insert the caret goes, like inside "SUM()". */
  back?: number;
}

export interface Completion {
  /** The text from `from` to `to` is replaced by the chosen suggestion. */
  from: number;
  to: number;
  prefix: string;
  items: Suggestion[];
  /** Objects to describe so the list can be completed. */
  need: string[];
  /** An object whose fields are still loading. */
  loading: string | null;
  /** A note for when fields can't be offered yet. */
  hint?: string;
}

/** A cached describe, or where it stands. */
export type DescribeLookup = (name: string) => ObjectInfo | 'loading' | 'error' | undefined;

export interface CompleteOptions {
  /** Object names for FROM. */
  objects: readonly string[];
  describe: DescribeLookup;
}

type TokKind = 'word' | 'str' | 'num' | 'op' | 'punct';
interface Tok {
  k: TokKind;
  v: string;
  /** Upper-case text, for keywords. */
  u: string;
  s: number;
  e: number;
  closed?: boolean;
}

function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const push = (k: TokKind, s: number, e: number, closed?: boolean) => {
    const v = text.slice(s, e);
    out.push({ k, v, u: v.toUpperCase(), s, e, closed });
  };
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
      push('word', i, j);
      i = j;
    } else if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[0-9.]/.test(text[j])) j++;
      push('num', i, j);
      i = j;
    } else if (c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== "'") j += text[j] === '\\' ? 2 : 1;
      const closed = j < text.length;
      push('str', i, closed ? j + 1 : text.length, closed);
      i = closed ? j + 1 : text.length;
    } else if (/[=!<>]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[=!<>]/.test(text[j])) j++;
      push('op', i, j);
      i = j;
    } else {
      push('punct', i, i + 1);
      i++;
    }
  }
  return out;
}

const CLAUSES = new Set(['SELECT', 'FROM', 'WHERE', 'WITH', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET', 'FOR', 'USING']);
const AGGREGATES = ['COUNT', 'COUNT_DISTINCT', 'SUM', 'AVG', 'MIN', 'MAX'];
const FUNCTIONS = new Set([...AGGREGATES, 'FIELDS', 'TOLABEL', 'FORMAT', 'CONVERTCURRENCY', 'GROUPING', 'ROLLUP', 'CUBE', 'CALENDAR_MONTH', 'CALENDAR_QUARTER', 'CALENDAR_YEAR', 'DAY_IN_MONTH', 'DAY_IN_WEEK', 'DAY_IN_YEAR', 'DAY_ONLY', 'FISCAL_MONTH', 'FISCAL_QUARTER', 'FISCAL_YEAR', 'HOUR_IN_DAY', 'WEEK_IN_MONTH', 'WEEK_IN_YEAR', 'DISTANCE', 'GEOLOCATION']);
const VALUE_OPS = new Set(['=', '!=', '<>', '<', '<=', '>', '>=', 'LIKE']);
const LIST_OPS = new Set(['IN', 'INCLUDES', 'EXCLUDES']);
const DATE_LITERALS = [
  'TODAY', 'YESTERDAY', 'TOMORROW', 'LAST_WEEK', 'THIS_WEEK', 'NEXT_WEEK', 'LAST_MONTH', 'THIS_MONTH', 'NEXT_MONTH', 'LAST_90_DAYS', 'NEXT_90_DAYS',
  'THIS_QUARTER', 'LAST_QUARTER', 'NEXT_QUARTER', 'THIS_YEAR', 'LAST_YEAR', 'NEXT_YEAR', 'THIS_FISCAL_QUARTER', 'LAST_FISCAL_QUARTER', 'NEXT_FISCAL_QUARTER',
  'THIS_FISCAL_YEAR', 'LAST_FISCAL_YEAR', 'NEXT_FISCAL_YEAR',
];
const DATE_N = ['LAST_N_DAYS', 'NEXT_N_DAYS', 'N_DAYS_AGO', 'LAST_N_WEEKS', 'NEXT_N_WEEKS', 'LAST_N_MONTHS', 'NEXT_N_MONTHS', 'LAST_N_QUARTERS', 'LAST_N_YEARS', 'NEXT_N_YEARS'];

/** Fields a polymorphic relationship (like What or Owner on a task) can always reach. */
const POLYMORPHIC: ObjectInfo = {
  name: 'Name',
  fields: [
    ['Id', 'id'], ['Name', 'string'], ['Type', 'string'], ['Alias', 'string'], ['Email', 'email'], ['FirstName', 'string'], ['LastName', 'string'],
    ['IsActive', 'boolean'], ['Phone', 'phone'], ['Title', 'string'], ['Username', 'string'], ['UserRoleId', 'reference'], ['ProfileId', 'reference'], ['RecordTypeId', 'reference'],
  ].map(([name, type]) => ({ name, label: name, type })),
};

const kw = (label: string, doc?: string, again = false): Suggestion => ({ label, insert: again ? `${label} ` : label, kind: 'keyword', doc, again });
/** A function that takes a field: the caret goes between the parentheses. */
const fn = (name: string, doc: string, arg = 'field'): Suggestion => ({ label: `${name}(${arg})`, insert: `${name}()`, kind: 'function', doc, back: 1, again: true });

const AFTER_FROM = [
  kw('WHERE', 'Only rows that match', true),
  kw('WITH', 'WITH SECURITY_ENFORCED or USER_MODE', true),
  kw('GROUP BY', 'Group rows for COUNT, SUM and other totals', true),
  kw('ORDER BY', 'Sort the rows', true),
  kw('LIMIT', 'Return at most this many rows', true),
  kw('OFFSET', 'Skip this many rows', true),
  kw('FOR VIEW', 'Mark the records as viewed'),
  kw('FOR REFERENCE', 'Mark the records as referenced'),
  kw('FOR UPDATE', 'Lock the records (Apex only)'),
  kw('USING SCOPE', 'Filter by scope, like mine or team', true),
];

/** How well a suggestion matches what was typed. 0 means no match. */
export function score(s: Suggestion, prefix: string): number {
  if (!prefix) return 1;
  const p = prefix.toLowerCase();
  const l = s.label.toLowerCase();
  if (l === p) return 6;
  if (l.startsWith(p)) return 5;
  // The start of a word inside the name: "date" finds CreatedDate, "rev" finds AnnualRevenue.
  const starts = s.label.split(/(?=[A-Z][a-z])|[_.\s(]/).map((w) => w.toLowerCase());
  if (starts.some((w) => w.startsWith(p))) return 4;
  if (p.length >= 2 && l.includes(p)) return 3;
  // A field's label, like "Account Name" for Name.
  if (p.length >= 3 && (s.kind === 'field' || s.kind === 'relationship') && s.doc?.toLowerCase().includes(p)) return 2;
  return 0;
}

interface Scope {
  /** Index of the "(" that opens a subquery, or -1 for the whole query. */
  open: number;
  /** Token range inside the scope. */
  start: number;
  end: number;
}

export function completeSoql(text: string, caret: number, opts: CompleteOptions): Completion | null {
  const toks = tokenize(text);
  const need = new Set<string>();
  let loading: string | null = null;

  const describe = (name: string): ObjectInfo | null => {
    const d = opts.describe(name);
    if (d === undefined) {
      need.add(name);
      loading ??= name;
      return null;
    }
    if (d === 'loading') {
      loading ??= name;
      return null;
    }
    return d === 'error' ? null : d;
  };

  // Matching parentheses.
  const match = new Map<number, number>();
  const stack: number[] = [];
  toks.forEach((t, i) => {
    if (t.v === '(') stack.push(i);
    else if (t.v === ')' && stack.length) match.set(stack.pop() as number, i);
  });
  stack.forEach((i) => match.set(i, toks.length));

  // Inside a quoted value?
  const str = toks.find((t) => t.k === 'str' && t.s < caret && (t.closed ? caret < t.e : caret <= t.e));

  // The word at the caret, and a relationship path before it ("Owner.Manager.").
  let from = caret;
  let to = caret;
  if (!str) {
    while (from > 0 && /[A-Za-z0-9_]/.test(text[from - 1])) from--;
    while (to < text.length && /[A-Za-z0-9_]/.test(text[to])) to++;
  }
  const prefix = str ? text.slice(str.s + 1, caret) : text.slice(from, caret);
  const path: string[] = [];
  let pathStart = str ? str.s : from;
  if (!str) {
    while (text[pathStart - 1] === '.') {
      let p = pathStart - 1;
      while (p > 0 && /[A-Za-z0-9_]/.test(text[p - 1])) p--;
      if (p === pathStart - 1) break;
      path.unshift(text.slice(p, pathStart - 1));
      pathStart = p;
    }
    // A number or a symbol isn't the start of anything to complete.
    if (/^[0-9]/.test(prefix)) return null;
  }

  // Tokens before the word being completed.
  const before = toks.filter((t) => t.e <= pathStart);
  const prevAt = (n: number): Tok | undefined => before[before.length - 1 - n];
  const prev = prevAt(0);
  const prevIndex = before.length - 1;

  const scopeOf = (pos: number): Scope => {
    let best: Scope = { open: -1, start: 0, end: toks.length };
    toks.forEach((t, i) => {
      if (t.v !== '(' || t.s >= pos) return;
      const close = match.get(i) ?? toks.length;
      if (close < toks.length && toks[close].s < pos) return;
      if (toks[i + 1]?.u !== 'SELECT' || toks[i + 1].e > pos) return;
      if (i > best.open) best = { open: i, start: i + 1, end: close };
    });
    return best;
  };

  /** Tokens of a scope outside any nested parentheses, with their indexes. */
  const flat = (sc: Scope): number[] => {
    const out: number[] = [];
    for (let i = sc.start; i < sc.end; i++) {
      out.push(i);
      if (toks[i].v === '(') i = match.get(i) ?? sc.end;
    }
    return out;
  };

  /** The clause a position is in: SELECT, FROM, WHERE, GROUP BY, ORDER BY and so on. */
  const clauseAt = (sc: Scope, pos: number): string | null => {
    let clause: string | null = null;
    for (const i of flat(sc)) {
      const t = toks[i];
      if (t.e > pos) break;
      if (t.k !== 'word' || !CLAUSES.has(t.u)) continue;
      if ((t.u === 'GROUP' || t.u === 'ORDER') && toks[i + 1]?.u === 'BY' && toks[i + 1].e <= pos) clause = `${t.u} BY`;
      else if (t.u === 'GROUP' || t.u === 'ORDER') clause = t.u;
      else if (t.u === 'FOR' && clause !== null && clause !== 'SELECT') clause = 'FOR';
      else if (t.u !== 'FOR') clause = t.u;
    }
    return clause;
  };

  /** The object a scope reads from, and whether its FROM names a child relationship. */
  const objectOf = (sc: Scope): ObjectInfo | null => {
    const at = flat(sc).find((i) => toks[i].u === 'FROM');
    const name = at === undefined ? undefined : toks[at + 1];
    if (!name || name.k !== 'word' || (name.s <= caret && caret <= name.e && !str)) return null;
    if (sc.open >= 0) {
      const parent = scopeOf(toks[sc.open].s);
      if (clauseAt(parent, toks[sc.open].s) === 'SELECT') {
        const p = objectOf(parent);
        const child = p?.childRelationships?.find((c) => c.relationshipName.toLowerCase() === name.v.toLowerCase());
        return child ? describe(child.childSObject) : null;
      }
    }
    return describe(name.v);
  };

  /** Follows a relationship path from an object: Owner, then Manager, and so on. */
  const follow = (info: ObjectInfo | null, steps: string[]): ObjectInfo | null => {
    let cur = info;
    for (const step of steps) {
      if (!cur) return null;
      const f = cur.fields.find((x) => x.relationshipName?.toLowerCase() === step.toLowerCase());
      const refs = f?.referenceTo ?? [];
      if (!refs.length) return null;
      cur = refs.length > 1 ? POLYMORPHIC : describe(refs[0]);
    }
    return cur;
  };

  const fieldItems = (info: ObjectInfo | null, withRelationships = true): Suggestion[] => {
    if (!info) return [];
    const out: Suggestion[] = [];
    for (const f of sortFields(info.fields)) {
      out.push({ label: f.name, insert: f.name, kind: 'field', detail: f.type, doc: f.label, type: f.type });
      if (withRelationships && f.relationshipName && f.referenceTo?.length) {
        out.push({ label: f.relationshipName, insert: `${f.relationshipName}.`, kind: 'relationship', detail: `→ ${f.referenceTo.length > 2 ? `${f.referenceTo.length} objects` : f.referenceTo.join(', ')}`, doc: f.label, again: true });
      }
    }
    return out;
  };

  const finish = (items: Suggestion[], range: { from: number; to: number } = { from, to }): Completion | null => {
    const ranked = items
      .map((s, i) => ({ s, i, r: score(s, prefix) }))
      .filter((x) => x.r > 0)
      // Typed text: best match first, then A to Z (Manager before ManagerId). Nothing typed: the list's own order.
      .sort((a, b) => b.r - a.r || (prefix ? a.s.label.localeCompare(b.s.label, undefined, { sensitivity: 'base' }) : 0) || a.i - b.i)
      .map((x) => x.s);
    // Nothing to offer when the word is already complete.
    if (ranked.length === 1 && ranked[0].insert === prefix && !ranked[0].again) return loading ? { ...range, prefix, items: [], need: [...need], loading } : null;
    if (!ranked.length && !loading) return null;
    return { ...range, prefix, items: ranked.slice(0, 300), need: [...need], loading };
  };

  const scope = scopeOf(pathStart);
  const clause = clauseAt(scope, pathStart);
  // Described only when the fields are needed.
  let objMemo: { v: ObjectInfo | null } | null = null;
  const objOf = () => (objMemo ??= { v: objectOf(scope) }).v;

  /** The field a value is compared with: the path before the operator at `opIndex`. */
  const operandField = (opIndex: number): FieldInfo | null => {
    let i = opIndex - 1;
    if (toks[i]?.u === 'NOT') i--;
    const steps: string[] = [];
    while (toks[i]?.k === 'word') {
      steps.unshift(toks[i].v);
      if (toks[i - 1]?.v !== '.') break;
      i -= 2;
    }
    if (!steps.length) return null;
    const last = steps.pop() as string;
    const info = follow(objOf(), steps);
    return info?.fields.find((f) => f.name.toLowerCase() === last.toLowerCase()) ?? null;
  };

  const valueItems = (f: FieldInfo | null, quoted: boolean): Suggestion[] => {
    if (quoted) return (f?.picklistValues ?? []).map((v) => ({ label: v, insert: v, kind: 'value', detail: 'picklist value' }));
    const out: Suggestion[] = (f?.picklistValues ?? []).map((v) => ({ label: `'${v}'`, insert: `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`, kind: 'value', detail: 'picklist value' }));
    if (f && (f.type === 'date' || f.type === 'datetime')) {
      out.push(...DATE_LITERALS.map((d) => ({ label: d, insert: d, kind: 'value' as const, detail: 'date' })));
      out.push(...DATE_N.map((d) => ({ label: `${d}:n`, insert: `${d}:`, kind: 'value' as const, detail: 'date' })));
    }
    if (f?.type === 'boolean') out.push({ label: 'true', insert: 'true', kind: 'value' }, { label: 'false', insert: 'false', kind: 'value' });
    out.push({ label: 'null', insert: 'null', kind: 'value' });
    return out;
  };

  // A quoted value: picklist values of the field it is compared with.
  if (str) {
    let i = prevIndex;
    while (i >= 0 && (toks[i].k === 'str' || toks[i].k === 'num' || toks[i].v === ',')) i--;
    if (toks[i]?.v === '(' && LIST_OPS.has(toks[i - 1]?.u ?? '')) i--;
    if (i < 0 || !(VALUE_OPS.has(toks[i].u) || LIST_OPS.has(toks[i].u))) return null;
    const f = operandField(i);
    const range = { from: str.s + 1, to: str.closed ? str.e - 1 : caret };
    const items = valueItems(f, true).map((s) => (str.closed ? s : { ...s, insert: `${s.insert}'` }));
    return finish(items, range);
  }

  const P = prev?.u ?? '';

  // A relationship path: fields of the object at the end of it.
  if (path.length) {
    if (clause === 'FROM' || clause === null) return null;
    return finish(fieldItems(follow(objOf(), path)));
  }

  if (!clause) return finish(prev ? [] : [kw('SELECT', 'Start a query', true)]);
  if (P === 'ORDER' || P === 'GROUP') return finish([kw('BY', undefined, true)]);
  if (P === 'NULLS') return finish([kw('FIRST'), kw('LAST')]);

  const noFrom = !flat(scope).some((i) => toks[i].u === 'FROM');
  const fieldStart = (more: Suggestion[] = []) => {
    const c = finish([...fieldItems(objOf()), ...more]);
    if (!noFrom || !prefix && !c) return c;
    const hint = 'Add FROM and an object to see its fields.';
    return c ? { ...c, hint } : { from, to, prefix, items: [], need: [], loading: null, hint };
  };
  const inFunction = prev?.v === '(' && FUNCTIONS.has(prevAt(1)?.u ?? '');

  switch (clause) {
    case 'SELECT': {
      if (inFunction) {
        if (prevAt(1)?.u === 'FIELDS') return finish([kw('ALL'), kw('STANDARD'), kw('CUSTOM')]);
        return finish(fieldItems(objOf(), false));
      }
      if (prev?.v === '(') return finish([kw('SELECT', 'A subquery of related records', true)]);
      if (P === 'SELECT' || prev?.v === ',') {
        const children: Suggestion[] = (objOf()?.childRelationships ?? []).map((c) => ({
          label: c.relationshipName,
          insert: `(SELECT Id FROM ${c.relationshipName})`,
          kind: 'child',
          detail: `${c.childSObject} records`,
          doc: `A subquery of the related ${c.childSObject} records`,
          back: 1 + c.relationshipName.length + 6,
        }));
        return fieldStart([
          { label: 'COUNT()', insert: 'COUNT()', kind: 'function', doc: 'How many rows match' },
          fn('COUNT', 'How many rows have a value in the field'),
          ...AGGREGATES.slice(1).map((a) => fn(a, a === 'COUNT_DISTINCT' ? 'How many different values' : `${a[0]}${a.slice(1).toLowerCase()} of a field`)),
          fn('FIELDS', 'All fields, standard fields or custom fields', 'ALL'),
          fn('toLabel', 'The translated label of a picklist value'),
          fn('FORMAT', 'The value formatted for the user’s locale'),
          fn('convertCurrency', 'The amount in the user’s currency'),
          kw('TYPEOF', 'Pick fields by the type of a polymorphic relationship'),
          ...children,
        ]);
      }
      return finish([kw('FROM', 'The object to read', true)]);
    }
    case 'FROM': {
      if (P === 'FROM') {
        if (scope.open >= 0) {
          const parent = scopeOf(toks[scope.open].s);
          if (clauseAt(parent, toks[scope.open].s) === 'SELECT') {
            const p = objectOf(parent);
            return finish((p?.childRelationships ?? []).map((c) => ({ label: c.relationshipName, insert: c.relationshipName, kind: 'child', detail: c.childSObject, doc: `Related ${c.childSObject} records` })));
          }
        }
        return finish(opts.objects.map((n) => ({ label: n, insert: n, kind: 'object', detail: n.endsWith('__c') ? 'custom' : undefined })));
      }
      return finish(AFTER_FROM);
    }
    case 'WHERE':
    case 'HAVING': {
      const andOr = [kw('AND', undefined, true), kw('OR', undefined, true)];
      const next = clause === 'WHERE' ? AFTER_FROM.filter((k) => k.label !== 'WHERE') : AFTER_FROM.filter((k) => ['ORDER BY', 'LIMIT', 'OFFSET'].includes(k.label));
      // Inside a value list: IN ('a', 'b', |
      let i = prevIndex;
      while (i >= 0 && (toks[i].k === 'str' || toks[i].k === 'num' || toks[i].v === ',')) i--;
      if (i < prevIndex || prev?.v === '(') {
        if (toks[i]?.v === '(' && LIST_OPS.has(toks[i - 1]?.u ?? '')) {
          if (prev?.v === '(') return finish([kw('SELECT', 'A subquery that returns the values', true), ...valueItems(operandField(i - 1), false)]);
          if (prev?.v === ',') return finish(valueItems(operandField(i - 1), false));
          return null;
        }
      }
      if (P === 'WHERE' || P === 'HAVING' || P === 'AND' || P === 'OR' || P === 'NOT' || (prev?.v === '(' && !inFunction)) {
        const fns = clause === 'HAVING' ? [{ label: 'COUNT()', insert: 'COUNT()', kind: 'function' as const, doc: 'How many rows' }, ...AGGREGATES.map((a) => fn(a, `${a} of a field`))] : [];
        return fieldStart([...fns, ...(P === 'NOT' ? [] : [kw('NOT')])]);
      }
      if (inFunction) return finish(fieldItems(objOf(), false));
      if (prev && (VALUE_OPS.has(P) || LIST_OPS.has(P))) {
        if (LIST_OPS.has(P)) return finish([]);
        return finish(valueItems(operandField(prevIndex), false));
      }
      // After a field: an operator. After a value: AND, OR or the next clause.
      const p1 = prevAt(1);
      const afterField = prev?.k === 'word' && (!p1 || ['WHERE', 'HAVING', 'AND', 'OR', 'NOT'].includes(p1.u) || p1.v === '(' || p1.v === '.');
      if (afterField && prev && !['TRUE', 'FALSE', 'NULL'].includes(P)) {
        return finish([kw('LIKE', "Matches a pattern, like 'Acme%'"), kw('IN', 'One of a list'), kw('NOT IN', 'None of a list'), kw('INCLUDES', 'Multi-select picklist has any of'), kw('EXCLUDES', 'Multi-select picklist has none of')]);
      }
      return finish([...andOr, ...next]);
    }
    case 'GROUP BY': {
      if (P === 'BY' || prev?.v === ',') return fieldStart([fn('ROLLUP', 'Subtotals for each group'), fn('CUBE', 'Subtotals for every combination')]);
      if (inFunction) return finish(fieldItems(objOf(), false));
      return finish([kw('HAVING', 'Only groups that match', true), ...AFTER_FROM.filter((k) => ['ORDER BY', 'LIMIT', 'OFFSET'].includes(k.label))]);
    }
    case 'ORDER BY': {
      if (P === 'BY' || prev?.v === ',') return fieldStart();
      const tail = AFTER_FROM.filter((k) => ['LIMIT', 'OFFSET', 'FOR VIEW', 'FOR REFERENCE', 'FOR UPDATE'].includes(k.label));
      if (P === 'ASC' || P === 'DESC') return finish([kw('NULLS FIRST'), kw('NULLS LAST'), ...tail]);
      if (P === 'FIRST' || P === 'LAST') return finish(tail);
      return finish([kw('ASC', 'A to Z, oldest first'), kw('DESC', 'Z to A, newest first'), kw('NULLS FIRST'), kw('NULLS LAST'), ...tail]);
    }
    case 'WITH':
      if (P === 'WITH') return finish([kw('SECURITY_ENFORCED', 'Fail if a field or object is not visible to you'), kw('USER_MODE', 'Run with your permissions and sharing'), kw('SYSTEM_MODE')]);
      return finish(AFTER_FROM.filter((k) => !['WHERE', 'WITH'].includes(k.label)));
    case 'LIMIT':
      return prev?.k === 'num' ? finish(AFTER_FROM.filter((k) => ['OFFSET', 'FOR VIEW', 'FOR REFERENCE', 'FOR UPDATE'].includes(k.label))) : null;
    case 'OFFSET':
      return prev?.k === 'num' ? finish(AFTER_FROM.filter((k) => k.label.startsWith('FOR '))) : null;
    case 'USING':
      if (P === 'USING') return finish([kw('SCOPE', undefined, true)]);
      if (P === 'SCOPE') return finish(['everything', 'mine', 'mine_and_my_groups', 'my_territory', 'my_team_territory', 'team', 'delegated'].map((v) => ({ label: v, insert: v, kind: 'keyword' as const })));
      return finish(AFTER_FROM.filter((k) => ['WHERE', 'GROUP BY', 'ORDER BY', 'LIMIT'].includes(k.label)));
    default:
      return null;
  }
}

/** Typing one of these opens the suggestions. */
export function opensSuggestions(typed: string, textBefore: string): boolean {
  if (/^[A-Za-z_.']$/.test(typed)) return true;
  // A space after a keyword that is always followed by a name or a field.
  if (typed === ' ' || typed === '\n') return /\b(FROM|SELECT|WHERE|AND|OR|BY|HAVING|WITH)\s$/i.test(textBefore);
  return typed === ',' || typed === '(';
}
