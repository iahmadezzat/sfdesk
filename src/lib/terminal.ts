// The Terminal page's rules: which keys the shell gets and which stay sfDesk's, keeping
// typed text in order on its way to the core, tab names, start folders and colors. The
// page itself is components/Terminal.tsx.

import { folderName } from './analyzer';
import type { CodePalette } from './code-themes';
import { pageDigit } from './page-keys';
import { isCommandsShortcut, isOpenOrgShortcut } from './palette';
import { shellArg } from './shell';

/** A terminal the core opened. */
export interface OpenedTerminal {
  id: number;
  /** "zsh" or "PowerShell". */
  shell: string;
  /** Where it started. */
  folder: string | null;
  /** The folder asked for isn't there, so it started in the home folder. */
  missing: boolean;
  /** The build of Windows, null elsewhere. */
  windowsBuild: number | null;
}

/** What the core sends from an open terminal. */
export interface TerminalEvents {
  output(bytes: Uint8Array): void;
  /** The shell ended, with its exit code when there is one. */
  exit(code: number | null): void;
}

export interface TerminalCalls {
  /** `raw` data is bytes, one in each character. */
  terminalWrite(id: number, data: string, raw: boolean): Promise<void>;
  terminalResize(id: number, cols: number, rows: number): Promise<void>;
  terminalSeen(id: number, bytes: number): Promise<void>;
  terminalClose(id: number): Promise<void>;
}

/** Drawn output is reported in pieces of this size, not for every line. The core stops at 512 KB. */
const REPORT = 64 * 1024;

/**
 * The window's end of one terminal. Calls to the core can overtake each other, so it
 * sends one at a time and joins what was typed meanwhile. It can be typed into before
 * the core has answered with the terminal's id: Windows asks where the cursor is first.
 */
export class TerminalLink {
  private id: number | null = null;
  private closed = false;
  private busy = false;
  private typed: { text: string; raw: boolean }[] = [];
  private size: [number, number] | null = null;
  private drawn = 0;

  constructor(private readonly core: TerminalCalls) {}

  opened(id: number) {
    // Closed while it was opening.
    if (this.closed) {
      void this.core.terminalClose(id).catch(() => {});
      return;
    }
    this.id = id;
    void this.flush();
  }

  type(text: string, raw = false) {
    if (this.closed || !text) return;
    const last = this.typed.at(-1);
    if (last?.raw === raw) last.text += text;
    else this.typed.push({ text, raw });
    void this.flush();
  }

  resize(cols: number, rows: number) {
    if (this.closed) return;
    this.size = [cols, rows];
    void this.flush();
  }

  /** The page has drawn this much, so the core may send more. */
  seen(bytes: number) {
    this.drawn += bytes;
    if (this.drawn < REPORT || this.id === null || this.closed) return;
    const n = this.drawn;
    this.drawn = 0;
    void this.core.terminalSeen(this.id, n).catch(() => {});
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.id !== null) void this.core.terminalClose(this.id).catch(() => {});
  }

  private async flush() {
    if (this.busy || this.id === null) return;
    this.busy = true;
    while (!this.closed && (this.size || this.typed.length)) {
      if (this.size) {
        const [cols, rows] = this.size;
        this.size = null;
        await this.core.terminalResize(this.id, cols, rows).catch(() => {});
      } else {
        const { text, raw } = this.typed.shift()!;
        await this.core.terminalWrite(this.id, text, raw).catch(() => {});
      }
    }
    this.busy = false;
  }
}

type Keys = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/**
 * What a key pressed in the terminal is for. 'shell' goes to the shell. 'app' is left
 * for sfDesk and the system. The rest are the page's own, and `type` is a key a Mac
 * terminal turns into another one.
 */
export type TerminalKey = 'shell' | 'app' | 'copy' | 'paste' | 'new' | 'close' | 'next' | 'previous' | { type: string };

/**
 * On macOS every ⌘ key is sfDesk's, as shells never see ⌘. On Windows and Linux the
 * shell gets the Ctrl keys it knows, also where sfDesk uses them elsewhere: Ctrl+R
 * searches the history there, Ctrl+K cuts the line and Ctrl+B goes back a letter.
 * sfDesk keeps the ones shells have no use for, like Ctrl+1.
 */
