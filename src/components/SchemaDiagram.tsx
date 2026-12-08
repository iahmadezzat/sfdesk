// The Schema page's diagram: the objects picked on the left as cards, and their
// lookups as lines between them. Drag the background or scroll to move around, pinch
// or ⌘-scroll to zoom, drag a card to move it. Cards are laid out on their own until
// someone moves one; Tidy up lays them out again.

import { Download, Eraser, FileText, Key, Link2, Maximize, Minus, Plus, RotateCcw, Table2, Trash2, Type, Workflow } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { plural } from '../lib/orgs';
import { objectQuery } from '../lib/schema';
import {
  bounds,
  CARD,
  cardEdges,
  dropLanes,
  edgeShape,
  FIELDS_MODES,
  fitView,
  flatten,
  isLane,
  lanesOf,
  layout,
  manyMark,
  MAX_DIAGRAM,
  mermaid,
  oneMark,
  placeNear,
  readyCard,
  relatedObjects,
  routedShape,
  routeKey,
  rowMiddle,
  rowTarget,
  spreadEnds,
  waitingCard,
  zoomAround,
  type Card,
  type CardRow,
  type DiagramEdge,
  type FieldsMode,
  type Link,
  type Measure,
  type Point,
  type Rect,
  type View,
} from '../lib/schema-diagram';
import type { ObjectInfo } from '../lib/soql';
import { errorText, type Org } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { rgba } from '../theme/tokens';
import { MenuButton, useCopy, type MenuGroup } from './Page';
import { Select } from './Panels';
import { IconButton, PrimaryButton, SecondaryButton, srOnly } from './ui';

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: unknown };

export interface DiagramPrefs {
  fields: FieldsMode;
  /** Show Owner, Created By and Last Modified By. */
  system: boolean;
}

/** What a diagram looked like, kept for the session so switching away and back keeps it. */
export interface SavedDiagram {
  pos: Record<string, Point>;
  manual: boolean;
  view: View | null;
}

/** A shortcut on the empty diagram: a few objects to start with. */
export interface Starter {
  label: string;
  names: string[];
}

const lower = (s: string) => s.toLowerCase();
const RADIUS = 10;
const ANIMATE_MS = 320;

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Text widths from a canvas, remembered. */
function useMeasure(sans: string, mono: string): Measure {
  return useMemo(() => {
    const ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    const fonts = { title: `600 13px ${sans}`, api: `11px ${mono}`, mono: `11.5px ${mono}`, small: `11px ${sans}` };
    const seen = new Map<string, number>();
    return (text, font) => {
      const key = `${font}\u0000${text}`;
      let w = seen.get(key);
      if (w === undefined) {
        if (ctx) {
          ctx.font = fonts[font];
          w = ctx.measureText(text).width;
        } else w = text.length * 7;
        seen.set(key, w);
      }
      return w;
    };
  }, [sans, mono]);
}

/** `text` cut with an ellipsis to fit `max` pixels. */
function fit(text: string, max: number, font: Parameters<Measure>[1], measure: Measure): string {
  if (measure(text, font) <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(`${text.slice(0, mid)}…`, font) <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}

/** Solid colors for the cards and lines, so a saved picture looks the same. */
function usePalette() {
  const { t, a, dark } = useUi();
  return useMemo(() => {
    const mix = (rgb: string, base: [number, number, number], amount: number) => {
      const c = rgb.split(',').map(Number);
      return `rgb(${base.map((b, i) => Math.round(b + (c[i] - b) * amount)).join(',')})`;
    };
    const card: [number, number, number] = dark ? [40, 41, 47] : [255, 255, 255];
    return {
      dark,
      sans: t.font,
      mono: t.mono,
      bg: dark ? '#1d1e23' : '#f6f7f9',
      card: `rgb(${card.join(',')})`,
      head: dark ? 'rgb(48,49,56)' : 'rgb(244,245,248)',
      headCustom: mix(a.rgb, card, dark ? 0.2 : 0.09),
      border: dark ? 'rgba(255,255,255,0.13)' : 'rgba(0,0,0,0.13)',
      shadow: dark ? 'rgba(0,0,0,0.35)' : 'rgba(20,30,60,0.07)',
      text: t.text,
      text2: t.text2,
      accent: dark ? a.textDark : a.fill,
      accentText: t.accentText,
      rowLit: rgba(a.rgb, dark ? 0.22 : 0.1),
      lookup: dark ? 'rgba(235,235,245,0.5)' : 'rgba(60,64,80,0.5)',
      dots: dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.1)',
      danger: t.danger,
      labelBg: dark ? 'rgb(52,53,60)' : 'rgb(255,255,255)',
    };
  }, [t, a, dark]);
}
type Palette = ReturnType<typeof usePalette>;

