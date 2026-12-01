// Slim scroll bars that show only while an area scrolls, then fade, the same on
// macOS and Windows. The system bars are hidden (styles.css) and these are drawn
// over the area instead: macOS shows thick, always-on bars when a mouse is
// plugged in, and WebKit doesn't redraw styled bars when they change, so neither
// could do this on its own. A bar can be dragged, and grows under the pointer.

const SIZE = 7;
const WIDE = 11;
const PAD = 2;
const MIN = 28;
const HIDE_MS = 900;

/** Where the thumb sits along its track, in pixels from the track's start. */
export function thumb(client: number, scroll: number, offset: number, track: number): { start: number; length: number } | null {
  if (scroll <= client + 1 || track <= 0) return null;
  const length = Math.min(track, Math.max(MIN, (track * client) / scroll));
  const max = scroll - client;
  const at = Math.min(1, Math.max(0, offset / max));
  return { start: at * (track - length), length };
}

/** How far the area scrolls when its thumb moves by `delta` pixels. */
export function dragRatio(client: number, scroll: number, track: number): number {
  const t = thumb(client, scroll, 0, track);
  return t && track > t.length ? (scroll - client) / (track - t.length) : 0;
}

type Axis = 'y' | 'x';

interface Bar {
  el: Element;
  box: HTMLDivElement;
  y: HTMLDivElement;
  x: HTMLDivElement;
  timer: number;
  hover: Axis | null;
  drag: Axis | null;
}

const scrolls = (v: string) => v === 'auto' || v === 'scroll' || v === 'overlay';

function root(el: Element): boolean {
  return el === document.scrollingElement || el === document.documentElement || el === document.body;
}

