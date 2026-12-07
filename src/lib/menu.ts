// Where a menu opened by a right-click goes.

/** Kept free between a menu and the window's edges. */
const EDGE = 8;

/**
 * Where a menu `w` by `h` opens for a click at (x, y) in a `vw` by `vh` window: at the
 * click, moved left to fit, and above the click when there's no room below it.
 */
export function menuSpot(x: number, y: number, w: number, h: number, vw: number, vh: number): { left: number; top: number } {
  const left = Math.max(EDGE, Math.min(x, vw - w - EDGE));
  const top = y + h <= vh - EDGE ? y : Math.max(EDGE, Math.min(y - h, vh - h - EDGE));
  return { left, top };
}

/**
 * Where a context menu opens: at the pointer, or under `anchor` when the pointer
 * isn't on it, as when Shift-F10 or the menu key opened it.
 */
export function menuOrigin(pointer: { x: number; y: number }, anchor: { left: number; top: number; right: number; bottom: number }): { x: number; y: number } {
  const on = pointer.x >= anchor.left && pointer.x <= anchor.right && pointer.y >= anchor.top && pointer.y <= anchor.bottom;
  return on ? pointer : { x: anchor.left + 8, y: anchor.bottom + 4 };
}

/**
 * Where a menu `w` by `h` opens for a button at `anchor` in a `vw` by `vh` window:
 * under it, lined up with its right edge, or above it when there's no room below.
 */
export function dropSpot(anchor: { left: number; top: number; right: number; bottom: number }, w: number, h: number, vw: number, vh: number): { left: number; top: number; up: boolean } {
  const GAP = 4;
  const left = Math.max(EDGE, Math.min(anchor.right - w, vw - w - EDGE));
  const below = anchor.bottom + GAP;
  if (below + h <= vh - EDGE) return { left, top: below, up: false };
  const above = anchor.top - GAP - h;
  if (above >= EDGE) return { left, top: above, up: true };
  // Room on neither side: the side with more of it, kept in the window.
  const up = anchor.top > vh - anchor.bottom;
  return { left, top: up ? EDGE : Math.max(EDGE, vh - h - EDGE), up };
}
