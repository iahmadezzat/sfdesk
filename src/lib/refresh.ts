// ⌘R (Ctrl+R on Windows and Linux) presses the refresh button on screen, the way
// a browser reloads the page. Each page marks its refresh button with
// `refreshProps`; App listens for the keys and presses the one that shows.

type Keys = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/**
 * ⌘R on macOS; Ctrl+R or F5 on Windows and Linux, as in a browser. With Shift
 * (or Ctrl+F5), a browser's reload without its cache, it does the same. On
 * Windows the webview reloads itself on these keys, which would start sfDesk
 * over and lose every open page, so the app takes all of them.
 */
export function isRefreshShortcut(e: Keys, mac: boolean): boolean {
  if (e.altKey) return false;
  if (e.code === 'F5') return !mac && !e.metaKey;
  if (e.code !== 'KeyR') return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export const refreshShortcut = (mac: boolean) => (mac ? '⌘R' : 'Ctrl+R');

export interface RefreshKeyProps {
  /** What the button does, in words for ⌘K. */
  'data-refresh': string;
  title: string;
  'aria-keyshortcuts': string;
}

/**
 * Props for the refresh button ⌘R presses: its tooltip names the keys. `what`
 * is how ⌘K lists it (the button's label by default); `note` goes after the
 * keys in the tooltip, like when it was last updated.
 */
export function refreshProps(mac: boolean, label: string, opts: { what?: string; note?: string } = {}): RefreshKeyProps {
  return {
    'data-refresh': opts.what ?? label,
    title: `${label} (${refreshShortcut(mac)})${opts.note ? `. ${opts.note}.` : ''}`,
    'aria-keyshortcuts': mac ? 'Meta+R' : 'Control+R',
  };
}

/** What `refreshButton` needs of the document and its buttons, so tests can pass their own. */
interface Button {
  disabled: boolean;
  getAttribute(name: string): string | null;
  getClientRects(): { length: number };
  click(): void;
}
interface Root {
  querySelectorAll(selector: string): ArrayLike<unknown>;
}

/**
 * The refresh button ⌘R presses: a marked one that shows (pages kept open in
 * the background are hidden). With a dialog open, only one in that dialog.
 * The last one wins, so a panel drawn over the page, like the record panel,
 * goes before the page's own button. Null when nothing on screen refreshes.
 */
export function refreshButton<B extends Button = HTMLButtonElement>(doc: Root = document): B | null {
  const modals = Array.from(doc.querySelectorAll('[aria-modal="true"]')) as Root[];
  const scope = modals.length ? modals[modals.length - 1] : doc;
  const shown = (Array.from(scope.querySelectorAll('button[data-refresh]')) as B[]).filter((b) => b.getClientRects().length > 0);
  return shown.length ? shown[shown.length - 1] : null;
}

/** The button's words for ⌘K. */
export const refreshWhat = (b: Pick<Button, 'getAttribute'>) => b.getAttribute('data-refresh') || b.getAttribute('aria-label') || 'Refresh';

type Listens = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/**
 * Runs `back` when someone returns to the window: it shows again after being
 * hidden or covered, or gets the focus from another app. Coming back can do
 * both, so `back` may run twice in a row. Returns what stops it.
 */
export function onWindowReturn(back: () => void, doc: Listens & Pick<Document, 'visibilityState'> = document, win: Listens = window): () => void {
  const seen = () => {
    if (doc.visibilityState !== 'hidden') back();
  };
  doc.addEventListener('visibilitychange', seen);
  win.addEventListener('focus', seen);
  return () => {
    doc.removeEventListener('visibilitychange', seen);
    win.removeEventListener('focus', seen);
  };
}
