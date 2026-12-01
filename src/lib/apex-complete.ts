// Autocomplete for the Anonymous Apex editor. Inside [SELECT ...] it is the SOQL
// autocomplete. Elsewhere it offers keywords, types, the org's objects, variables
// declared above the caret, the fields of a record variable (and of related
// records, after a relationship like Owner.), and the methods of common system
// classes and of strings, lists, sets, maps, dates and numbers.

import { sortFields, type ObjectInfo } from './soql';
import { completeSoql, opensSuggestions, score, type CompleteOptions, type Completion, type Suggestion } from './soql-complete';

// ---------------------------------------------------------------------------
// What the caret is in: code, a comment, a string, or inline SOQL
// ---------------------------------------------------------------------------

type Where = { kind: 'code' } | { kind: 'comment' } | { kind: 'string' } | { kind: 'soql'; start: number; end: number };

const IDENT = /[A-Za-z0-9_]/;

/** True when "[" at `i` starts inline SOQL rather than a list index like list[0]. */
function opensSoql(text: string, i: number): boolean {
  let p = i - 1;
  while (p >= 0 && /\s/.test(text[p])) p--;
  if (p < 0) return true;
  if (IDENT.test(text[p])) {
    // "return [SELECT ...]" and "in [SELECT ...]" are queries; "list[0]" is an index.
    let q = p;
    while (q > 0 && IDENT.test(text[q - 1])) q--;
    return /^(return|in)$/i.test(text.slice(q, p + 1));
  }
  return text[p] !== ')' && text[p] !== ']';
}

/**
 * Walks the text once, and returns what `caret` is in plus a copy of the text up
 * to the caret where comments, strings and inline SOQL are blanked out, so
 * declarations can be read from it with simple patterns.
 */
export function apexContext(text: string, caret: number): { where: Where; code: string } {
  let code = '';
  let i = 0;
  const blank = (from: number, to: number) => {
    code += text.slice(from, Math.min(to, caret)).replace(/[^\n]/g, ' ');
  };
  while (i < caret) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      if (caret <= stop) return { where: { kind: 'comment' }, code };
      blank(i, stop);
      i = stop;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      if (caret < stop || end < 0) return { where: { kind: 'comment' }, code };
      blank(i, stop);
      i = stop;
    } else if (c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== "'" && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      if (caret <= j) return { where: { kind: 'string' }, code };
      blank(i, j + 1);
      i = j + 1;
    } else if (c === '[' && opensSoql(text, i)) {
      // The query runs to its "]", skipping any inside its quoted values.
      let j = i + 1;
      while (j < text.length && text[j] !== ']') {
        if (text[j] === "'") {
          j++;
          while (j < text.length && text[j] !== "'") j += text[j] === '\\' ? 2 : 1;
        }
        j++;
      }
      if (caret <= j) return { where: { kind: 'soql', start: i + 1, end: j }, code };
      blank(i, j + 1);
      i = j + 1;
    } else {
      code += c;
      i++;
    }
  }
  return { where: { kind: 'code' }, code };
}

// ---------------------------------------------------------------------------
// The Apex the list knows about
// ---------------------------------------------------------------------------

/** "debug(msg)": a method and its arguments. The caret goes inside the parentheses when it takes any. */
function method(sig: string, doc?: string): Suggestion {
  const name = sig.slice(0, sig.indexOf('('));
  const args = sig.slice(name.length + 1, -1);
  return { label: sig, insert: `${name}()`, kind: 'method', doc, back: args ? 1 : 0 };
}
const methods = (sigs: string[]) => sigs.map((s) => method(s));

const KEYWORDS = [
  'if', 'else', 'for', 'while', 'do', 'return', 'new', 'null', 'true', 'false', 'try', 'catch', 'finally', 'throw', 'break', 'continue',
  'insert', 'update', 'upsert', 'delete', 'undelete', 'merge', 'final', 'static', 'void', 'this', 'instanceof', 'switch on', 'when',
];

const TYPES = ['String', 'Integer', 'Long', 'Decimal', 'Double', 'Boolean', 'Date', 'Datetime', 'Time', 'Id', 'Blob', 'Object', 'SObject', 'Exception'];