export function SchemaDiagram({
  where,
  org,
  tooling,
  names,
  loads,
  orgNames,
  hidden,
  prefs,
  setPrefs,
  onAdd,
  onRemove,
  onClear,
  onOpen,
  onRetry,
  memory,
  starters,
}: {
  where: string;
  org: Org;
  tooling: boolean;
  /** The objects in the diagram. */
  names: string[];
  loads: Record<string, Load<ObjectInfo> | undefined>;
  /** Every object the org has (or the Tooling API list), to add related ones. */
  orgNames: string[];
  /** History, share, feed and change event objects, lower-cased. */
  hidden: ReadonlySet<string>;
  prefs: DiagramPrefs;
  setPrefs: (p: Partial<DiagramPrefs>) => void;
  onAdd: (names: string[]) => void;
  onRemove: (name: string) => void;
  onClear: () => void;
  /** Shows the object on the Details view. */
  onOpen: (name: string) => void;
  onRetry: (name: string) => void;
  memory: MutableRefObject<Record<string, SavedDiagram>>;
  starters: Starter[];
}) {
  const { act } = useStore();
  const { t } = useUi();
  const copy = useCopy();
  const pal = usePalette();
  const measure = useMeasure(pal.sans, pal.mono);
  const uid = useId().replace(/:/g, '');

  // The cards, their lines and how big they are.
  const orgIndex = useMemo(() => new Map(orgNames.map((n) => [lower(n), n])), [orgNames]);
  const cards = useMemo(() => {
    const inDiagram = new Map(names.map((n) => [lower(n), n]));
    const opts = {
      mode: prefs.fields,
      system: prefs.system,
      inDiagram: (n: string) => inDiagram.get(lower(n)) ?? null,
      available: (n: string) => orgIndex.get(lower(n)) ?? null,
      measure,
    };
    return names.map((n): Card => {
      const l = loads[n];
      if (l?.state === 'ready') return readyCard(n, l.value, opts);
      if (l?.state === 'error') return waitingCard(n, 'error', errorText(l.error));
      return waitingCard(n, 'loading');
    });
  }, [names, loads, prefs.fields, prefs.system, orgIndex, measure]);
  const byName = useMemo(() => new Map(cards.map((c) => [c.name, c])), [cards]);
  const cardsRef = useRef(byName);
  cardsRef.current = byName;
  const edges = useMemo(() => cardEdges(cards), [cards]);
  const links: Link[] = useMemo(() => edges.map((e) => ({ from: e.from, to: e.to })), [edges]);

  // Where the cards are, and the view.
  const saved = memory.current[where];
  const [pos, setPos] = useState<Record<string, Point>>(() => saved?.pos ?? {});
  const [view, setView] = useState<View>(() => saved?.view ?? { x: 40, y: 40, k: 1 });
  const [manual, setManual] = useState(saved?.manual ?? false);
  const posRef = useRef(pos);
  const viewRef = useRef(view);
  posRef.current = pos;
  viewRef.current = view;
  const box = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<{ card?: string; edge?: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const world = useRef<SVGGElement | null>(null);
  const anim = useRef<number | null>(null);
  /** The layout the cards last moved to, so a new one only moves them when it differs. */
  const laidOut = useRef<string>(saved ? 'restored' : '');
  /** Someone zoomed or moved around since the cards were last shown whole: laying out again keeps their view. */
  const viewMoved = useRef(false);

  useEffect(() => {
    memory.current[where] = { pos, manual, view };
  }, [memory, where, pos, manual, view]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const stop = () => {
    if (anim.current !== null) cancelAnimationFrame(anim.current);
    anim.current = null;
  };
  useEffect(() => stop, []);

  /** Moves the cards (and the view) to new places, smoothly unless motion is reduced. */
  const moveTo = (to: Record<string, Point>, toView: View | null, smooth: boolean) => {
    stop();
    const from = posRef.current;
    const fromView = viewRef.current;
    if (!smooth || reducedMotion()) {
      setPos(to);
      if (toView) setView(toView);
      return;
    }
    const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ANIMATE_MS);
      const e = 1 - (1 - p) ** 3;
      const next: Record<string, Point> = {};
      for (const [id, b] of Object.entries(to)) {
        const a = from[id] ?? b;
        next[id] = { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
      }
      setPos(next);
      if (toView) setView({ x: fromView.x + (toView.x - fromView.x) * e, y: fromView.y + (toView.y - fromView.y) * e, k: fromView.k + (toView.k - fromView.k) * e });
      anim.current = p < 1 ? requestAnimationFrame(step) : null;
    };
    anim.current = requestAnimationFrame(step);
  };

  const rects = (p: Record<string, Point>): Rect[] => cards.filter((c) => p[c.name]).map((c) => ({ ...p[c.name], w: c.w, h: c.h }));
  const fitTo = (p: Record<string, Point>) => fitView(bounds(rects(p)), size.w, size.h);

  /** Lays the cards out again and shows them all, or keeps the view where someone moved it. */
  const tidy = (smooth: boolean, keepView = false) => {
    const to = flatten(
      layout(
        cards.map((c) => ({ id: c.name, w: c.w, h: c.h })),
        links,
      ),
    );
    setManual(false);
    if (!keepView) viewMoved.current = false;
    moveTo(to, keepView ? null : fitTo(to), smooth);
  };

  // A new card, a card that grew or a new line: lay out again, or, once someone has
  // moved cards, find room for new ones and leave the rest where they are.
  const shape = cards.map((c) => `${c.name}:${c.w}x${c.h}`).join('|') + `#${edges.map((e) => e.id).join('|')}`;
  useEffect(() => {
    if (!size.w || !size.h || !cards.length) return;
    if (laidOut.current === shape) return;
    const first = laidOut.current === '';
    const restored = laidOut.current === 'restored';
    if (restored && cards.every((c) => posRef.current[c.name])) {
      laidOut.current = shape;
      return;
    }
    if (!manual) {
      // Cards still being read settle into place after a short pause. Until then the
      // layout isn't done, so a card moved meanwhile still gets new cards placed.
      const id = setTimeout(() => {
        laidOut.current = shape;
        tidy(!first, viewMoved.current);
      }, first ? 0 : 90);
      return () => clearTimeout(id);
    }
    laidOut.current = shape;
    const next: Record<string, Point> = {};
    const placed: Record<string, Rect> = {};
    // Lanes of lines whose cards are both still here stay.
    for (const [id, p] of Object.entries(posRef.current)) {
      if (!isLane(id)) continue;
      const [parent, child] = id.slice(1, id.lastIndexOf('#')).split('>');
      if (byName.has(parent) && byName.has(child)) next[id] = p;
    }
    for (const c of cards) {
      const p = posRef.current[c.name];
      if (p) {
        next[c.name] = p;
        placed[c.name] = { ...p, w: c.w, h: c.h };
      }
    }
    const fresh: Rect[] = [];
    for (const c of cards) {
      if (next[c.name]) continue;
      next[c.name] = placeNear({ id: c.name, w: c.w, h: c.h }, links, placed);
      placed[c.name] = { ...next[c.name], w: c.w, h: c.h };
      fresh.push(placed[c.name]);
    }
    // Bring new cards into view: move over a little, or show everything if they don't fit.
    let toView: View | null = null;
    const b = bounds(fresh);
    if (b) {
      const v = viewRef.current;
      const pad = 24;
      const x0 = v.x + b.x * v.k;
      const x1 = x0 + b.w * v.k;
      const y0 = v.y + b.y * v.k;
      const y1 = y0 + b.h * v.k;
      if (x1 - x0 > size.w - 2 * pad || y1 - y0 > size.h - 2 * pad) toView = fitTo(next);
      else {
        const dx = x0 < pad ? pad - x0 : x1 > size.w - pad ? size.w - pad - x1 : 0;
        const dy = y0 < pad ? pad - y0 : y1 > size.h - pad ? size.h - pad - y1 : 0;
        if (dx || dy) toView = { ...v, x: v.x + dx, y: v.y + dy };
      }
    }
    moveTo(next, toView, toView !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape, size.w > 0 && size.h > 0, manual]);

  // A removed card that was selected or hovered.
  useEffect(() => {
    if (selected && !byName.has(selected)) setSelected(null);
    if (hover?.card && !byName.has(hover.card)) setHover(null);
  }, [byName, selected, hover]);

  // Zooming and moving around with the trackpad, the wheel and pinching.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let pinching = false;
    let pinchFrom = 1;
    const at = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      stop();
      if (e.ctrlKey || e.metaKey) {
        if (pinching) return;
        const [x, y] = at(e);
        const dy = Math.max(-30, Math.min(30, e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY));
        viewMoved.current = true;
        setView((v) => zoomAround(v, v.k * Math.exp(-dy * 0.01), x, y));
        return;
      }
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      viewMoved.current = true;
      setView((v) => ({ ...v, x: v.x - dx * unit, y: v.y - dy * unit }));
    };
    // Safari's pinch.
    type Gesture = Event & { scale: number; clientX: number; clientY: number };
    const gStart = (e: Event) => {
      e.preventDefault();
      stop();
      pinching = true;
      pinchFrom = viewRef.current.k;
    };
    const gChange = (e: Event) => {
      e.preventDefault();
      const g = e as Gesture;
      const [x, y] = at(g);
      viewMoved.current = true;
      setView((v) => zoomAround(v, pinchFrom * g.scale, x, y));
    };
    const gEnd = (e: Event) => {
      e.preventDefault();
      pinching = false;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', gStart);
    el.addEventListener('gesturechange', gChange);
    el.addEventListener('gestureend', gEnd);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('gesturestart', gStart);
      el.removeEventListener('gesturechange', gChange);
      el.removeEventListener('gestureend', gEnd);
    };
  }, []);

  // Dragging: a card moves the card, the background moves the view.
  const drag = useRef<{ kind: 'card'; id: string; sx: number; sy: number; from: Point; moved: boolean } | { kind: 'pan'; sx: number; sy: number; from: View; moved: boolean } | null>(null);
  // Menus open in a portal, and React still bubbles their events up to here.
  const inside = (e: { target: EventTarget; currentTarget: HTMLDivElement }) => e.currentTarget.contains(e.target as Node);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !inside(e)) return;
    const el = e.target as Element;
    if (el.closest('[data-action]') || el.closest('[data-overlay]')) return;
    const id = el.closest('[data-card]')?.getAttribute('data-card') ?? null;
    stop();
    if (id && posRef.current[id]) {
      drag.current = { kind: 'card', id, sx: e.clientX, sy: e.clientY, from: posRef.current[id], moved: false };
      setSelected(id);
    } else drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, from: viewRef.current, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) {
      if (!inside(e)) return;
      const el = e.target as Element;
      const card = el.closest('[data-card]')?.getAttribute('data-card') ?? undefined;
      const edge = card ? undefined : (el.closest('[data-edge]')?.getAttribute('data-edge') ?? undefined);
      if (card !== hover?.card || edge !== hover?.edge) setHover(card || edge ? { card, edge } : null);
      return;
    }
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    if (d.kind === 'pan') {
      viewMoved.current = true;
      setView({ ...d.from, x: d.from.x + dx, y: d.from.y + dy });
    }
    else {
      const k = viewRef.current.k;
      setPos((p) => ({ ...dropLanes(p, d.id), [d.id]: { x: d.from.x + dx / k, y: d.from.y + dy / k } }));
      if (!manual) setManual(true);
    }
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'pan' && !d.moved) setSelected(null);
    if (d?.kind === 'card' && d.moved) setPos((p) => ({ ...p, [d.id]: { x: Math.round(p[d.id].x), y: Math.round(p[d.id].y) } }));
  };

  const zoomBy = (f: number) => {
    stop();
    viewMoved.current = true;
    setView((v) => zoomAround(v, v.k * f, size.w / 2, size.h / 2));
  };
  const showAll = () => {
    viewMoved.current = false;
    moveTo(posRef.current, fitTo(posRef.current), true);
  };

  const remove = (name: string) => {
    onRemove(name);
    if (selected === name) setSelected(null);
    box.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !inside(e)) return;
    if ((e.target as Element).closest('[data-overlay]')) return;
    const nudge = e.shiftKey ? 40 : 10;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key]) {
      e.preventDefault();
      const [ax, ay] = arrows[e.key];
      if (selected && posRef.current[selected]) {
        stop();
        setPos((p) => ({ ...dropLanes(p, selected), [selected]: { x: p[selected].x + ax * nudge, y: p[selected].y + ay * nudge } }));
        setManual(true);
      } else {
        viewMoved.current = true;
        setView((v) => ({ ...v, x: v.x - ax * nudge * 4, y: v.y - ay * nudge * 4 }));
      }
      return;
    }
    if (e.key === '+' || e.key === '=') zoomBy(1.2);
    else if (e.key === '-' || e.key === '_') zoomBy(1 / 1.2);
    else if (e.key === '0') showAll();
    else if (e.key === 'Escape' && selected) setSelected(null);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) remove(selected);
    else if (e.key === 'Enter' && selected) onOpen(selected);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // What to light up: a hovered line, or the lines of the hovered or selected card.
  const focusCard = exporting ? null : (hover?.card ?? (hover?.edge ? null : selected));
  const focusEdge = exporting ? null : (hover?.edge ?? null);
  const lit = useMemo(() => {
    const on = new Set<string>();
    if (focusEdge) on.add(focusEdge);
    else if (focusCard) for (const e of edges) if (e.from === focusCard || e.to === focusCard) on.add(e.id);
    return on;
  }, [edges, focusCard, focusEdge]);
  const near = useMemo(() => {
    if (!focusCard && !focusEdge) return null;
    const keep = new Set<string>();
    if (focusCard) keep.add(focusCard);
    for (const e of edges) if (lit.has(e.id)) (keep.add(e.from), keep.add(e.to));
    return keep;
  }, [edges, lit, focusCard, focusEdge]);

  const info = (name: string) => {
    const l = loads[name];
    return l?.state === 'ready' ? l.value : null;
  };
  const inDiagram = useMemo(() => new Map(names.map((n) => [lower(n), n])), [names]);
  const add = (list: string[]) => {
    const fresh = list.filter((n) => !inDiagram.has(lower(n)));
    if (!fresh.length) return;
    const room = MAX_DIAGRAM - names.length;
    if (room <= 0) {
      act.toast(`A diagram holds up to ${MAX_DIAGRAM} objects. Remove some to add others.`);
      return;
    }
    if (fresh.length > room) act.toast(`Added ${room} of ${fresh.length}. A diagram holds up to ${MAX_DIAGRAM} objects.`);
    onAdd(fresh.slice(0, room));
  };

  // Cards are memoised, so they get callbacks that never change.
  const latest = useRef({ add, onRetry });
  latest.current = { add, onRetry };
  const addOne = useCallback((n: string) => latest.current.add([n]), []);
  const retry = useCallback((n: string) => latest.current.onRetry(n), []);
  /** Selects a card reached with Tab, and brings it into view. */
  const showCard = useCallback((name: string) => {
    setSelected(name);
    const el = box.current;
    const p = posRef.current[name];
    if (!el) return;
    // Focus scrolls even a box that hides its overflow; the view does the moving here.
    el.scrollTop = 0;
    el.scrollLeft = 0;
    // A press on the card focuses it too, after the drag has started: don't move the view under it.
    if (drag.current) return;
    const c = cardsRef.current.get(name);
    if (!p || !c) return;
    const v = viewRef.current;
    const sx = v.x + p.x * v.k;
    const sy = v.y + p.y * v.k;
    const margin = 24;
    let dx = 0;
    let dy = 0;
    if (sx < margin) dx = margin - sx;
    else if (sx + c.w * v.k > el.clientWidth - margin) dx = el.clientWidth - margin - (sx + c.w * v.k);
    if (sy < margin + 40) dy = margin + 40 - sy;
    else if (sy + c.h * v.k > el.clientHeight - margin) dy = Math.max(margin + 40 - sy, el.clientHeight - margin - (sy + c.h * v.k));
    if (dx || dy) setView({ ...v, x: v.x + dx, y: v.y + dy });
  }, []);

  const fileName = `${org.alias || org.username} schema`;
  const svgText = (): string | null => {
    const g = world.current;
    if (!g) return null;
    flushSync(() => setExporting(true));
    try {
      const b = g.getBBox();
      const pad = 32;
      const x = Math.floor(b.x - pad);
      const y = Math.floor(b.y - pad);
      const w = Math.ceil(b.width + pad * 2);
      const h = Math.ceil(b.height + pad * 2);
      const clone = g.cloneNode(true) as SVGGElement;
      clone.removeAttribute('transform');
      clone.querySelectorAll('[data-ui]').forEach((n) => n.remove());
      const inner = new XMLSerializer().serializeToString(clone);
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}" font-family="${pal.sans.replace(/"/g, "'")}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${pal.bg}"/>${inner}</svg>`;
    } finally {
      flushSync(() => setExporting(false));
    }
  };
  const saveSvg = () => {
    const svg = svgText();
    if (svg) void act.saveFile(fileName, 'svg', svg);
  };
  const savePng = async () => {
    const svg = svgText();
    if (!svg) return;
    try {
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      await img.decode();
      // Sharp at twice the size, unless that makes a picture too big to draw.
      const scale = Math.max(0.5, Math.min(2, Math.sqrt(36_000_000 / Math.max(1, img.width * img.height))));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no canvas');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      const data = canvas.toDataURL('image/png').split(',')[1] ?? '';
      if (!data) throw new Error('no picture');
      await act.savePng(fileName, data);
    } catch {
      act.toast('Couldn’t make the picture. Try Save as SVG.', 'error');
    }
  };

  /** Cards change size with these, so they're laid out again, even if moved by hand. */
  const changePrefs = (p: Partial<DiagramPrefs>) => {
    setManual(false);
    setPrefs(p);
  };

  const ready = cards.filter((c) => c.state === 'ready');
  const waiting = cards.length - ready.length;
  const exportGroups: MenuGroup[] = [
    {
      label: '',
      items: [
        { label: 'Save as PNG', onPick: () => void savePng(), disabled: !ready.length },
        { label: 'Save as SVG', onPick: saveSvg, disabled: !ready.length },
        { label: 'Copy as Mermaid', onPick: () => copy(mermaid(cards, edges), 'the diagram as Mermaid'), disabled: !ready.length },
      ],
    },
  ];

  const sel = selected ? byName.get(selected) : undefined;
  const selPos = selected ? pos[selected] : undefined;
  const selInfo = selected ? info(selected) : null;
  const related = useMemo(
    () =>
      selInfo
        ? relatedObjects(selInfo, { available: (n) => orgIndex.get(lower(n)) ?? null, inDiagram: (n) => inDiagram.get(lower(n)) ?? null, hidden, system: prefs.system })
        : { parents: [], children: [] },
    [selInfo, orgIndex, inDiagram, hidden, prefs.system],
  );

  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px 8px 18px', borderBottom: `1px solid ${t.divider}` }}>
        <span style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} aria-live="polite">
          {names.length ? (
            <>
              <strong style={{ color: t.text, fontWeight: 600 }}>{plural(names.length, 'object', 'objects')}</strong>
              {' · '}
              {plural(edges.length, 'relationship', 'relationships')}
              {waiting > 0 && ` · reading ${waiting}…`}
            </>
          ) : (
            'No objects yet'
          )}
        </span>
        <Select label="Fields on each card" value={prefs.fields} options={FIELDS_MODES} onChange={(fields) => changePrefs({ fields })} width={132} />
        <label
          title="Owner, Created By and Last Modified By. Most objects have them, so they tie every card to User."
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: t.text2, whiteSpace: 'nowrap' }}
        >
          <input type="checkbox" checked={prefs.system} onChange={() => changePrefs({ system: !prefs.system })} style={{ width: 13, height: 13, margin: 0, accentColor: t.accent }} />
          System lookups
        </label>
        <SecondaryButton onClick={() => tidy(true)} disabled={cards.length < 2} title="Lay the cards out again" style={{ height: 28, padding: '0 12px 0 10px', fontSize: 12.5 }}>
          <RotateCcw size={13} strokeWidth={2} aria-hidden />
          Tidy up
        </SecondaryButton>
        <MenuButton Icon={Download} label="Export" groups={exportGroups} />
        <IconButton label="Clear the diagram" onClick={onClear} disabled={!names.length} style={{ width: 28, height: 28, border: t.btnBorder, background: t.btnBg, boxShadow: t.btnShadow, color: t.text, opacity: names.length ? 1 : 0.45 }}>
          <Eraser size={14} strokeWidth={2} />
        </IconButton>
      </div>

      <div
        ref={box}
        tabIndex={0}
        role="application"
        aria-roledescription="diagram"
        aria-label={`Diagram of ${plural(names.length, 'object', 'objects')}. Drag to move around, plus and minus to zoom, 0 to show everything. Tab to a card, then Enter opens it and Delete removes it.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => !drag.current && setHover(null)}
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          e.currentTarget.scrollTop = 0;
          e.currentTarget.scrollLeft = 0;
        }}
        style={{ position: 'relative', flex: '1 1 auto', minHeight: 0, overflow: 'hidden', outline: 'none', cursor: drag.current?.kind === 'pan' && drag.current.moved ? 'grabbing' : 'default', touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
      >
        <svg width="100%" height="100%" style={{ display: 'block', position: 'absolute', inset: 0 }}>
          <defs>
            <pattern id={`${uid}-dots`} patternUnits="userSpaceOnUse" width={22 * view.k} height={22 * view.k} x={view.x} y={view.y}>
              <circle cx={1} cy={1} r={Math.max(0.6, Math.min(1.2, view.k))} fill={pal.dots} />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill={`url(#${uid}-dots)`} />
          <g ref={world} transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
            <Edges cards={byName} pos={pos} edges={edges} lit={lit} dim={!!near} pal={pal} measure={measure} />
            {cards.map((c) => {
              const p = pos[c.name];
              if (!p) return null;
              const rowsLit = edges
                .filter((e) => lit.has(e.id) && e.from === c.name)
                .map((e) => e.row)
                .join(',');
              return (
                <CardView
                  key={c.name}
                  card={c}
                  x={p.x}
                  y={p.y}
                  pal={pal}
                  measure={measure}
                  selected={!exporting && selected === c.name}
                  dim={!!near && !near.has(c.name)}
                  rowsLit={rowsLit}
                  onAdd={addOne}
                  onRetry={retry}
                  onSelect={showCard}
                />
              );
            })}
          </g>
        </svg>

        {!names.length && <Empty starters={starters} onAdd={add} />}

        {sel && selPos && (
          <CardToolbar
            left={view.x + (selPos.x + sel.w / 2) * view.k}
            top={view.y + selPos.y * view.k}
            bottom={view.y + (selPos.y + sel.h) * view.k}
            width={size.w}
            height={size.h}
            name={sel.name}
            canQuery={!!selInfo && selInfo.queryable !== false}
            related={related}
            onOpen={() => onOpen(sel.name)}
            onQuery={() => selInfo && act.openQuery(objectQuery(selInfo, [], tooling).text, tooling)}
            onAdd={add}
            onRemove={() => remove(sel.name)}
          />
        )}

        {names.length > 0 && (
          <>
            <Legend pal={pal} />
            <div data-overlay style={{ position: 'absolute', right: 12, bottom: 12, display: 'flex', alignItems: 'center', gap: 2, padding: 3, borderRadius: t.glassRadius, background: t.glassBgStrong, border: t.glassBorder, boxShadow: t.glassShadow, backdropFilter: t.glassBlur, WebkitBackdropFilter: t.glassBlur }}>
              <IconButton label="Zoom out (−)" onClick={() => zoomBy(1 / 1.2)} style={{ width: 28, height: 28 }}>
                <Minus size={14} strokeWidth={2.2} />
              </IconButton>
              <button
                type="button"
                className="od-act"
                title="Zoom to 100%"
                aria-label={`${Math.round(view.k * 100)}%. Zoom to 100%`}
                onClick={() => {
                  stop();
                  viewMoved.current = true;
                  setView((v) => zoomAround(v, 1, size.w / 2, size.h / 2));
                }}
                style={{ minWidth: 46, height: 28, padding: '0 4px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text, fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
              >
                {Math.round(view.k * 100)}%
              </button>
              <IconButton label="Zoom in (+)" onClick={() => zoomBy(1.2)} style={{ width: 28, height: 28 }}>
                <Plus size={14} strokeWidth={2.2} />
              </IconButton>
              <IconButton label="Show everything (0)" onClick={showAll} style={{ width: 28, height: 28 }}>
                <Maximize size={13} strokeWidth={2.2} />
              </IconButton>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The lines, under the cards. Lit lines come last, so they draw on top. */
const Edges = memo(function Edges({ cards, pos, edges, lit, dim, pal, measure }: { cards: Map<string, Card>; pos: Record<string, Point>; edges: DiagramEdge[]; lit: Set<string>; dim: boolean; pal: Palette; measure: Measure }) {
  const draw = (e: DiagramEdge, child: Rect, parent: Rect, lanes: Point[], endY?: number) =>
    lanes.length ? routedShape(child, rowMiddle(e.row), parent, lanes, endY) : edgeShape(child, rowMiddle(e.row), parent, e.from === e.to, endY);
  const first = edges
    .map((e) => {
      const c = cards.get(e.from);
      const p = cards.get(e.to);
      const cp = pos[e.from];
      const pp = pos[e.to];
      if (!c || !p || !cp || !pp) return null;
      const child = { ...cp, w: c.w, h: c.h };
      const parent = { ...pp, w: p.w, h: p.h };
      const lanes = e.from === e.to ? [] : lanesOf(pos, routeKey(e.to, e.from));
      return { e, child, parent, lanes, s: draw(e, child, parent, lanes) };
    })
    .filter((x) => x !== null);
  // Lines arriving on the same side of a card spread out along its header.
  const sides = new Map<string, typeof first>();
  for (const x of first) {
    const k = `${x.e.to}|${x.s.end.dir}`;
    sides.set(k, [...(sides.get(k) ?? []), x]);
  }
  const shapes = first.map((x) => x);
  for (const group of sides.values()) {
    if (group.length < 2) continue;
    const ends = spreadEnds(group.map((x) => (x.lanes.length ? x.lanes[x.lanes.length - 1].y : x.s.start.y) - x.parent.y));
    group.forEach((x, i) => (shapes[shapes.indexOf(x)] = { ...x, s: draw(x.e, x.child, x.parent, x.lanes, ends[i]) }));
  }
  const sorted = [...shapes.filter((x) => !lit.has(x.e.id)), ...shapes.filter((x) => lit.has(x.e.id))];
  // Field names on lit lines, unless there are so many they'd pile up.
  const labels = lit.size <= 12 ? sorted.filter((x) => lit.has(x.e.id)) : [];
  return (
    <g>
      {sorted.map(({ e, s }) => {
        const on = lit.has(e.id);
        const color = e.master ? pal.accent : pal.lookup;
        const width = (e.master ? 2 : 1.4) + (on ? 0.8 : 0);
        return (
          <g key={e.id} data-edge={e.id} opacity={dim && !on ? 0.16 : 1} style={{ transition: 'opacity 120ms' }}>
            <path d={s.d} fill="none" stroke="transparent" strokeWidth={12} data-ui="1" />
            <path d={s.d} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" />
            <path d={manyMark(s.start)} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" />
            <path d={oneMark(s.end, e.master)} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" />
            <title>{`${e.from}.${e.field} → ${e.to} (${e.master ? 'master-detail' : 'lookup'})`}</title>
          </g>
        );
      })}
      {labels.map(({ e, s }) => {
        const text = e.field;
        const w = measure(text, 'api') + 14;
        return (
          <g key={`l-${e.id}`} data-ui="1" transform={`translate(${s.mid.x - w / 2},${s.mid.y - 10})`} style={{ pointerEvents: 'none' }}>
            <rect width={w} height={20} rx={10} fill={pal.labelBg} stroke={e.master ? pal.accent : pal.border} />
            <text x={w / 2} y={13.5} textAnchor="middle" fontFamily={pal.mono} fontSize={11} fill={pal.text}>
              {text}
            </text>
          </g>
        );
      })}
    </g>
  );
});

/** A row's icon: a key for Id, T for the name field, a link for lookups, a dot for the rest. */
function RowIcon({ r, pal }: { r: CardRow; pal: Palette }) {
  const props = { x: CARD.padX - 1, y: 5, size: 12, strokeWidth: 2.1, 'aria-hidden': true } as const;
  if (r.kind === 'id') return <Key {...props} color={pal.accent} />;
  if (r.kind === 'name') return <Type {...props} color={pal.text2} />;
  if (r.kind === 'ref') return <Link2 {...props} color={r.master ? pal.accent : r.linked.length ? pal.text : pal.text2} />;
  return <circle cx={CARD.padX + 5} cy={11} r={2} fill={pal.text2} opacity={0.6} />;
}

const CardView = memo(function CardView({
  card: c,
  x,
  y,
  pal,
  measure,
  selected,
  dim,
  rowsLit,
  onAdd,
  onRetry,
  onSelect,
}: {
  card: Card;
  x: number;
  y: number;
  pal: Palette;
  measure: Measure;
  selected: boolean;
  dim: boolean;
  rowsLit: string;
  onAdd: (name: string) => void;
  onRetry: (name: string) => void;
  onSelect: (name: string) => void;
}) {
  const lit = new Set(rowsLit ? rowsLit.split(',').map(Number) : []);
  const headPath = `M0,${CARD.header} V${RADIUS} Q0,0 ${RADIUS},0 H${c.w - RADIUS} Q${c.w},0 ${c.w},${RADIUS} V${CARD.header} Z`;
  const noteW = c.note ? measure(c.note, 'small') : 0;
  const links = c.rows.filter((r) => r.linked.length).length;
  return (
    <g
      data-card={c.name}
      transform={`translate(${x},${y})`}
      opacity={dim ? 0.4 : 1}
      tabIndex={0}
      role="button"
      aria-label={`${c.label} (${c.name}), ${plural(links, 'lookup', 'lookups')} in the diagram`}
      onFocus={() => onSelect(c.name)}
      style={{ cursor: 'grab', outline: 'none', transition: 'opacity 120ms' }}
    >
      <rect x={0} y={2} width={c.w} height={c.h} rx={RADIUS} fill={pal.shadow} />
      <rect x={0} y={0} width={c.w} height={c.h} rx={RADIUS} fill={pal.card} stroke={pal.border} />
      <path d={headPath} fill={c.custom ? pal.headCustom : pal.head} />
      <line x1={0} x2={c.w} y1={CARD.header} y2={CARD.header} stroke={pal.border} />
      <text x={CARD.padX} y={20} fontFamily={pal.sans} fontSize={13} fontWeight={600} fill={pal.text}>
        {fit(c.label, c.w - CARD.padX * 2 - (noteW ? noteW + 14 : 0), 'title', measure)}
      </text>
      {c.note && (
        <text x={c.w - CARD.padX} y={20} textAnchor="end" fontFamily={pal.sans} fontSize={11} fontWeight={600} fill={c.custom ? pal.accentText : pal.text2}>
          {c.note}
        </text>
      )}
      <text x={CARD.padX} y={37} fontFamily={pal.mono} fontSize={11} fill={pal.text2}>
        {fit(c.name, c.w - CARD.padX * 2, 'api', measure)}
      </text>

      {c.state === 'loading' && (
        <text x={CARD.padX} y={CARD.header + CARD.padTop + 15} fontFamily={pal.sans} fontSize={11.5} fill={pal.text2}>
          Reading fields…
        </text>
      )}
      {c.state === 'error' && (
        <g>
          <text x={CARD.padX} y={CARD.header + CARD.padTop + 15} fontFamily={pal.sans} fontSize={11.5} fill={pal.danger}>
            {fit('Couldn’t read it.', 100, 'small', measure)}
            <title>{c.error}</title>
          </text>
          <text
            x={c.w - CARD.padX}
            y={CARD.header + CARD.padTop + 15}
            textAnchor="end"
            fontFamily={pal.sans}
            fontSize={11.5}
            fontWeight={600}
            fill={pal.accentText}
            data-action="retry"
            onClick={() => onRetry(c.name)}
            style={{ cursor: 'pointer' }}
          >
            Try again
          </text>
        </g>
      )}

      {c.rows.map((r, i) => {
        const target = rowTarget(r);
        const targetW = Math.min(measure(target, 'small'), c.w * 0.45);
        const addTo = !r.linked.length && r.addable.length ? r.addable[0] : null;
        const top = CARD.header + CARD.padTop + i * CARD.row;
        return (
          <g key={r.field} transform={`translate(0,${top})`}>
            {lit.has(i) && <rect x={4} y={1} width={c.w - 8} height={CARD.row - 2} rx={5} fill={pal.rowLit} />}
            <RowIcon r={r} pal={pal} />
            <text x={CARD.nameX} y={15} fontFamily={pal.mono} fontSize={11.5} fill={pal.text} fontWeight={r.kind === 'id' || r.kind === 'name' ? 600 : 400}>
              {fit(r.field, c.w - CARD.nameX - CARD.padX - targetW - 10, 'mono', measure)}
            </text>
            <text
              x={c.w - CARD.padX}
              y={15}
              textAnchor="end"
              fontFamily={pal.sans}
              fontSize={11}
              fontWeight={r.linked.length || addTo ? 600 : 400}
              fill={r.linked.length ? (r.master ? pal.accent : pal.text) : addTo ? pal.accentText : pal.text2}
              data-action={addTo ? 'add' : undefined}
              onClick={addTo ? () => onAdd(addTo) : undefined}
              style={addTo ? { cursor: 'pointer' } : undefined}
            >
              {fit(target, c.w * 0.45, 'small', measure)}
              {addTo && <title>{`Add ${addTo} to the diagram`}</title>}
            </text>
            <title>{`${r.label} (${r.field}): ${r.type}`}</title>
          </g>
        );
      })}
      {c.more > 0 && (
        <text x={CARD.nameX} y={CARD.header + CARD.padTop + c.rows.length * CARD.row + 15} fontFamily={pal.sans} fontSize={11} fill={pal.text2}>
          {c.more === c.system ? `${c.system} system ${c.system === 1 ? 'lookup' : 'lookups'} hidden` : `${c.more.toLocaleString()} more ${c.more === 1 ? 'field' : 'fields'}`}
        </text>
      )}
      {selected && <rect data-ui="1" x={-3} y={-3} width={c.w + 6} height={c.h + 6} rx={RADIUS + 3} fill="none" stroke={pal.accent} strokeWidth={2} />}
    </g>
  );
});

/** Buttons over the selected card. */
function CardToolbar({
  left,
  top,
  bottom,
  width,
  height,
  name,
  canQuery,
  related,
  onOpen,
  onQuery,
  onAdd,
  onRemove,
}: {
  left: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  name: string;
  canQuery: boolean;
  related: { parents: string[]; children: string[] };
  onOpen: () => void;
  onQuery: () => void;
  onAdd: (names: string[]) => void;
  onRemove: () => void;
}) {
  const { t } = useUi();
  // Above the card when there's room, else under it, else at the top.
  const above = top - 44;
  const y = above >= 8 ? above : bottom + 8 <= height - 44 ? bottom + 8 : 8;
  // Centred on the card, but kept inside the view.
  const bar = useRef<HTMLDivElement>(null);
  const [barW, setBarW] = useState(0);
  useLayoutEffect(() => setBarW(bar.current?.offsetWidth ?? 0), [name, related]);
  const x = Math.max(8, Math.min(left - barW / 2, width - barW - 8));
  const MAX = 40;
  const groups: MenuGroup[] = [];
  const list = (label: string, names: string[]) => {
    if (!names.length) return;
    groups.push({
      label,
      items: [
        ...(names.length > 1 ? [{ label: `All ${names.length}`, onPick: () => onAdd(names) }] : []),
        ...names.slice(0, MAX).map((n) => ({ label: n, onPick: () => onAdd([n]) })),
        ...(names.length > MAX ? [{ label: `${names.length - MAX} more: pick them from the list`, onPick: () => {}, disabled: true }] : []),
      ],
    });
  };
  list('Objects it looks up to', related.parents);
  list('Objects that look up to it', related.children);
  const btn: CSSProperties = { height: 28, padding: '0 10px', fontSize: 12.5, border: 0, background: 'transparent', boxShadow: 'none' };
  return (
    <div
      ref={bar}
      data-overlay
      role="toolbar"
      aria-label={name}
      style={{ position: 'absolute', left: x, top: y, display: 'flex', alignItems: 'center', gap: 2, padding: 3, borderRadius: t.glassRadius, background: t.glassBgStrong, border: t.glassBorder, boxShadow: t.glassShadow, backdropFilter: t.glassBlur, WebkitBackdropFilter: t.glassBlur, whiteSpace: 'nowrap', zIndex: 2 }}
    >
      <SecondaryButton onClick={onOpen} title={`See all of ${name}’s fields (Enter)`} style={btn}>
        <FileText size={13} strokeWidth={2} aria-hidden />
        Details
      </SecondaryButton>
      {groups.length > 0 ? (
        <MenuButton Icon={Workflow} label="Add related" groups={groups} />
      ) : (
        <SecondaryButton disabled title="Every object it links to is in the diagram" style={btn}>
          <Workflow size={13} strokeWidth={2} aria-hidden />
          Add related
        </SecondaryButton>
      )}
      <SecondaryButton onClick={onQuery} disabled={!canQuery} title="Opens the Query page with a SELECT of its fields" style={btn}>
        <Table2 size={13} strokeWidth={2} aria-hidden />
        Query
      </SecondaryButton>
      <IconButton label={`Remove ${name} from the diagram (Delete)`} onClick={onRemove} style={{ width: 28, height: 28 }}>
        <Trash2 size={13} strokeWidth={2} />
      </IconButton>
    </div>
  );
}

function Legend({ pal }: { pal: Palette }) {
  const { t } = useUi();
  const item = (master: boolean, label: string, title: string): ReactNode => (
    <span title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <svg width={34} height={12} aria-hidden style={{ overflow: 'visible' }}>
        <path d="M2,6 H32" stroke={master ? pal.accent : pal.lookup} strokeWidth={master ? 2 : 1.4} />
        <path d={manyMark({ x: 2, y: 6, dir: 1 })} fill="none" stroke={master ? pal.accent : pal.lookup} strokeWidth={master ? 2 : 1.4} />
        <path d={oneMark({ x: 32, y: 6, dir: -1 }, master)} fill="none" stroke={master ? pal.accent : pal.lookup} strokeWidth={master ? 2 : 1.4} />
      </svg>
      {label}
    </span>
  );
  return (
    <div data-overlay style={{ position: 'absolute', left: 12, bottom: 12, display: 'flex', alignItems: 'center', gap: 14, height: 34, padding: '0 12px', boxSizing: 'border-box', borderRadius: t.glassRadius, background: t.glassBgStrong, border: t.glassBorder, boxShadow: t.glassShadow, backdropFilter: t.glassBlur, WebkitBackdropFilter: t.glassBlur, fontSize: 12, color: t.text2, pointerEvents: 'auto' }}>
      {item(false, 'Lookup', 'The field can be empty, and deleting the parent keeps the child')}
      {item(true, 'Master-detail', 'Every child has a parent, and deleting the parent deletes its children')}
      <span style={srOnly}>The forked end of a line is the child: many records can point to one parent.</span>
    </div>
  );
}

function Empty({ starters, onAdd }: { starters: Starter[]; onAdd: (names: string[]) => void }) {
  const { t } = useUi();
  return (
    <div data-overlay style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '40px 16px', textAlign: 'center', pointerEvents: 'none' }}>
      <span aria-hidden style={{ width: 52, height: 52, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
        <Workflow size={26} strokeWidth={1.7} />
      </span>
      <span style={{ maxWidth: 400, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>Tick objects in the list to see how they connect. Each lookup becomes a line from the field to the object it points to.</span>
      {starters.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, maxWidth: 560, pointerEvents: 'auto' }}>
          {starters.map((s, i) =>
            i === 0 ? (
              <PrimaryButton key={s.label} onClick={() => onAdd(s.names)} style={{ height: 30, padding: '0 14px', fontSize: 12.5 }}>
                {s.label}
              </PrimaryButton>
            ) : (
              <SecondaryButton key={s.label} onClick={() => onAdd(s.names)} style={{ height: 30, padding: '0 14px', fontSize: 12.5 }}>
                {s.label}
              </SecondaryButton>
            ),
          )}
        </div>
      )}
    </div>
  );
}

