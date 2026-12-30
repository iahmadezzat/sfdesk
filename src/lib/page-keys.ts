// The page shortcuts: Command-1 to 9 and 0 (Ctrl on Windows). They open the pages in the
// sidebar's order until someone picks their own in Settings > Shortcuts.

type Keys = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** The digits, in the order the pages take them. */
export const PAGE_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const;

/**
 * The page behind each digit, in PAGE_DIGITS order, or '' for none. `saved` is the
 * setting: empty for the sidebar's order, which follows the pages `shown`. A picked page
 * that is hidden now keeps its digit, so it's back when the page is.
 */
export function pageKeys<V extends string>(saved: readonly string[], shown: readonly V[], all: readonly V[]): (V | '')[] {
  return PAGE_DIGITS.map((_, i) => (saved.length ? (all.find((v) => v === saved[i]) ?? '') : (shown[i] ?? '')));
}

/** Gives digit `i` a page, or none. A page another digit opened swaps places, so each keeps one shortcut. */
export function pickPageKey<V extends string>(keys: readonly (V | '')[], i: number, page: V | ''): (V | '')[] {
  const from = page ? keys.indexOf(page) : -1;
  return keys.map((v, j) => (j === i ? page : j === from ? keys[i] : v));
}

/** What to save for these keys: nothing when they are the sidebar's order, so they go on following it. */
export function savedPageKeys<V extends string>(keys: readonly (V | '')[], shown: readonly V[]): string[] {
  return keys.every((v, i) => v === (shown[i] ?? '')) ? [] : [...keys];
}

/** A page's shortcut as the system writes it, or null when it has none. The terminal has one of its own besides a digit. */
export function pageShortcut<V extends string>(mac: boolean, keys: readonly (V | '')[], page: V): string | null {
  const i = keys.indexOf(page);
  if (i >= 0) return digitShortcut(mac, PAGE_DIGITS[i]);
  return page === 'terminal' ? terminalShortcut(mac) : null;
}

export const digitShortcut = (mac: boolean, digit: string) => (mac ? `⌘${digit}` : `Ctrl+${digit}`);

export const terminalShortcut = (mac: boolean) => (mac ? '⌃`' : 'Ctrl+`');

/**
 * Control-backquote, as in Visual Studio Code: opens the terminal, and goes back from it.
 * By the key's place, left of the 1, or by what it types. On a Mac, keyboards with a key
 * between the left Shift and the Z call that one Backquote and the one left of the 1
 * IntlBackslash, so there both work.
 */
export function isTerminalShortcut(e: Keys, mac: boolean): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.code === 'Backquote' || e.key === '`' || (mac && e.code === 'IntlBackslash'));
}

/**
 * Which of PAGE_DIGITS a Command-digit press (Ctrl on Windows) is, or null. The number row
 * counts by its place, as some keyboards type digits there only with Shift. The keypad
 * counts too, except as arrows and Home or End, which it is on Windows with Num Lock off.
 */
export function pageDigit(e: Keys, mac: boolean): number | null {
  if (e.altKey || e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return null;
  const m = /^(Digit|Numpad)([0-9])$/.exec(e.code);
  if (!m || (m[1] === 'Numpad' && [...e.key].length !== 1)) return null;
  return (PAGE_DIGITS as readonly string[]).indexOf(m[2]);
}
