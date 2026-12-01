// Pretend GraphQL and anonymous Apex for the browser preview. The real app
// sends both to sf.

import type { ApexResult } from './apex';
import { COMPANIES, fieldsFor, mockDescribe, mockValue, sfId, SIZE } from './mock-query';
import type { FieldInfo, ObjectInfo } from './soql';

// ---------------------------------------------------------------------------
// GraphQL: a small parser for the selection set, and UI API shaped answers.
// ---------------------------------------------------------------------------

interface Sel {
  name: string;
  alias: string | null;
  args: string;
  children: Sel[] | null;
  line: number;
  column: number;
}

interface GqlError {
  message: string;
  locations?: { line: number; column: number }[];
  extensions?: { classification: string };
}

class Syntax extends Error {
  constructor(
    message: string,
    public line: number,
    public column: number,
  ) {
    super(message);
  }
}

interface Tok {
  v: string;
  line: number;
  column: number;
}

function lex(q: string): Tok[] {
  const out: Tok[] = [];
  let line = 1;
  let col = 1;
  let i = 0;
  const step = (n: number) => {
    for (let k = 0; k < n; k++) {
      if (q[i] === '\n') {
        line++;
        col = 1;
      } else col++;
      i++;
    }
  };
  while (i < q.length) {
    const c = q[i];
    if (/[\s,]/.test(c)) step(1);
    else if (c === '#') while (i < q.length && q[i] !== '\n') step(1);
    else if (c === '"') {
      const at = { line, column: col };
      const start = i;
      step(1);
      while (i < q.length && q[i] !== '"') step(q[i] === '\\' ? 2 : 1);
      step(1);
      out.push({ v: q.slice(start, i), ...at });
    } else if (/[A-Za-z_0-9-]/.test(c)) {
      const at = { line, column: col };
      const start = i;
      while (i < q.length && /[A-Za-z_0-9.-]/.test(q[i])) step(1);
      out.push({ v: q.slice(start, i), ...at });
    } else if (q.startsWith('...', i)) {
      out.push({ v: '...', line, column: col });
      step(3);
    } else {
      out.push({ v: c, line, column: col });
      step(1);
    }
  }
  return out;
}

function parse(q: string): Sel[] {
  const toks = lex(q);
  let p = 0;
  const end = toks.length ? toks[toks.length - 1] : { line: 1, column: 1 };
  const peek = () => toks[p];
  const fail = (t: Tok | undefined) => {
    const at = t ?? { v: '<EOF>', line: end.line, column: end.column + 1 };
    throw new Syntax(`Invalid Syntax : offending token '${at.v}' at line ${at.line} column ${at.column}`, at.line, at.column);
  };
  const skipGroup = (open: string, close: string) => {
    let depth = 0;
    do {
      const t = toks[p++];
      if (!t) fail(undefined);
      if (t.v === open) depth++;
      if (t.v === close) depth--;
    } while (depth > 0);
  };
  const selectionSet = (): Sel[] => {
    if (peek()?.v !== '{') fail(peek());
    p++;
    const out: Sel[] = [];
    while (peek() && peek().v !== '}') {
      const t = toks[p];
      if (t.v === '...') {
        p++;
        if (peek()?.v === 'on') {
          p += 2;
          out.push(...selectionSet());
        } else p++;
        continue;
      }
      if (!/^[A-Za-z_]/.test(t.v)) fail(t);
      p++;
      let name = t.v;
      let alias: string | null = null;
      if (peek()?.v === ':') {
        p++;
        alias = name;
        name = toks[p++]?.v ?? fail(undefined);
      }
      let args = '';
      if (peek()?.v === '(') {
        const start = p;
        skipGroup('(', ')');
        args = toks
          .slice(start + 1, p - 1)
          .map((x) => x.v)
          .join(' ');
      }
      while (peek()?.v === '@') {
        p += 2;
        if (peek()?.v === '(') skipGroup('(', ')');
      }
      const children = peek()?.v === '{' ? selectionSet() : null;
      out.push({ name, alias, args, children, line: t.line, column: t.column });
    }
    if (!peek()) fail(undefined);
    p++;
    return out;
  };
  // query Name($v: Type) { ... }, or just { ... }
  while (peek() && peek().v !== '{') {
    if (peek().v === '(') skipGroup('(', ')');
    else p++;
  }
  const root = selectionSet();
  if (peek()) fail(peek());
  return root;
}

