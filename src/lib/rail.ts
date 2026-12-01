// Sizes in the collapsed sidebar. Its buttons shrink to fit the window's height,
// so the rail doesn't scroll, down to a size that's still easy to click.

/** A rail button's size (it's square) when there's room, and the smallest it gets. */
export const RAIL_BUTTON = 46;
export const RAIL_MIN = 28;
/** The icon in a full-size button. */
export const RAIL_ICON = 21;
/** Kept free between the pages and the buttons at the bottom. */
export const RAIL_SPACER = 8;

/** The largest button size that fits `n` buttons in `room` pixels, between RAIL_MIN and RAIL_BUTTON. */
export function railSize(room: number, n: number): number {
  if (n <= 0 || !Number.isFinite(room)) return RAIL_BUTTON;
  return Math.max(RAIL_MIN, Math.min(RAIL_BUTTON, Math.floor(room / n)));
}

/** The icon for a button size: it shrinks more slowly than the button, 21px down to 18px. */
export function railIcon(size: number): number {
  return Math.max(16, Math.min(RAIL_ICON, Math.round(13 + size * 0.18)));
}

/** How the rail fits: its buttons' size, and whether the connection's name is left out to make room. */
export interface RailFit {
  size: number;
  bare: boolean;
}

/**
 * How the rail `el` fits its height: what's left after its padding, gaps and
 * everything else in it, shared among the children marked data-rail-button.
 * The child marked data-rail-spacer takes what's left. When even the smallest
 * buttons don't fit, the connection's name (data-rail-name) is left out.
 * `name` keeps the name's last height, so leaving it out doesn't change the
 * answer; it's null when there's no name.
 */
export function railFit(el: HTMLElement, name: { height: number } | null): RailFit {
  const px = (v: string) => parseFloat(v) || 0;
  const cs = getComputedStyle(el);
  const kids = Array.from(el.children) as HTMLElement[];
  let used = px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.rowGap) * Math.max(0, kids.length - 1) + RAIL_SPACER;
  let n = 0;
  for (const k of kids) {
    if (k.dataset.railButton !== undefined) n++;
    else if (k.dataset.railSpacer === undefined) {
      const ks = getComputedStyle(k);
      used += k.getBoundingClientRect().height + px(ks.marginTop) + px(ks.marginBottom);
    }
  }
  const label = el.querySelector<HTMLElement>('[data-rail-name]');
  if (label && name) name.height = label.getBoundingClientRect().height + px(getComputedStyle(label.parentElement ?? label).rowGap);
  const nameH = name?.height ?? 0;
  // The room there'd be without the name.
  const room = el.clientHeight - used + (label ? nameH : 0);
  return railChoice(room, n, nameH);
}

/** The fit for `n` buttons in `room` pixels, with a name `nameH` tall that can be left out. */
export function railChoice(room: number, n: number, nameH: number): RailFit {
  return n > 0 && nameH > 0 && (room - nameH) / n < RAIL_MIN ? { size: railSize(room, n), bare: true } : { size: railSize(room - nameH, n), bare: false };
}
