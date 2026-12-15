// The Anonymous Apex page's logic: script tabs, what `sf apex run` returns,
// and reading the debug log.

export const STARTER_APEX = `List<Account> accounts = [SELECT Id, Name FROM Account ORDER BY CreatedDate DESC LIMIT 5];
for (Account a : accounts) {
    System.debug(a.Name);
}
System.debug(LoggingLevel.INFO, accounts.size() + ' accounts');
`;

export interface ApexTab {
  id: string;
  title: string;
  code: string;
  pinned: boolean;
}

/** What `sf apex run --json` returns, for a run that worked and for one that didn't. */
export interface ApexResult {
  success: boolean;
  compiled: boolean;
  compileProblem?: string;
  exceptionMessage?: string;
  exceptionStackTrace?: string;
  line?: number;
  column?: number;
  logs?: string;
}

/** Pinned tabs first, each group in the order it was opened. */
export function orderTabs(tabs: ApexTab[]): ApexTab[] {
  return [...tabs.filter((t) => t.pinned), ...tabs.filter((t) => !t.pinned)];
}

/** "Script N" with the lowest N not in use. */
export function nextTitle(tabs: ApexTab[]): string {
  const used = new Set(tabs.map((t) => t.title.toLowerCase()));
  let n = 1;
  while (used.has(`script ${n}`)) n++;
  return `Script ${n}`;
}

/** The tab to show after closing one: the next tab, or the one before it. */
export function afterClose(tabs: ApexTab[], closing: string, active: string): string | null {
  const left = tabs.filter((t) => t.id !== closing);
  if (!left.length) return null;
  if (active !== closing) return active;
  const i = tabs.findIndex((t) => t.id === closing);
  return (left[i] ?? left[i - 1] ?? left[0]).id;
}

export interface LogEntry {
  /** Index in the log, for keys. */
  n: number;
  time: string | null;
  /** Nanoseconds since the transaction started, from the time stamp. */
  ns: number | null;
  event: string | null;
  /** The Apex line, for events that name one. */
  line: number | null;
  /** USER_DEBUG level, like DEBUG or ERROR. */
  level: string | null;
  /** For USER_DEBUG, the message. Otherwise the rest of the line. Continuation lines are joined with \n. */
  text: string;
}

const STAMP = /^(\d{2}:\d{2}:\d{2}\.\d{1,3}) \((\d+)\)\|([A-Z_]+)(?:\|(.*))?$/;

/**
 * Splits a debug log into entries. Each entry starts with a time stamp and an
 * event; lines that don't start that way belong to the entry before them (a
 * multi-line debug message, the limits summary). The header and the
 * "Execute Anonymous" lines come before the first stamp and stand alone.
 */
export function parseLog(log: string): LogEntry[] {
  const out: LogEntry[] = [];
  let stamped = false;
  for (const raw of log.replace(/\r\n?/g, '\n').split('\n')) {
    const m = STAMP.exec(raw);
    if (m) {
      stamped = true;
      const [, time, nanos, event, rest = ''] = m;
      let line: number | null = null;
      let level: string | null = null;
      let text = rest;
      const at = /^\[(\d+)\]/.exec(rest);
      if (at) line = Number(at[1]);
      if (event === 'USER_DEBUG') {
        const d = /^\[(\d+|EXTERNAL)\]\|([A-Z]+)\|([\s\S]*)$/.exec(rest);
        if (d) {
          level = d[2];
          text = d[3];
        }
      }
      out.push({ n: out.length, time, ns: Number(nanos), event, line, level, text });
    } else if (stamped && out.length) {
      out[out.length - 1].text += `\n${raw}`;
    } else if (raw.trim()) {
      out.push({ n: out.length, time: null, ns: null, event: null, line: null, level: null, text: raw });
    }
  }
  // A log ends with a line break, which leaves an empty continuation behind.
  for (const e of out) e.text = e.text.replace(/\n+$/, '');
  return out;
}

export const isDebug = (e: LogEntry) => e.event === 'USER_DEBUG';

/** Entries that contain the search text, in the message or the event name. */
export function filterLog(entries: LogEntry[], debugOnly: boolean, search: string): LogEntry[] {
  const q = search.trim().toLowerCase();
  return entries.filter((e) => (!debugOnly || isDebug(e)) && (!q || e.text.toLowerCase().includes(q) || (e.event ?? '').toLowerCase().includes(q)));
}

/** The debug lines alone, one message per entry, for Copy in Debug only mode. */
export function debugText(entries: LogEntry[]): string {
  return entries
    .filter(isDebug)
    .map((e) => `${e.line === null ? '' : `[${e.line}] `}${e.level ?? ''} ${e.text}`)
    .join('\n');
}

