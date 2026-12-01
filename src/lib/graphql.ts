// The GraphQL page's logic: the read-only check (the same one the Rust core
// makes) and turning UI API responses into tables.

import type { Cell } from './soql';

export const MAX_SCRIPT = 1_000_000;

export const STARTER_GRAPHQL = `query accounts {
  uiapi {
    query {
      Account(first: 10, orderBy: { Name: { order: ASC } }) {
        edges {
          node {
            Id
            Name { value }
            Industry { value }
            Owner { Name { value } }
          }
        }
        totalCount
      }
    }
  }
}
`;

/**
 * "mutation" or "subscription" when either word appears outside braces,
 * parentheses, strings and comments, like the Rust core's check.
 */
export function graphqlWriteOperation(q: string): 'mutation' | 'subscription' | null {
  let braces = 0;
  let parens = 0;
  let i = 0;
  while (i < q.length) {
    const c = q[i];
    if (c === '#') {
      while (i < q.length && q[i] !== '\n') i++;
    } else if (q.startsWith('"""', i)) {
      i += 3;
      while (i < q.length && !q.startsWith('"""', i)) i += q[i] === '\\' ? 2 : 1;
      i += 2;
    } else if (c === '"') {
      i++;
      while (i < q.length && q[i] !== '"' && q[i] !== '\n') i += q[i] === '\\' ? 2 : 1;
    } else if (c === '{') braces++;
    else if (c === '}') braces = Math.max(0, braces - 1);
    else if (c === '(') parens++;
    else if (c === ')') parens = Math.max(0, parens - 1);
    else if (/[A-Za-z_]/.test(c)) {
      const start = i;
      while (i < q.length && /[A-Za-z0-9_]/.test(q[i])) i++;
      const word = q.slice(start, i);
      if (braces === 0 && parens === 0 && (word === 'mutation' || word === 'subscription')) return word;
      continue;
    }
    i++;
  }
  return null;
}

/** What's wrong with a GraphQL document before it is sent, or null. */
export function graphqlProblem(q: string): string | null {
  if (!q.trim()) return 'Type a GraphQL query first.';
  if (q.length > MAX_SCRIPT) return 'That query is too long.';
  if (q.includes('\0')) return 'The query has a character Salesforce does not accept.';
  const write = graphqlWriteOperation(q);
  if (write) return `The GraphQL page only reads data, so it doesn't run a ${write}.`;
  return null;
}

export interface GraphqlError {
  message: string;
  line: number | null;
  column: number | null;
}

/** The `errors` of a GraphQL response, with the first location of each. */
export function graphqlErrors(body: unknown): GraphqlError[] {
  const list = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(list)) return [];
  return list.map((e) => {
    const err = (e ?? {}) as { message?: unknown; locations?: { line?: unknown; column?: unknown }[] };
    const loc = Array.isArray(err.locations) ? err.locations[0] : undefined;
    return {
      message: typeof err.message === 'string' ? err.message : JSON.stringify(e),
      line: typeof loc?.line === 'number' ? loc.line : null,
      column: typeof loc?.column === 'number' ? loc.column : null,
    };
  });
}

export interface GraphqlTable {
  /** Where the records came from, like "Account" or "aggregate.Opportunity". */
  name: string;
  columns: string[];
  rows: Cell[][];
  totalCount: number | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function cell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return JSON.stringify(v);
}

/** One record as dotted columns. `{ value }` wrappers become their value. */
function flattenNode(node: Record<string, unknown>, prefix: string, out: Map<string, Cell>) {
  for (const [k, v] of Object.entries(node)) {
    if (k === '__typename') continue;
    const key = prefix + k;
    if (isObj(v) && Array.isArray(v.edges)) out.set(key, `${v.edges.length} ${v.edges.length === 1 ? 'record' : 'records'}`);
    else if (isObj(v) && 'value' in v) out.set(key, cell(v.value));
    else if (isObj(v)) flattenNode(v, `${key}.`, out);
    else out.set(key, cell(v));
  }
}

/**
 * Every record list (an object with `edges`) in the response data, as a table.
 * Under `uiapi.query` the table is named after the object.
 */
export function graphqlTables(body: unknown): GraphqlTable[] {
  const data = (body as { data?: unknown } | null)?.data;
  const tables: GraphqlTable[] = [];
  const walk = (v: unknown, path: string[]) => {
    if (!isObj(v)) return;
    if (Array.isArray(v.edges)) {
      const columns: string[] = [];
      const seen = new Set<string>();
      const flat = v.edges.map((e) => {
        const m = new Map<string, Cell>();
        const node = isObj(e) ? e.node : null;
        if (isObj(node)) flattenNode(node, '', m);
        for (const k of m.keys()) {
          if (!seen.has(k)) {
            seen.add(k);
            columns.push(k);
          }
        }
        return m;
      });
      const name = (path[0] === 'uiapi' && path[1] === 'query' ? path.slice(2) : path[0] === 'uiapi' ? path.slice(1) : path).join('.');
      tables.push({ name: name || 'records', columns, rows: flat.map((m) => columns.map((c) => m.get(c) ?? null)), totalCount: typeof v.totalCount === 'number' ? v.totalCount : null });
      return;
    }
    for (const [k, child] of Object.entries(v)) walk(child, [...path, k]);
  };
  walk(data, []);
  return tables;
}

/** A JSON file name for a saved response. */
export function jsonName(at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `graphql ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}${p(at.getMinutes())}`;
}