const key = (s: Sel) => s.alias ?? s.name;

function display(f: FieldInfo, v: unknown): string | null {
  if (v === null) return null;
  if (f.type === 'currency' && typeof v === 'number') return `$${v.toLocaleString('en-US')}`;
  if (f.type === 'date' && typeof v === 'string') return new Date(`${v}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC' });
  if (f.type === 'datetime' && typeof v === 'string') return new Date(v.replace('+0000', 'Z')).toLocaleString('en-US', { timeZone: 'UTC' });
  if (f.type === 'picklist' || f.type === 'boolean') return String(v);
  return null;
}

const CHILD_OBJECTS: Record<string, string> = { Contacts: 'Contact', Opportunities: 'Opportunity', Cases: 'Case', Tasks: 'Task', ChildAccounts: 'Account', ManagedUsers: 'User' };

export function mockGraphql(query: string): { statusCode: number; body: unknown } {
  let root: Sel[];
  try {
    root = parse(query);
  } catch (e) {
    if (e instanceof Syntax) return { statusCode: 200, body: { data: null, errors: [{ message: e.message, locations: [{ line: e.line, column: e.column }], extensions: { classification: 'InvalidSyntax' } }] } };
    throw e;
  }
  const errors: GqlError[] = [];
  const undefinedField = (s: Sel, type: string, path: string[]) =>
    errors.push({ message: `Validation error (FieldUndefined@[${[...path, s.name].join('/')}]) : Field '${s.name}' in type '${type}' is undefined`, locations: [{ line: s.line, column: s.column }], extensions: { classification: 'ValidationError' } });

  const node = (info: ObjectInfo, sels: Sel[], i: number, path: string[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const s of sels) {
      const k = key(s);
      if (s.name === 'Id') out[k] = sfId(info.name, i);
      else if (s.name === '__typename') out[k] = info.name;
      else if (s.name === 'ApiName') out[k] = info.name;
      else if (s.name === 'WeakEtag') out[k] = 1_700_000_000_000 + i;
      else if (s.name === 'DisplayValue') out[k] = String(mockValue(info.name, info.fields.find((f) => f.name === 'Name') ?? info.fields[0], i) ?? '');
      else {
        const f = info.fields.find((x) => x.name === s.name);
        const rel = info.fields.find((x) => x.relationshipName === s.name);
        const child = CHILD_OBJECTS[s.name];
        if (f && f.name !== 'Id') {
          if (!s.children) {
            errors.push({ message: `Validation error (SubselectionRequired@[${[...path, s.name].join('/')}]) : Subselection required for type '${f.type === 'string' ? 'StringValue' : 'FieldValue'}' of field '${s.name}'`, locations: [{ line: s.line, column: s.column }], extensions: { classification: 'ValidationError' } });
            continue;
          }
          const v = mockValue(info.name, f, i);
          const val: Record<string, unknown> = {};
          for (const c of s.children) {
            if (c.name === 'value') val[key(c)] = v;
            else if (c.name === 'displayValue') val[key(c)] = display(f, v);
            else if (c.name === 'label') val[key(c)] = f.label;
            else if (c.name === 'format') val[key(c)] = f.type === 'date' ? 'M/d/yyyy' : null;
            else if (c.name === '__typename') val[key(c)] = 'StringValue';
            else undefinedField(c, 'FieldValue', [...path, s.name]);
          }
          out[k] = val;
        } else if (rel && s.children) {
          const target = rel.referenceTo?.[0] ?? 'User';
          const n = (i * 7 + target.length) % 400;
          out[k] = node({ name: target, fields: fieldsFor(target, false) }, s.children, n, [...path, s.name]);
        } else if (child && s.children) {
          out[k] = connection({ name: child, fields: fieldsFor(child, false) }, s, 3, (i % 3) + (i % 2), [...path, s.name]);
        } else undefinedField(s, info.name, path);
      }
    }
    return out;
  };

  const connection = (info: ObjectInfo, s: Sel, size: number, count: number, path: string[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const c of s.children ?? []) {
      if (c.name === 'edges') {
        const nodeSel = c.children?.find((x) => x.name === 'node');
        out[key(c)] = Array.from({ length: count }, (_, i) => {
          const e: Record<string, unknown> = {};
          for (const x of c.children ?? []) {
            if (x.name === 'node') e[key(x)] = node(info, nodeSel?.children ?? [], i, [...path, 'edges', 'node']);
            else if (x.name === 'cursor') e[key(x)] = btoa(`v1:${i}`);
          }
          return e;
        });
      } else if (c.name === 'totalCount') out[key(c)] = size;
      else if (c.name === 'pageInfo') out[key(c)] = { hasNextPage: size > count, hasPreviousPage: false, startCursor: btoa('v1:0'), endCursor: btoa(`v1:${count - 1}`) };
      else if (c.name === '__typename') out[key(c)] = `${info.name}Connection`;
      else undefinedField(c, `${info.name}Connection`, path);
    }
    return out;
  };

  const data: Record<string, unknown> = {};
  for (const top of root) {
    if (top.name !== 'uiapi') {
      undefinedField(top, 'Query', []);
      continue;
    }
    const uiapi: Record<string, unknown> = {};
    for (const part of top.children ?? []) {
      if (part.name !== 'query') {
        // Aggregates, object info and the rest aren't part of the preview.
        uiapi[key(part)] = {};
        continue;
      }
      const q: Record<string, unknown> = {};
      for (const o of part.children ?? []) {
        let info: ObjectInfo;
        try {
          info = mockDescribe(o.name, false);
        } catch {
          undefinedField(o, 'RecordQuery', ['uiapi', 'query']);
          continue;
        }
        const size = SIZE[info.name] ?? 37;
        const first = Math.min(2000, Number(/\bfirst\s*:\s*(\d+)/.exec(o.args)?.[1] ?? 10));
        q[key(o)] = connection(info, o, size, Math.min(first, size), ['uiapi', 'query', o.name]);
      }
      uiapi[key(part)] = q;
    }
    data[key(top)] = uiapi;
  }
  // Validation reports each problem once, not once per record.
  const unique = errors.filter((e, i) => errors.findIndex((x) => x.message === e.message) === i);
  return { statusCode: 200, body: unique.length ? { data: null, errors: unique } : { data, errors: [] } };
}

// ---------------------------------------------------------------------------
// Anonymous Apex: a compile check for brackets, exceptions for throw and
// division by zero, and a debug log built from the script.
// ---------------------------------------------------------------------------

const HEADER = '65.0 APEX_CODE,FINEST;APEX_PROFILING,INFO;CALLOUT,INFO;DB,INFO;NBA,INFO;SYSTEM,DEBUG;VALIDATION,INFO;VISUALFORCE,INFO;WAVE,INFO;WORKFLOW,INFO';

/** Where brackets don't match, like the compiler would report it. */
function bracketProblem(code: string): { line: number; column: number; message: string } | null {
  const stack: { c: string; line: number; column: number }[] = [];
  const pairs: Record<string, string> = { ')': '(', '}': '{', ']': '[' };
  let line = 1;
  let column = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    column++;
    if (c === '\n') {
      line++;
      column = 0;
    } else if (c === "'") {
      i++;
      while (i < code.length && code[i] !== "'" && code[i] !== '\n') i += code[i] === '\\' ? 2 : 1;
    } else if (c === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i + 1] !== '\n') i++;
    } else if ('({['.includes(c)) stack.push({ c, line, column });
    else if (')}]'.includes(c)) {
      const top = stack.pop();
      if (!top || top.c !== pairs[c]) return { line, column, message: `Unexpected token '${c}'.` };
    }
  }
  const open = stack.pop();
  if (open) return { line, column: column + 1, message: `Missing '${{ '(': ')', '{': '}', '[': ']' }[open.c]}' at '<EOF>'` };
  return null;
}

/** A made-up value for a System.debug argument. */
function debugValue(expr: string, n: number, user: string): string {
  const e = expr.trim();
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < e.length; i++) {
    const c = e[i];
    if (c === "'") {
      let j = i + 1;
      while (j < e.length && e[j] !== "'") j += e[j] === '\\' ? 2 : 1;
      cur += e.slice(i, j + 1);
      i = j;
      continue;
    }
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if (c === '+' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  return parts
    .map((p) => {
      const x = p.trim();
      const lit = /^'((?:[^'\\]|\\.)*)'$/.exec(x);
      if (lit) return lit[1].replace(/\\(.)/g, '$1');
      if (/\.size\(\)$/.test(x)) return '5';
      if (/UserInfo\.getUserName\(\)/.test(x)) return user;
      if (/UserInfo\.getName\(\)/.test(x)) return 'Ana Okafor';
      if (/Limits\.getQueries\(\)/.test(x)) return '1';
      if (/Limits\.getCpuTime\(\)/.test(x)) return '42';
      if (/JSON\.serializePretty/.test(x)) return `{\n  "Id" : "${sfId('Account', n)}",\n  "Name" : "${COMPANIES[n % COMPANIES.length]}"\n}`;
      if (/JSON\.serialize/.test(x)) return `{"Id":"${sfId('Account', n)}","Name":"${COMPANIES[n % COMPANIES.length]}"}`;
      if (/\.Name$/.test(x)) return COMPANIES[n % COMPANIES.length];
      if (/\.Id$/.test(x)) return sfId('Account', n);
      if (/Date(Time)?\.(today|now)\(\)/.test(x)) return '2026-11-30 14:05:00';
      if (/^\d+(\.\d+)?$/.test(x)) return x;
      if (/^(true|false|null)$/.test(x)) return x;
      if (/^(i|j|k|n|x|y|count|total|sum|size|num)$/i.test(x)) return String(n);
      if (/^[a-z]\w*$/i.test(x)) return `(Account:{Id=${sfId('Account', n)}, Name=${COMPANIES[n % COMPANIES.length]}})`;
      return x;
    })
    .join('');
}

/**
 * Lines inside a for loop, with how many times the loop runs and where its
 * counter starts: `for (Integer i = 0; i < 3; i++)` runs 3 times from 0.
 * Loops over a list run 5 times, like the 5 accounts the preview returns.
 */
function loopLines(code: string): Map<number, { times: number; start: number }> {
  const inLoop = new Map<number, { times: number; start: number }>();
  const stack: ({ times: number; start: number } | null)[] = [];
  code.split('\n').forEach((text, i) => {
    const loop = stack.find(Boolean);
    if (loop) inLoop.set(i + 1, loop);
    for (let k = 0; k < text.length; k++) {
      if (text[k] === '{') {
        const head = text.slice(0, k);
        const counted = /\bfor\s*\(\s*\w+\s+(\w+)\s*=\s*(\d+)\s*;\s*\1\s*(<=?)\s*(\d+)/.exec(head);
        if (counted) {
          const start = Number(counted[2]);
          stack.push({ start, times: Math.max(0, Math.min(20, Number(counted[4]) - start + (counted[3] === '<=' ? 1 : 0))) });
        } else stack.push(/\bfor\s*\(/.test(head) ? { times: 5, start: 0 } : null);
      }
      if (text[k] === '}') stack.pop();
    }
  });
  return inLoop;
}

export function mockApex(code: string, user: string): ApexResult {
  const lines = code.replace(/\r\n?/g, '\n').split('\n');
  const head = [HEADER, ...lines.map((l) => `Execute Anonymous: ${l}`)];
  const problem = bracketProblem(code);
  if (problem) {
    return { success: false, compiled: false, compileProblem: problem.message, line: problem.line, column: problem.column, exceptionMessage: '', exceptionStackTrace: '', logs: `${head.join('\n')}\n` };
  }

  let ms = 0;
  let nanos = 1_812_330;
  const log: string[] = [];
  const stamp = (event: string, rest = '') => {
    ms += 1 + (nanos % 3);
    nanos += 180_000 + ((nanos * 7) % 900_000);
    const s = (n: number) => String(n).padStart(2, '0');
    log.push(`14:05:${s(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')} (${nanos})|${event}${rest ? `|${rest}` : ''}`);
  };

  stamp('USER_INFO', `[EXTERNAL]|${sfId('User', 3)}|${user}|(GMT+02:00) Eastern European Standard Time (Africa/Cairo)|GMT+02:00`);
  stamp('EXECUTION_STARTED');
  stamp('CODE_UNIT_STARTED', '[EXTERNAL]|execute_anonymous_apex');
  stamp('HEAP_ALLOCATE', '[95]|Bytes:3');

  const repeat = loopLines(code);
  let queries = 0;
  let rows = 0;
  let dml = 0;
  let thrown: { line: number; column: number; type: string; message: string } | null = null;

  for (let i = 0; i < lines.length && !thrown; i++) {
    const n = i + 1;
    const text = lines[i];
    const trimmed = text.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed === '}' || trimmed === '{') continue;
    const loop = repeat.get(n);
    const times = loop ? loop.times : 1;
    for (let r = 0; r < times && !thrown; r++) {
      stamp('STATEMENT_EXECUTE', `[${n}]`);
      const soql = /\[\s*(SELECT[^\]]+)\]/i.exec(text);
      if (soql) {
        queries++;
        const limit = Number(/\bLIMIT\s+(\d+)/i.exec(soql[1])?.[1] ?? 12);
        rows += limit;
        stamp('SOQL_EXECUTE_BEGIN', `[${n}]|Aggregations:0|${soql[1].replace(/\s+/g, ' ').trim()}`);
        stamp('SOQL_EXECUTE_END', `[${n}]|Rows:${limit}`);
        stamp('HEAP_ALLOCATE', `[${n}]|Bytes:${limit * 48}`);
      }
      const op = /^\s*(insert|update|upsert|delete)\s+(\w+)/i.exec(text);
      if (op) {
        dml++;
        stamp('DML_BEGIN', `[${n}]|Op:${op[1][0].toUpperCase()}${op[1].slice(1).toLowerCase()}|Type:Account|Rows:1`);
        stamp('DML_END', `[${n}]`);
      }
      const debug = /System\.debug\s*\(\s*(?:LoggingLevel\.(\w+)\s*,\s*)?([\s\S]*)\)\s*;\s*$/.exec(text);
      if (debug) {
        const level = (debug[1] ?? 'DEBUG').toUpperCase();
        stamp('USER_DEBUG', `[${n}]|${level}|${debugValue(debug[2], loop ? loop.start + r : i, user)}`);
      }
      const thr = /\bthrow\s+new\s+(\w+(?:\.\w+)?)\s*\(\s*'((?:[^'\\]|\\.)*)'/.exec(text);
      if (thr) thrown = { line: n, column: text.indexOf('throw') + 1, type: thr[1], message: thr[2] };
      if (/\/\s*0\b/.test(text.replace(/'(?:[^'\\]|\\.)*'/g, "''"))) thrown = { line: n, column: text.search(/\S/) + 1, type: 'System.MathException', message: 'Divide by 0' };
      if (/\bnull\s*\.\s*\w+|\.get\('missing'\)/.test(text)) thrown = { line: n, column: text.search(/\S/) + 1, type: 'System.NullPointerException', message: 'Attempt to de-reference a null object' };
    }
  }

  if (thrown) {
    stamp('EXCEPTION_THROWN', `[${thrown.line}]|${thrown.type}: ${thrown.message}`);
    stamp('HEAP_ALLOCATE', `[${thrown.line}]|Bytes:${40 + thrown.message.length}`);
    stamp('FATAL_ERROR', `${thrown.type}: ${thrown.message}\n\nAnonymousBlock: line ${thrown.line}, column ${thrown.column}\nAnonymousBlock: line ${thrown.line}, column ${thrown.column}`);
  }
  stamp('CUMULATIVE_LIMIT_USAGE');
  stamp(
    'LIMIT_USAGE_FOR_NS',
    `(default)|\n  Number of SOQL queries: ${queries} out of 100\n  Number of query rows: ${rows} out of 50000\n  Number of SOSL queries: 0 out of 20\n  Number of DML statements: ${dml} out of 150\n  Number of Publish Immediate DML: 0 out of 150\n  Number of DML rows: ${dml} out of 10000\n  Maximum CPU time: ${12 + lines.length * 3} out of 10000\n  Maximum heap size: 0 out of 6000000\n  Number of callouts: 0 out of 100\n  Number of Email Invocations: 0 out of 10\n  Number of future calls: 0 out of 50\n  Number of queueable jobs added to the queue: 0 out of 50\n  Number of Mobile Apex push calls: 0 out of 10`,
  );
  stamp('CUMULATIVE_LIMIT_USAGE_END');
  stamp('CODE_UNIT_FINISHED', 'execute_anonymous_apex');
  stamp('EXECUTION_FINISHED');

  const logs = `${[...head, ...log].join('\n')}\n`;
  if (thrown) {
    return {
      success: false,
      compiled: true,
      compileProblem: '',
      exceptionMessage: `${thrown.type}: ${thrown.message}`,
      exceptionStackTrace: `AnonymousBlock: line ${thrown.line}, column ${thrown.column}`,
      line: thrown.line,
      column: thrown.column,
      logs,
    };
  }
  return { success: true, compiled: true, compileProblem: '', exceptionMessage: '', exceptionStackTrace: '', line: -1, column: -1, logs };
}