/** The first line of an exception's stack trace that points into the script. */
export function scriptLine(stack: string | undefined): { line: number; column: number } | null {
  const m = /AnonymousBlock: line (\d+), column (\d+)/.exec(stack ?? '');
  return m ? { line: Number(m[1]), column: Number(m[2]) } : null;
}

/** What Run sends when part of a script is selected. */
export interface ApexPart {
  /** The selection, after blank lines and spaces that put it on the same lines and columns as in the editor. */
  code: string;
  /** The first and last line with code on them, for "Runs lines 4–9". */
  first: number;
  last: number;
  /** The blank lines added in front of the selection. */
  padLines: number;
  /** The spaces (and tabs) added where the selection's first line starts. That line always has code on it. */
  padFirst: string;
}

const lineOf = (code: string, at: number) => {
  let n = 1;
  for (let i = code.indexOf('\n'); i >= 0 && i < at; i = code.indexOf('\n', i + 1)) n++;
  return n;
};

/**
 * The selected part of a script, to run on its own. Null when nothing but
 * blank space is selected, or when the selection holds all of the script's
 * code, so Run runs the whole script.
 *
 * Salesforce numbers lines from the start of what it's sent, so the selection
 * goes after a blank line for each line above it, and spaces for what comes
 * before it on its first line. Compile errors, exceptions and the debug log
 * then name the same lines and columns as the editor.
 */
export function selectedPart(code: string, from: number, to: number): ApexPart | null {
  // The offsets are the text area's, whose line breaks are always \n.
  code = code.replace(/\r\n?/g, '\n');
  let a = Math.max(0, Math.min(from, to));
  const b = Math.min(code.length, Math.max(from, to));
  const lead = code.slice(a, b).search(/\S/);
  if (lead < 0) return null;
  if (!code.slice(0, a).trim() && !code.slice(b).trim()) return null;
  const lineStart = (i: number) => (i === 0 ? 0 : code.lastIndexOf('\n', i - 1) + 1);
  // Blank space before the first line with code isn't sent, so the first line
  // sent always has code on it.
  a = Math.max(a, lineStart(a + lead));
  const text = code.slice(a, b);
  const padLines = lineOf(code, a) - 1;
  const padFirst = code.slice(lineStart(a), a).replace(/[^\t]/g, ' ');
  return { code: '\n'.repeat(padLines) + padFirst + text, first: padLines + 1, last: lineOf(code, a + text.trimEnd().length - 1), padLines, padFirst };
}

/** "line 4" or "lines 4–9". */
export const linesLabel = (p: { first: number; last: number }) => (p.first === p.last ? `line ${p.first}` : `lines ${p.first}–${p.last}`);

/**
 * A log of a selection's run without the padding `selectedPart` added: the log
 * repeats the script at the top, one "Execute Anonymous:" line per line, and
 * the blank ones and the spaces in front of the first line are sfDesk's, not
 * the person's.
 */
export function unpadLog(log: string, part: Pick<ApexPart, 'padLines' | 'padFirst'>): string {
  if (!part.padLines && !part.padFirst) return log;
  const lines = log.split('\n');
  const out: string[] = [];
  let blanks = part.padLines;
  let first = !!part.padFirst;
  let i = 0;
  for (; i < lines.length; i++) {
    const raw = lines[i];
    if (STAMP.test(raw.replace(/\r$/, ''))) break;
    const m = /^Execute Anonymous: ?(.*?)(\r?)$/.exec(raw);
    if (m && blanks > 0 && !m[1].trim()) {
      blanks--;
      continue;
    }
    if (m) {
      blanks = 0;
      if (first) {
        first = false;
        if (m[1].startsWith(part.padFirst)) {
          out.push(`Execute Anonymous: ${m[1].slice(part.padFirst.length)}${m[2]}`);
          continue;
        }
      }
    }
    out.push(raw);
  }
  return [...out, ...lines.slice(i)].join('\n');
}

/** Character offset of a 1-based line and column, for moving the caret there. */
export function offsetOf(code: string, line: number, column: number): number {
  let at = 0;
  for (let l = 1; l < line; l++) {
    const nl = code.indexOf('\n', at);
    if (nl < 0) return code.length;
    at = nl + 1;
  }
  const end = code.indexOf('\n', at);
  return Math.min(at + Math.max(0, column - 1), end < 0 ? code.length : end);
}

/** A log file name: the tab and the time. */
export function logName(title: string, at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${title} ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}.${p(at.getMinutes())}`;
}