const STATIC: Record<string, Suggestion[]> = {
  System: [
    method('debug(msg)', 'Writes to the debug log'),
    method('assert(condition)'),
    method('assertEquals(expected, actual)'),
    method('assertNotEquals(expected, actual)'),
    ...methods(['now()', 'today()', 'currentTimeMillis()', 'enqueueJob(queueable)', 'schedule(name, cron, job)', 'scheduleBatch(batch, name, minutes)', 'abortJob(jobId)', 'isBatch()', 'isFuture()', 'isQueueable()', 'isScheduled()']),
  ],
  Database: methods([
    'query(soql)', 'queryWithBinds(soql, binds, accessLevel)', 'countQuery(soql)', 'getQueryLocator(soql)', 'insert(records, allOrNone)', 'update(records, allOrNone)',
    'upsert(records, field, allOrNone)', 'delete(records, allOrNone)', 'undelete(records, allOrNone)', 'merge(master, duplicate)', 'executeBatch(batch, size)',
    'setSavepoint()', 'rollback(savepoint)', 'emptyRecycleBin(records)',
  ]),
  Math: methods(['abs(n)', 'ceil(n)', 'floor(n)', 'max(a, b)', 'min(a, b)', 'mod(a, b)', 'pow(n, exponent)', 'random()', 'round(n)', 'roundToLong(n)', 'sqrt(n)', 'exp(n)', 'log(n)', 'log10(n)']),
  JSON: methods(['serialize(value)', 'serializePretty(value)', 'deserialize(json, type)', 'deserializeStrict(json, type)', 'deserializeUntyped(json)', 'createGenerator(pretty)', 'createParser(json)']),
  UserInfo: methods([
    'getUserId()', 'getUserName()', 'getName()', 'getFirstName()', 'getLastName()', 'getUserEmail()', 'getProfileId()', 'getUserRoleId()', 'getUserType()',
    'getOrganizationId()', 'getOrganizationName()', 'getLocale()', 'getLanguage()', 'getTimeZone()', 'getDefaultCurrency()', 'isMultiCurrencyOrganization()',
  ]),
  Limits: methods([
    'getQueries()', 'getLimitQueries()', 'getQueryRows()', 'getLimitQueryRows()', 'getDmlStatements()', 'getLimitDmlStatements()', 'getDmlRows()', 'getLimitDmlRows()',
    'getCpuTime()', 'getLimitCpuTime()', 'getHeapSize()', 'getLimitHeapSize()', 'getCallouts()', 'getLimitCallouts()', 'getFutureCalls()', 'getLimitFutureCalls()',
    'getQueueableJobs()', 'getLimitQueueableJobs()', 'getEmailInvocations()', 'getLimitEmailInvocations()',
  ]),
  String: methods(['valueOf(value)', 'isBlank(s)', 'isNotBlank(s)', 'isEmpty(s)', 'isNotEmpty(s)', 'join(items, separator)', 'format(template, args)', 'escapeSingleQuotes(s)', 'fromCharArray(chars)']),
  Date: methods(['today()', 'newInstance(year, month, day)', 'valueOf(value)', 'parse(text)', 'isLeapYear(year)', 'daysInMonth(year, month)']),
  Datetime: methods(['now()', 'newInstance(year, month, day, hour, minute, second)', 'newInstanceGmt(year, month, day, hour, minute, second)', 'valueOf(value)', 'valueOfGmt(value)', 'parse(text)']),
  Integer: methods(['valueOf(value)']),
  Long: methods(['valueOf(value)']),
  Decimal: methods(['valueOf(value)']),
  Double: methods(['valueOf(value)']),
  Boolean: methods(['valueOf(value)']),
  Id: methods(['valueOf(value)']),
  Blob: methods(['valueOf(text)', 'toPdf(text)']),
  Schema: [...methods(['getGlobalDescribe()', 'describeSObjects(names)']), { label: 'SObjectType', insert: 'SObjectType.', kind: 'class', again: true }],
  Crypto: methods(['generateAesKey(size)', 'encrypt(algorithm, key, iv, data)', 'decrypt(algorithm, key, iv, data)', 'encryptWithManagedIV(algorithm, key, data)', 'decryptWithManagedIV(algorithm, key, data)', 'generateDigest(algorithm, data)', 'generateMac(algorithm, data, key)', 'getRandomInteger()', 'getRandomLong()']),
  EncodingUtil: methods(['base64Encode(blob)', 'base64Decode(text)', 'urlEncode(text, encoding)', 'urlDecode(text, encoding)', 'convertToHex(blob)']),
  Messaging: [...methods(['sendEmail(messages)']), { label: 'SingleEmailMessage', insert: 'SingleEmailMessage', kind: 'class' }],
  Url: methods(['getOrgDomainUrl()', 'getCurrentRequestUrl()']),
};

/** Classes that are made with "new" rather than used through static methods. */
const CONSTRUCTED = ['Http', 'HttpRequest', 'HttpResponse', 'Pattern', 'Savepoint'];