export function terminalKey(e: Keys, mac: boolean, selected: boolean): TerminalKey {
  if (e.code === 'Tab' && e.ctrlKey && !e.altKey && !e.metaKey) return e.shiftKey ? 'previous' : 'next';
  if (mac) {
    if (!e.metaKey) return 'shell';
    if (e.ctrlKey || e.altKey) return 'app';
    if (e.shiftKey) return e.code === 'BracketRight' ? 'next' : e.code === 'BracketLeft' ? 'previous' : 'app';
    // By the letter, not its place: ⌘C stays ⌘C on AZERTY and Dvorak keyboards.
    switch (letter(e)) {
      case 'c':
        return selected ? 'copy' : 'app';
      case 'v':
        return 'paste';
      case 'a':
        return 'shell';
      case 't':
        return 'new';
      case 'w':
        return 'close';
    }
    // The start and end of the line, and clearing it, as in a Mac text field.
    if (e.code === 'ArrowLeft') return { type: '\x01' };
    if (e.code === 'ArrowRight') return { type: '\x05' };
    if (e.code === 'Backspace') return { type: '\x15' };
    return 'app';
  }
  if (e.metaKey) return 'app';
  if (e.shiftKey && !e.ctrlKey && !e.altKey && e.code === 'Insert') return 'paste';
  if (!e.ctrlKey || e.altKey) return 'shell';
  const k = letter(e);
  if (k === 'v') return 'paste';
  if (k === 'c') return e.shiftKey ? 'copy' : selected ? 'copy' : 'shell';
  if (e.shiftKey && k === 't') return 'new';
  if (e.shiftKey && k === 'w') return 'close';
  if (pageDigit(e, mac) !== null || e.code === 'Comma' || isOpenOrgShortcut(e, mac) || isCommandsShortcut(e, mac)) return 'app';
  return 'shell';
}

/** The Latin letter of a key: what it types, or its place on keyboards that type another alphabet. */
function letter(e: Keys): string {
  const k = e.key.toLowerCase();
  if (/^[a-z]$/.test(k)) return k;
  return /^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase() ?? '';
}

/** Whether a key was pressed in a terminal. There, Windows shells keep Ctrl+K and Ctrl+R. */
export function shellHasKeys(target: unknown, mac: boolean): boolean {
  return !mac && typeof (target as Element | null)?.closest === 'function' && !!(target as Element).closest('[data-terminal]');
}

/**
 * Pasted text without control characters, except tabs and line breaks. A shell that marks
 * pastes, so that a pasted line break doesn't run anything, knows the end of one by an
 * escape code, and Ctrl+C ends one too. Text copied from a web page could hold either,
 * and then a command.
 */
export const cleanPaste = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');

/** The open tabs and the one that shows, null when there are none. */
export interface Tabs<T extends { id: number }> {
  all: T[];
  current: number | null;
}

export const openTab = <T extends { id: number }>(s: Tabs<T>, tab: T): Tabs<T> => ({ all: [...s.all, tab], current: tab.id });

/** Without that tab. The one after it shows instead, or the one before when it was the last. */
export function closeTab<T extends { id: number }>(s: Tabs<T>, id: number): Tabs<T> {
  const i = s.all.findIndex((x) => x.id === id);
  if (i < 0) return s;
  const all = s.all.filter((x) => x.id !== id);
  return { all, current: id === s.current ? (all[Math.min(i, all.length - 1)]?.id ?? null) : s.current };
}

/** The next tab or the one before, going round. */
export function stepTab<T extends { id: number }>(s: Tabs<T>, by: 1 | -1): Tabs<T> {
  const i = s.all.findIndex((x) => x.id === s.current);
  return i < 0 ? s : { ...s, current: s.all[(i + by + s.all.length) % s.all.length].id };
}

/** What "Insert connection" types: the flag that makes an sf command run on `target`. */
export const orgFlag = (target: string) => `--target-org ${shellArg(target)} `;

/** The folder's name, or "Home", with a number when another tab has it already. */
export function tabName(folder: string | null, home: string | null, taken: readonly string[]): string {
  const base = !folder || folder === home ? 'Home' : folderName(folder);
  let name = base;
  for (let n = 2; taken.includes(name); n++) name = `${base} ${n}`;
  return name;
}

/** The folders to offer for a new terminal: the active connection's project, the other connections', then recent ones. */
export function startFolders(active: string | null, projects: Readonly<Record<string, string>>, recent: readonly string[], home: string | null): string[] {
  return [...new Set([...(active ? [active] : []), ...recent, ...Object.values(projects)])].filter((p) => p !== home).slice(0, 10);
}

export interface TerminalPrefs {
  /** Folders picked by hand, newest first. */
  recent: string[];
  /** The note about the Microsoft Store copy was read. */
  storeNoteRead: boolean;
}

export function loadTerminalPrefs(raw: unknown): TerminalPrefs {
  const r = (raw ?? {}) as Partial<TerminalPrefs>;
  return {
    recent: Array.isArray(r.recent) ? r.recent.filter((x): x is string => typeof x === 'string').slice(0, 8) : [],
    storeNoteRead: r.storeNoteRead === true,
  };
}

const LIGHT = {
  black: '#24292f',
  red: '#cf222e',
  green: '#116329',
  yellow: '#7d4e00',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#9a6700',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
};

const DARK = {
  black: '#484f58',
  red: '#ff7b72',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39c5cf',
  white: '#b1bac4',
  brightBlack: '#6e7681',
  brightRed: '#ffa198',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#ffffff',
};

/** The terminal's colors: the background and text of the code theme, with the sixteen colors programs pick from. */
export function terminalColors(pal: CodePalette) {
  const background = pal.bg ?? (pal.dark ? '#1b1c20' : '#ffffff');
  const foreground = pal.fg ?? (pal.dark ? '#e6e7ea' : '#1f2328');
  return { background, foreground, cursor: foreground, cursorAccent: background, selectionBackground: pal.selection, ...(pal.dark ? DARK : LIGHT) };
}
