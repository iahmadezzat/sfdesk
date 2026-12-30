// The webview's own right-click menu. Away from text all it offers is "Reload", which
// restarts the page under someone's work, so it only opens where it has something useful:
// Cut, Copy and Paste in a text field, and Copy on selected text. sfDesk's own menus
// aren't affected.

/** The inputs nothing is typed in. */
const NOT_TYPED = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/** A field that takes text, by its tag, its type and whether it's switched off. */
export function isTextField(el: { tagName: string; type?: string; disabled?: boolean }): boolean {
  if (el.disabled) return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'TEXTAREA' || (tag === 'INPUT' && !NOT_TYPED.has(el.type ?? 'text'));
}

/** Whether (x, y) is on one of the boxes that selected text covers. */
export function onSelection(x: number, y: number, boxes: Iterable<{ left: number; top: number; right: number; bottom: number }>): boolean {
  for (const b of boxes) {
    if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return true;
  }
  return false;
}

/** Keeps the webview's menu to text, until the returned function is called. */
export function installWebMenu(): () => void {
  const onContextMenu = (e: MouseEvent) => {
    if (e.target instanceof Element && isTextField(e.target as HTMLInputElement)) return;
    // A terminal puts its text field under the pointer now, so the menu opens on that.
    if (e.target instanceof Element && e.target.closest('[data-terminal]')) return;
    // macOS selects the word under the pointer before this runs, so Copy works there too.
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && onSelection(e.clientX, e.clientY, sel.getRangeAt(0).getClientRects())) return;
    e.preventDefault();
  };
  window.addEventListener('contextmenu', onContextMenu, true);
  return () => window.removeEventListener('contextmenu', onContextMenu, true);
}