/** The part of the viewport where the area can be seen, after clipping by the areas around it. */
function visible(el: Element): DOMRect {
  let { left, top, right, bottom } = root(el) ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : el.getBoundingClientRect();
  left = Math.max(left, 0);
  top = Math.max(top, 0);
  right = Math.min(right, window.innerWidth);
  bottom = Math.min(bottom, window.innerHeight);
  for (let p = el.parentElement; p && !root(p); p = p.parentElement) {
    const cs = getComputedStyle(p);
    if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
    const r = p.getBoundingClientRect();
    left = Math.max(left, r.left);
    top = Math.max(top, r.top);
    right = Math.min(right, r.right);
    bottom = Math.min(bottom, r.bottom);
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

/** An area behind an open dialog shows no bar: the bars are drawn above everything, and the dialog covers the area. */
function covered(el: Element): boolean {
  const modals = document.querySelectorAll('[aria-modal="true"]');
  const top = modals[modals.length - 1];
  return !!top && !top.contains(el);
}

export function installScrollbars(): () => void {
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000';
  document.body.appendChild(layer);
  const bars = new Map<Element, Bar>();
  const pending = new Set<Element>();
  let frame = 0;

  const color = () => (document.documentElement.style.colorScheme === 'dark' ? 'rgba(255,255,255,0.42)' : 'rgba(0,0,0,0.4)');

  const make = (el: Element): Bar => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;overflow:hidden;pointer-events:none;opacity:0;transition:opacity 220ms ease';
    const piece = (axis: Axis) => {
      const d = document.createElement('div');
      d.className = 'od-thumb';
      d.style.cssText = 'position:absolute;border-radius:999px;pointer-events:auto;transition:width 120ms ease,height 120ms ease,background-color 120ms ease';
      d.addEventListener('pointerenter', () => {
        bar.hover = axis;
        place(bar);
        show(bar);
      });
      d.addEventListener('pointerleave', () => {
        bar.hover = null;
        place(bar);
        show(bar);
      });
      d.addEventListener('pointerdown', (e) => startDrag(bar, axis, e));
      box.appendChild(d);
      return d;
    };
    const bar: Bar = { el, box, y: null as unknown as HTMLDivElement, x: null as unknown as HTMLDivElement, timer: 0, hover: null, drag: null };
    bar.y = piece('y');
    bar.x = piece('x');
    layer.appendChild(box);
    return bar;
  };

  /** Draws the bar where its area is now, or hides it when the area no longer scrolls. */
  const place = (bar: Bar): boolean => {
    const { el, box, y, x } = bar;
    if (!el.isConnected || covered(el)) return false;
    const cs = getComputedStyle(el);
    const isRoot = root(el);
    const ch = isRoot ? window.innerHeight : el.clientHeight;
    const cw = isRoot ? window.innerWidth : el.clientWidth;
    const canY = (isRoot || scrolls(cs.overflowY)) && el.scrollHeight > ch + 1;
    const canX = (isRoot || scrolls(cs.overflowX)) && el.scrollWidth > cw + 1;
    if (!canY && !canX) return false;
    const r = isRoot ? new DOMRect(0, 0, cw, ch) : el.getBoundingClientRect();
    const left = r.left + (isRoot ? 0 : el.clientLeft);
    const top = r.top + (isRoot ? 0 : el.clientTop);
    const v = visible(el);
    if (v.width < 16 || v.height < 16) return false;
    box.style.left = `${v.left}px`;
    box.style.top = `${v.top}px`;
    box.style.width = `${v.width}px`;
    box.style.height = `${v.height}px`;
    const fill = color();
    const both = canY && canX;
    const ty = thumb(ch, el.scrollHeight, el.scrollTop, ch - 2 * PAD - (both ? SIZE + PAD : 0));
    if (canY && ty) {
      const w = bar.hover === 'y' || bar.drag === 'y' ? WIDE : SIZE;
      y.style.display = 'block';
      y.style.width = `${w}px`;
      y.style.height = `${ty.length}px`;
      y.style.left = `${left + cw - w - PAD - v.left}px`;
      y.style.top = `${top + PAD + ty.start - v.top}px`;
      y.style.backgroundColor = fill;
    } else y.style.display = 'none';
    const tx = thumb(cw, el.scrollWidth, el.scrollLeft, cw - 2 * PAD - (both ? SIZE + PAD : 0));
    if (canX && tx) {
      const h = bar.hover === 'x' || bar.drag === 'x' ? WIDE : SIZE;
      x.style.display = 'block';
      x.style.height = `${h}px`;
      x.style.width = `${tx.length}px`;
      x.style.top = `${top + ch - h - PAD - v.top}px`;
      x.style.left = `${left + PAD + tx.start - v.left}px`;
      x.style.backgroundColor = fill;
    } else x.style.display = 'none';
    return true;
  };

  const drop = (bar: Bar) => {
    window.clearTimeout(bar.timer);
    bar.box.remove();
    bars.delete(bar.el);
  };

  const hide = (bar: Bar) => {
    if (bar.hover || bar.drag) return;
    bar.box.style.opacity = '0';
    for (const d of [bar.x, bar.y]) d.style.pointerEvents = 'none';
    bar.timer = window.setTimeout(() => drop(bar), 300);
  };

  const show = (bar: Bar) => {
    window.clearTimeout(bar.timer);
    bar.box.style.opacity = '1';
    for (const d of [bar.x, bar.y]) d.style.pointerEvents = 'auto';
    bar.timer = window.setTimeout(() => hide(bar), HIDE_MS);
  };

  const startDrag = (bar: Bar, axis: Axis, e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = bar.el;
    const d = axis === 'y' ? bar.y : bar.x;
    const isRoot = root(el);
    const client = axis === 'y' ? (isRoot ? window.innerHeight : el.clientHeight) : isRoot ? window.innerWidth : el.clientWidth;
    const scroll = axis === 'y' ? el.scrollHeight : el.scrollWidth;
    const both = bar.x.style.display !== 'none' && bar.y.style.display !== 'none';
    const ratio = dragRatio(client, scroll, client - 2 * PAD - (both ? SIZE + PAD : 0));
    const from = axis === 'y' ? e.clientY : e.clientX;
    const start = axis === 'y' ? el.scrollTop : el.scrollLeft;
    bar.drag = axis;
    d.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      const delta = ((axis === 'y' ? m.clientY : m.clientX) - from) * ratio;
      if (axis === 'y') el.scrollTop = start + delta;
      else el.scrollLeft = start + delta;
    };
    const end = () => {
      bar.drag = null;
      d.removeEventListener('pointermove', move);
      d.removeEventListener('pointerup', end);
      d.removeEventListener('pointercancel', end);
      place(bar);
      show(bar);
    };
    d.addEventListener('pointermove', move);
    d.addEventListener('pointerup', end);
    d.addEventListener('pointercancel', end);
  };

  const flush = () => {
    frame = 0;
    for (const el of pending) {
      const bar = bars.get(el) ?? make(el);
      bars.set(el, bar);
      if (place(bar)) show(bar);
      else drop(bar);
    }
    pending.clear();
  };

  const onScroll = (e: Event) => {
    const el = e.target instanceof Element ? e.target : document.scrollingElement;
    if (!el) return;
    pending.add(el);
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const onResize = () => {
    for (const bar of [...bars.values()]) drop(bar);
  };
  // A dialog that opens moves focus into itself: bars still fading behind it go at once.
  const onFocus = () => {
    for (const bar of [...bars.values()]) if (covered(bar.el)) drop(bar);
  };

  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('resize', onResize);
  document.addEventListener('focusin', onFocus);
  return () => {
    document.removeEventListener('focusin', onFocus);
    document.removeEventListener('scroll', onScroll, { capture: true });
    window.removeEventListener('resize', onResize);
    cancelAnimationFrame(frame);
    for (const bar of [...bars.values()]) drop(bar);
    layer.remove();
  };
}