const SOBJECT_METHODS = methods(['get(field)', 'put(field, value)', 'getSObject(relationship)', 'getSObjects(relationship)', 'getSObjectType()', 'getPopulatedFieldsAsMap()', 'isSet(field)', 'clone()', 'addError(message)']);
const EXCEPTION_METHODS = methods(['getMessage()', 'getLineNumber()', 'getStackTraceString()', 'getTypeName()', 'getCause()']);

const INSTANCE: Record<string, Suggestion[]> = {
  string: methods([
    'length()', 'substring(start, end)', 'indexOf(text)', 'contains(text)', 'containsIgnoreCase(text)', 'startsWith(prefix)', 'endsWith(suffix)', 'equals(other)',
    'equalsIgnoreCase(other)', 'toUpperCase()', 'toLowerCase()', 'trim()', 'replace(target, replacement)', 'replaceAll(regex, replacement)', 'split(regex)',
    'left(length)', 'right(length)', 'mid(start, length)', 'abbreviate(maxWidth)', 'capitalize()', 'remove(text)', 'reverse()', 'countMatches(text)',
    'leftPad(length)', 'rightPad(length)', 'normalizeSpace()', 'deleteWhitespace()', 'isNumeric()', 'isAlpha()', 'escapeHtml4()', 'unescapeHtml4()',
  ]),
  list: methods(['add(item)', 'addAll(items)', 'get(index)', 'set(index, item)', 'size()', 'isEmpty()', 'clear()', 'contains(item)', 'indexOf(item)', 'remove(index)', 'sort()', 'clone()', 'deepClone()', 'equals(other)']),
  set: methods(['add(item)', 'addAll(items)', 'contains(item)', 'containsAll(items)', 'remove(item)', 'removeAll(items)', 'retainAll(items)', 'size()', 'isEmpty()', 'clear()', 'clone()']),
  map: methods(['get(key)', 'put(key, value)', 'putAll(other)', 'containsKey(key)', 'keySet()', 'values()', 'remove(key)', 'size()', 'isEmpty()', 'clear()', 'clone()']),
  date: methods(['addDays(days)', 'addMonths(months)', 'addYears(years)', 'day()', 'month()', 'year()', 'dayOfYear()', 'daysBetween(other)', 'monthsBetween(other)', 'format()', 'toStartOfMonth()', 'toStartOfWeek()', 'isSameDay(other)']),
  datetime: methods(['addDays(days)', 'addHours(hours)', 'addMinutes(minutes)', 'addSeconds(seconds)', 'addMonths(months)', 'addYears(years)', 'date()', 'time()', 'format()', 'format(pattern)', 'formatGmt(pattern)', 'formatLong()', 'getTime()', 'hour()', 'minute()', 'second()', 'day()', 'month()', 'year()']),
  decimal: methods(['setScale(scale)', 'round()', 'scale()', 'abs()', 'divide(divisor, scale)', 'pow(exponent)', 'stripTrailingZeros()', 'toPlainString()', 'format()', 'intValue()', 'longValue()', 'doubleValue()']),
  integer: methods(['format()']),
  long: methods(['format()', 'intValue()']),
  double: methods(['format()', 'intValue()', 'longValue()', 'round()']),
  id: methods(['getSObjectType()', 'to15()', 'equals(other)']),
  blob: methods(['size()', 'toString()']),
  http: methods(['send(request)']),
  httprequest: methods(['setEndpoint(url)', 'setMethod(method)', 'setBody(body)', 'setHeader(name, value)', 'setTimeout(ms)', 'getBody()', 'getEndpoint()', 'getMethod()']),
  httpresponse: methods(['getBody()', 'getStatusCode()', 'getStatus()', 'getHeader(name)', 'getHeaderKeys()']),
  sobject: SOBJECT_METHODS,
};

// ---------------------------------------------------------------------------
// Variables declared above the caret
// ---------------------------------------------------------------------------

const NOT_TYPES = new Set(['return', 'new', 'throw', 'else', 'when', 'case', 'insert', 'update', 'upsert', 'delete', 'undelete', 'merge', 'instanceof', 'final', 'static', 'transient', 'in']);

/**
 * Variables declared in `code` (comments, strings and queries already blanked):
 * "Account a = ...", "List<Account> rows;", "for (Contact c : ...)", "catch (DmlException e)".
 * Lower-case name to type; the last declaration wins.
 */
