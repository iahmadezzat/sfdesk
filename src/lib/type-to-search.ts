// Typing on a page with nothing to type in starts its search, as in a file manager: the
// cursor goes to the search box and the key lands there. `useTypeToSearch` does that for
// a page; this decides which keys count.

import { isTextField } from './webmenu';

type Keys = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'defaultPrevented'>;

/**
 * A key that types a character: a letter, digit or symbol in any alphabet. On macOS ⌥
 * types too (⌥2 is ™); elsewhere Alt is for menus. Space isn't one, as it presses the
 * focused button, ticks its checkbox or scrolls the list.
 */
export function typesCharacter(e: Keys, mac: boolean): boolean {
  if (e.metaKey || e.ctrlKey || (e.altKey && !mac)) return false;
  return [...e.key.trim()].length === 1;
}

/** Whether a key press starts the page's search: not from a text field, nor with a dialog or menu open over the page. */
export function startsSearch(e: Keys & { target: unknown }, mac: boolean, doc: { querySelector(selector: string): unknown } = document): boolean {
  if (e.defaultPrevented || !typesCharacter(e, mac)) return false;
  // A closed drop-down counts too: it keeps the focus after a choice, where typing would
  // change that choice. An open one keeps its keys, as they never reach the page.
  const el = e.target as Partial<HTMLInputElement> | null;
  if (el?.tagName && isTextField({ tagName: el.tagName, type: el.type, disabled: el.disabled })) return false;
  return !doc.querySelector('[aria-modal="true"], [role="menu"]');
}
