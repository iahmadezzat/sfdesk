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