export function declarations(code: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /\b([A-Za-z_][\w.]*(?:\s*<[^;=(){}]*>)?(?:\s*\[\s*\])?)\s+([A-Za-z_]\w*)\s*(?==|;|:|,|\))/g;
  for (const m of code.matchAll(re)) {
    const type = m[1].replace(/\s+/g, '');
    const head = type.split(/[<[.]/)[0].toLowerCase();
    if (NOT_TYPES.has(head) || NOT_TYPES.has(m[2].toLowerCase())) continue;
    out.set(m[2].toLowerCase(), type);
  }
  return out;
}

/** The type of one element of a list or set type, or null when it isn't one. */
function elementOf(type: string): string | null {
  const arr = /^(.+)\[\]$/.exec(type);
  if (arr) return arr[1];
  const m = /^(?:List|Set)<(.+)>$/i.exec(type);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// Completion
// ---------------------------------------------------------------------------

/**
 * The word from `from` to `to` ends a statement: nothing follows it on its line,
 * and no parenthesis or bracket is open since the block began. So a method
 * chosen there gets its semicolon: "System.debug();", but not inside
 * "for (...", "foo(bar(" or a collection initializer like "new Set<String>{".
 * `code` is the text up to the caret with comments, strings and queries blanked.
 */
export function endsStatement(code: string, text: string, from: number, to: number): boolean {
  const eol = text.indexOf('\n', to);
  if (text.slice(to, eol < 0 ? text.length : eol).trim()) return false;
  let depth = 0;
  for (let i = Math.min(from, code.length) - 1; i >= 0; i--) {
    const c = code[i];
    if (c === ')' || c === ']') depth++;
    else if (c === '(' || c === '[') {
      if (!depth) return false;
      depth--;
    } else if (c === '}' && !depth) return true;
    else if (c === '{' && !depth) {
      let p = i - 1;
      while (p >= 0 && /\s/.test(code[p])) p--;
      // "new List<Integer>{" or "new String[]{" starts values, not a block.
      return code[p] !== '>' && code[p] !== ']';
    }
  }
  return true;
}

export function completeApex(text: string, caret: number, opts: CompleteOptions): Completion | null {
  const { where, code } = apexContext(text, caret);
  if (where.kind === 'comment' || where.kind === 'string') return null;
  if (where.kind === 'soql') {
    const c = completeSoql(text.slice(where.start, where.end), caret - where.start, opts);
    return c && { ...c, from: c.from + where.start, to: c.to + where.start };
  }

  const need = new Set<string>();
  let loading: string | null = null;
  const objectNamed = (name: string): string | undefined => opts.objects.find((o) => o.toLowerCase() === name.toLowerCase());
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

  // The word at the caret, and the dotted path before it ("acc.Owner.").
  let from = caret;
  let to = caret;
  while (from > 0 && IDENT.test(text[from - 1])) from--;
  while (to < text.length && IDENT.test(text[to])) to++;
  const prefix = text.slice(from, caret);
  if (/^[0-9]/.test(prefix)) return null;
  const path: { name: string; indexed: boolean }[] = [];
  let p = from;
  while (text[p - 1] === '.') {
    let end = p - 1;
    let indexed = false;
    // A list element: rows[0].
    if (text[end - 1] === ']') {
      const open = text.lastIndexOf('[', end - 1);
      if (open < 0) return null;
      end = open;
      indexed = true;
    }
    let s = end;
    while (s > 0 && IDENT.test(text[s - 1])) s--;
    // Something we can't follow, like a method call: getList().
    if (s === end) return null;
    path.unshift({ name: text.slice(s, end), indexed });
    p = s;
  }

  const statementEnd = endsStatement(code, text, from, to);
  const finish = (items: Suggestion[]): Completion | null => {
    const ranked = items
      .map((s) => (statementEnd && s.kind === 'method' ? { ...s, insert: `${s.insert};`, back: (s.back ?? 0) + 1 } : s))
      .map((s, i) => ({ s, i, r: score(s, prefix) }))
      .filter((x) => x.r > 0)
      .sort((a, b) => b.r - a.r || (prefix ? a.s.label.localeCompare(b.s.label, undefined, { sensitivity: 'base' }) : 0) || a.i - b.i)
      .map((x) => x.s);
    const word = (s: Suggestion) => s.insert.replace(/\(\);?$/, '');
    if (ranked.length === 1 && word(ranked[0]) === prefix && !ranked[0].again) return loading ? { from, to, prefix, items: [], need: [...need], loading } : null;
    if (!ranked.length && !loading) return null;
    return { from, to, prefix, items: ranked.slice(0, 300), need: [...need], loading };
  };

  const vars = declarations(code);

  const fieldItems = (info: ObjectInfo, withRelationships: boolean): Suggestion[] => {
    const out: Suggestion[] = [];
    for (const f of sortFields(info.fields)) {
      out.push({ label: f.name, insert: f.name, kind: 'field', detail: f.type, doc: f.label, type: f.type });
      if (withRelationships && f.relationshipName && f.referenceTo?.length === 1) {
        out.push({ label: f.relationshipName, insert: `${f.relationshipName}.`, kind: 'relationship', detail: `→ ${f.referenceTo[0]}`, doc: f.label, again: true });
      }
    }
    return out;
  };

  /** Members of a value of this type, after following `rest` (relationships of a record). */
  const membersOf = (type: string, rest: string[]): Suggestion[] | null => {
    const t = type.replace(/\s+/g, '');
    const lowerT = t.toLowerCase();
    if (/^map</i.test(t)) return rest.length ? null : INSTANCE.map;
    if (elementOf(t)) return rest.length ? null : /^set</i.test(t) ? INSTANCE.set : INSTANCE.list;
    const obj = objectNamed(t);
    if (obj) {
      let info = describe(obj);
      for (const step of rest) {
        if (!info) return [];
        const f = info.fields.find((x) => x.relationshipName?.toLowerCase() === step.toLowerCase());
        if (!f?.referenceTo || f.referenceTo.length !== 1) return null;
        info = describe(f.referenceTo[0]);
      }
      return info ? [...fieldItems(info, true), ...SOBJECT_METHODS] : [];
    }
    if (rest.length) return null;
    if (/exception$/i.test(t)) return EXCEPTION_METHODS;
    return INSTANCE[lowerT] ?? null;
  };

  // Something after a dot.
  if (path.length) {
    const [first, ...rest] = path;
    const declared = vars.get(first.name.toLowerCase());
    if (declared) {
      const type = first.indexed ? elementOf(declared.replace(/\s+/g, '')) : declared;
      const items = type ? membersOf(type, rest.map((r) => r.name)) : null;
      return items ? finish(items) : null;
    }
    if (first.indexed) return null;
    const cls = Object.keys(STATIC).find((k) => k.toLowerCase() === first.name.toLowerCase());
    if (cls && !rest.length) return finish(STATIC[cls]);
    // A field token of an object: Account.Name.
    const obj = objectNamed(first.name);
    if (obj && !rest.length) {
      const info = describe(obj);
      return finish([...(info ? fieldItems(info, false) : []), { label: 'SObjectType', insert: 'SObjectType', kind: 'class' }]);
    }
    return null;
  }

  const typeItems = (): Suggestion[] => [
    { label: 'List<>', insert: 'List<>', kind: 'class', back: 1 },
    { label: 'Set<>', insert: 'Set<>', kind: 'class', back: 1 },
    { label: 'Map<>', insert: 'Map<>', kind: 'class', back: 1 },
    ...[...TYPES, ...CONSTRUCTED].map((n): Suggestion => ({ label: n, insert: n, kind: 'class' })),
    ...opts.objects.map((n): Suggestion => ({ label: n, insert: n, kind: 'object' })),
  ];

  // After "new" (and inside List<...>), only types.
  const before = code.slice(0, from);
  if (/\bnew\s+$/i.test(before) || /<\s*$|<[^<>;]*,\s*$/.test(before)) return finish(typeItems());

  const varItems = [...vars].map(([name, type]): Suggestion => {
    // The name as it was written, from the code.
    const written = new RegExp(`\\b(${name})\\b`, 'i').exec(code)?.[1] ?? name;
    return { label: written, insert: written, kind: 'variable', detail: type };
  });
  return finish([
    ...varItems,
    ...KEYWORDS.map((k): Suggestion => ({ label: k, insert: k, kind: 'keyword' })),
    ...Object.keys(STATIC).map((n): Suggestion => ({ label: n, insert: n, kind: 'class' })),
    ...typeItems().filter((s) => !(s.kind === 'class' && STATIC[s.label])),
  ]);
}

/** Typing one of these opens the suggestions. */
export function opensApexSuggestions(typed: string, textBefore: string): boolean {
  const { where } = apexContext(textBefore, textBefore.length);
  if (where.kind === 'soql') return opensSuggestions(typed, textBefore.slice(where.start));
  if (where.kind !== 'code') return false;
  if (/^[A-Za-z_.]$/.test(typed)) return true;
  return typed === ' ' && /\bnew\s$/i.test(textBefore);
}
