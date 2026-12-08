// The Schema page's diagram: which fields each object's card shows, the lines between
// cards, where the cards go, and the diagram as Mermaid text. No drawing and no
// network here, so all of it can be tested.

import { fieldType, isMasterDetail, objectKind } from './schema';
import { isApiName, type FieldInfo, type ObjectInfo } from './soql';

const lower = (s: string) => s.toLowerCase();

/** Most objects one diagram holds. Each one is a describe. */
export const MAX_DIAGRAM = 40;

/**
 * Which fields a card lists. `linked`: Id, the name field and lookups to objects in
 * the diagram. `lookups`: every lookup too. `all`: every field.
 */
export type FieldsMode = 'linked' | 'lookups' | 'all';

export const FIELDS_MODES: { value: FieldsMode; label: string }[] = [
  { value: 'linked', label: 'Linked fields' },
  { value: 'lookups', label: 'All lookups' },
  { value: 'all', label: 'All fields' },
];

/** Lookups most objects have. They'd tie every card to User, so they stay out unless asked for. */
const SYSTEM_LOOKUPS = new Set(['ownerid', 'createdbyid', 'lastmodifiedbyid']);

export function isSystemLookup(f: FieldInfo): boolean {
  return f.type === 'reference' && SYSTEM_LOOKUPS.has(lower(f.name));
}

/** Rows a card lists before "N more fields". */
export const MAX_ROWS = 60;

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

/** Sizes of a card, in diagram units (pixels at 100%). */
export const CARD = {
  header: 48,
  row: 22,
  padTop: 4,
  padBottom: 6,
  minW: 200,
  maxW: 320,
  padX: 12,
  /** Where a row's name starts, after its icon. */
  nameX: 30,
};

export interface CardRow {
  field: string;
  label: string;
  kind: 'id' | 'name' | 'ref' | 'field';
  /** The type as Setup shows it, like Text(80) or Lookup(Account). */
  type: string;
  /** Objects a lookup can point to. */
  targets: string[];
  /** Those of `targets` that are in the diagram, as the diagram names them. */
  linked: string[];
  /** Those the org has that aren't in the diagram yet: a click adds one. */
  addable: string[];
  master: boolean;
}

export interface Card {
  name: string;
  label: string;
  state: 'ready' | 'loading' | 'error';
  error?: string;
  /** "Custom", "Metadata type" and so on; empty for standard objects. */
  note: string;
  custom: boolean;
  rows: CardRow[];
  /** Fields the card leaves out. */
  more: number;
  /** Of those, Owner, Created By and Last Modified By, left out until asked for. */
  system: number;
  /** All the object's fields. */
  total: number;
  w: number;
  h: number;
}

/** Text widths, for card sizes. `title` is the card's label, `mono` field names, `small` types and notes. */
export type Measure = (text: string, font: 'title' | 'api' | 'mono' | 'small') => number;

const NOTES: Record<string, string> = { custom: 'Custom', metadata: 'Metadata type', event: 'Platform event', external: 'External', big: 'Big object' };

function noteFor(info: ObjectInfo): string {
  if (info.customSetting) return 'Custom setting';
  const kind = objectKind(info.name);
  if (kind !== 'standard') return NOTES[kind] ?? '';
  return info.custom ? 'Custom' : '';
}

let order: Intl.Collator | null = null;
const coll = () => (order ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }));

/**
 * The rows of a card: Id, the name field, lookups to objects in the diagram, then
 * (as `mode` asks) the other lookups and the other fields, each group by label.
 * `inDiagram` gives the diagram's name for an object in it, `available` the org's
 * name for one it has.
 */
export function cardRows(
  info: ObjectInfo,
  opts: { mode: FieldsMode; system: boolean; inDiagram: (name: string) => string | null; available: (name: string) => string | null; max?: number },
): { rows: CardRow[]; more: number } {
  const max = opts.max ?? MAX_ROWS;
  const byLabel = (a: FieldInfo, b: FieldInfo) => coll().compare(a.label || a.name, b.label || b.name) || coll().compare(a.name, b.name);
  const row = (f: FieldInfo, kind: CardRow['kind']): CardRow => {
    const targets = f.type === 'reference' ? (f.referenceTo ?? []) : [];
    const linked: string[] = [];
    const addable: string[] = [];
    for (const n of targets) {
      const d = opts.inDiagram(n);
      if (d) {
        if (!linked.includes(d)) linked.push(d);
        continue;
      }
      const a = opts.available(n);
      if (a && !addable.includes(a)) addable.push(a);
    }
    return { field: f.name, label: f.label || f.name, kind, type: fieldType(f, info.name), targets, linked, addable, master: isMasterDetail(f) };
  };

  const id = info.fields.find((f) => f.type === 'id');
  const names = info.fields.filter((f) => f.nameField && f.type !== 'id');
  const refs = info.fields.filter((f) => f.type === 'reference' && (f.referenceTo?.length ?? 0) > 0 && (opts.system || !isSystemLookup(f))).sort(byLabel);
  const linkedRefs = refs.filter((f) => !names.includes(f) && (f.referenceTo ?? []).some((n) => opts.inDiagram(n)));
  const otherRefs = refs.filter((f) => !names.includes(f) && !linkedRefs.includes(f));

  const rows: CardRow[] = [];
  if (id) rows.push(row(id, 'id'));
  for (const f of names) rows.push(row(f, 'name'));
  for (const f of linkedRefs) rows.push(row(f, 'ref'));
  if (opts.mode !== 'linked') for (const f of otherRefs) rows.push(row(f, 'ref'));
  if (opts.mode === 'all') {
    const shown = new Set(rows.map((r) => r.field));
    // System lookups left out by `system` stay out here too.
    for (const f of [...info.fields].sort(byLabel)) if (!shown.has(f.name) && !(isSystemLookup(f) && !opts.system)) rows.push(row(f, f.type === 'reference' ? 'ref' : 'field'));
  }
  // Lookups to objects in the diagram are never cut, so every line has a row to start from.
  const keep = Math.max(max, rows.filter((r) => r.linked.length).length + (id ? 1 : 0) + names.length);
  const cut = rows.slice(0, keep);
  return { rows: cut, more: info.fields.length - cut.length };
}

/** What a row shows on its right: the type, or for a lookup the objects it points to. */
export function rowTarget(r: CardRow): string {
  if (r.kind !== 'ref') return r.type;
  if (r.linked.length) return `→ ${shortList(r.linked)}`;
  if (r.addable.length) return `+ ${shortList(r.addable)}`;
  return `→ ${shortList(r.targets)}`;
}

function shortList(names: readonly string[]): string {
  return names.length <= 2 ? names.join(', ') : `${names[0]} +${names.length - 1}`;
}

export function cardHeight(rows: number, more: boolean): number {
  return CARD.header + CARD.padTop + (rows + (more ? 1 : 0)) * CARD.row + CARD.padBottom;
}

/** Where a row's middle is, from the top of its card. */
export function rowMiddle(index: number): number {
  return CARD.header + CARD.padTop + index * CARD.row + CARD.row / 2;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A card for a described object, sized to its text. */
export function readyCard(
  name: string,
  info: ObjectInfo,
  opts: { mode: FieldsMode; system: boolean; inDiagram: (name: string) => string | null; available: (name: string) => string | null; measure: Measure; max?: number },
): Card {
  const { rows, more } = cardRows(info, opts);
  const note = noteFor(info);
  const label = info.label || info.name;
  const head = Math.max(opts.measure(label, 'title') + (note ? opts.measure(note, 'small') + 16 : 0), opts.measure(info.name, 'api'));
  // A row's type is cut first, so it counts for at most 45% of the card.
  const widest = rows.reduce((w, r) => Math.max(w, CARD.nameX + opts.measure(r.field, 'mono') + 12 + Math.min(opts.measure(rowTarget(r), 'small'), CARD.maxW * 0.45) + CARD.padX), 0);
  const w = Math.ceil(clamp(Math.max(head + CARD.padX * 2, widest), CARD.minW, CARD.maxW));
  const shown = new Set(rows.map((r) => r.field));
  const system = opts.system ? 0 : info.fields.filter((f) => isSystemLookup(f) && !shown.has(f.name)).length;
  return { name, label, state: 'ready', note, custom: !!info.custom, rows, more: Math.max(0, more), system, total: info.fields.length, w, h: cardHeight(rows.length, more > 0) };
}

/** A card while its object is read, or when it couldn't be. */
export function waitingCard(name: string, state: 'loading' | 'error', error?: string): Card {
  return { name, label: name, state, error, note: '', custom: objectKind(name) !== 'standard', rows: [], more: 0, system: 0, total: 0, w: CARD.minW, h: cardHeight(1, false) };
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

export interface DiagramEdge {
  id: string;
  /** The object with the lookup field (the child). */
  from: string;
  field: string;
  /** Which of `from`'s rows the line starts at. */
  row: number;
  /** The object the field points to (the parent). */
  to: string;
  master: boolean;
}

/** One line for each lookup row and object in the diagram it points to. */
export function cardEdges(cards: readonly Card[]): DiagramEdge[] {
  const out: DiagramEdge[] = [];
  for (const c of cards) {
    c.rows.forEach((r, row) => {
      for (const to of r.linked) out.push({ id: `${c.name}.${r.field}>${to}`, from: c.name, field: r.field, row, to, master: r.master });
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point {
  w: number;
  h: number;
}
export interface Box {
  id: string;
  w: number;
  h: number;
}
/** A child (`from`) pointing to its parent (`to`). */
export interface Link {
  from: string;
  to: string;
}

const GAP_X = 120;
const GAP_Y = 32;
const GAP_GROUP = 72;
/** Height of the room a line takes where it passes a column of cards. */
const LANE = 4;

/** Where two cards' line was laid out: `parent>child`. Lines between the same two cards share it. */
export const routeKey = (parent: string, child: string) => `${parent}>${child}`;

export interface Laid {
  /** Each card's top-left corner. */
  pos: Record<string, Point>;
  /**
   * Points a line passes on its way past columns of cards, from the child end to the
   * parent end, by routeKey. Lines between neighbouring columns have none.
   */
  routes: Record<string, Point[]>;
}

/**
 * Places the cards in columns, parents left of their children, ordered to keep lines
 * short and untangled (a Sugiyama layout: a line that skips columns gets a lane in
 * each column it passes). Groups of cards that don't touch are laid out on their own
 * and packed into rows.
 */
export function layout(boxes: readonly Box[], links: readonly Link[]): Laid {
  const ids = boxes.map((b) => b.id);
  const known = new Set(ids);
  const pairs = new Map<string, Link>();
  for (const l of links) {
    if (l.from === l.to || !known.has(l.from) || !known.has(l.to)) continue;
    pairs.set(routeKey(l.to, l.from), l);
  }
  const neighbours = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  for (const l of pairs.values()) {
    neighbours.get(l.from)!.add(l.to);
    neighbours.get(l.to)!.add(l.from);
  }
  // Groups of connected cards, biggest first.
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const group: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const at = stack.pop()!;
      group.push(at);
      for (const n of neighbours.get(at)!) if (!seen.has(n)) (seen.add(n), stack.push(n));
    }
    groups.push(group.sort((a, b) => ids.indexOf(a) - ids.indexOf(b)));
  }
  groups.sort((a, b) => b.length - a.length);

  const size = new Map(boxes.map((b) => [b.id, b]));
  const placed = groups.map((g) => {
    const inGroup = new Set(g);
    return layoutGroup(g, [...pairs.values()].filter((l) => inGroup.has(l.from)), size);
  });
  return pack(placed);
}

type Group = Laid & { w: number; h: number };

/** One connected group of cards, with its top-left at 0,0. */
function layoutGroup(ids: string[], links: Link[], size: Map<string, Box>): Group {
  if (ids.length === 1) {
    const b = size.get(ids[0])!;
    return { pos: { [ids[0]]: { x: 0, y: 0 } }, routes: {}, w: b.w, h: b.h };
  }
  // Arcs run parent → child. Cycles are broken by turning around arcs that close one.
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  const inDeg = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const l of links) {
    out.get(l.to)!.push(l.from);
    inDeg.set(l.from, inDeg.get(l.from)! + 1);
  }
  const start = [...ids].sort((a, b) => inDeg.get(a)! - inDeg.get(b)! || out.get(b)!.length - out.get(a)!.length);
  const state = new Map<string, 1 | 2>();
  /** [from, to, the line's routeKey]. */
  const arcs: [string, string, string][] = [];
  const visit = (u: string) => {
    state.set(u, 1);
    for (const v of out.get(u)!) {
      const s = state.get(v);
      if (s === 1) arcs.push([v, u, routeKey(u, v)]);
      else {
        arcs.push([u, v, routeKey(u, v)]);
        if (!s) visit(v);
      }
    }
    state.set(u, 2);
  };
  for (const id of start) if (!state.has(id)) visit(id);

  const kids = new Map<string, string[]>(ids.map((id) => [id, []]));
  const parents = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const [p, c] of arcs) {
    if (!kids.get(p)!.includes(c)) kids.get(p)!.push(c);
    if (!parents.get(c)!.includes(p)) parents.get(c)!.push(p);
  }

  // Columns: the longest path from a card with no parents, then cards with no
  // parents move right, next to their nearest child.
  const topo: string[] = [];
  const left = new Map(ids.map((id) => [id, parents.get(id)!.length]));
  const ready = start.filter((id) => left.get(id) === 0);
  while (ready.length) {
    const u = ready.shift()!;
    topo.push(u);
    for (const v of kids.get(u)!) {
      left.set(v, left.get(v)! - 1);
      if (left.get(v) === 0) ready.push(v);
    }
  }
  const rank = new Map<string, number>();
  for (const u of topo) rank.set(u, parents.get(u)!.reduce((r, p) => Math.max(r, rank.get(p)! + 1), 0));
  for (const u of [...topo].reverse()) {
    if (parents.get(u)!.length || !kids.get(u)!.length) continue;
    rank.set(u, Math.min(...kids.get(u)!.map((k) => rank.get(k)!)) - 1);
  }
  const low = Math.min(...rank.values());
  for (const u of topo) rank.set(u, rank.get(u)! - low);

  // A line that skips columns gets a lane (a point with no card) in each one.
  const nb = new Map<string, string[]>(ids.map((id) => [id, []]));
  const high = new Map<string, number>(); // a lane's height
  const chains = new Map<string, string[]>(); // `from>to` → lanes, left to right
  const routeOf: [string, string][] = []; // [routeKey, chain key]
  const join = (a: string, b: string) => {
    if (!nb.get(a)!.includes(b)) nb.get(a)!.push(b);
    if (!nb.get(b)!.includes(a)) nb.get(b)!.push(a);
  };
  for (const [p, c, key] of arcs) {
    const chainKey = `${p}>${c}`;
    routeOf.push([key, chainKey]);
    if (chains.has(chainKey)) continue;
    const lanes: string[] = [];
    let prev = p;
    for (let r = rank.get(p)! + 1; r < rank.get(c)!; r++) {
      const lane = `\u0000${chainKey}|${r}`;
      nb.set(lane, []);
      rank.set(lane, r);
      high.set(lane, LANE);
      lanes.push(lane);
      join(prev, lane);
      prev = lane;
    }
    join(prev, c);
    chains.set(chainKey, lanes);
  }
  const all = [...topo, ...[...chains.values()].flat()];
  const columns: string[][] = [];
  for (const u of all) (columns[rank.get(u)!] ??= []).push(u);
  const h = (u: string) => high.get(u) ?? size.get(u)!.h;
  const w = (u: string) => (high.has(u) ? 0 : size.get(u)!.w);

  // Order each column by where its neighbours are (barycentres), sweeping both ways.
  const at = new Map<string, number>();
  columns.forEach((col) => col.forEach((u, i) => at.set(u, (i + 1) / (col.length + 1))));
  for (let pass = 0; pass < 12; pass++) {
    const down = pass % 2 === 0;
    const order = columns.map((_, i) => (down ? i : columns.length - 1 - i));
    for (const r of order) {
      const col = columns[r];
      const bary = new Map<string, number>();
      for (const u of col) {
        const side = nb.get(u)!.filter((v) => (down ? rank.get(v)! < r : rank.get(v)! > r));
        const use = side.length ? side : nb.get(u)!;
        bary.set(u, use.length ? use.reduce((s, v) => s + at.get(v)!, 0) / use.length : at.get(u)!);
      }
      col.sort((a, b) => bary.get(a)! - bary.get(b)! || at.get(a)! - at.get(b)!);
      col.forEach((u, i) => at.set(u, (i + 1) / (col.length + 1)));
    }
  }

  // x by column; y stacked, then pulled level with neighbours without overlapping.
  const colW = columns.map((col) => Math.max(0, ...col.map(w)));
  const colX: number[] = [];
  colW.reduce((x, cw, i) => ((colX[i] = x), x + cw + GAP_X), 0);
  const y = new Map<string, number>();
  const colH = (col: string[]) => col.reduce((s, u) => s + h(u) + GAP_Y, -GAP_Y);
  const tall = Math.max(...columns.map(colH));
  for (const col of columns) {
    let top = (tall - colH(col)) / 2;
    for (const u of col) {
      y.set(u, top);
      top += h(u) + GAP_Y;
    }
  }
  const mid = (u: string) => y.get(u)! + h(u) / 2;
  for (let pass = 0; pass < 12; pass++) {
    const order = columns.map((_, i) => (pass % 2 === 0 ? i : columns.length - 1 - i));
    for (const r of order) {
      const col = columns[r];
      const want = col.map((u) => {
        const n = nb.get(u)!;
        return n.length ? n.reduce((s, v) => s + mid(v), 0) / n.length - h(u) / 2 : y.get(u)!;
      });
      const tops = stackNear(want, col.map(h), GAP_Y);
      col.forEach((u, i) => y.set(u, tops[i]));
    }
  }

  const pos: Record<string, Point> = {};
  columns.forEach((col, r) => col.forEach((u) => (pos[u] = { x: colX[r] + (colW[r] - w(u)) / 2, y: high.has(u) ? mid(u) : y.get(u)! })));
  // A lane runs level across its column, so the line bends only between columns.
  // Routes run from the child (the arc's end, unless the arc was turned around) to the parent.
  const routes: Record<string, Point[]> = {};
  for (const [key, chainKey] of routeOf) {
    const lanes = chains.get(chainKey)!;
    if (!lanes.length) continue;
    const points = lanes.flatMap((l) => {
      const r = rank.get(l)!;
      return [
        { x: colX[r], y: mid(l) },
        { x: colX[r] + colW[r], y: mid(l) },
      ];
    });
    const child = key.slice(key.indexOf('>') + 1);
    routes[key] = chainKey.endsWith(`>${child}`) ? [...points].reverse() : points;
  }
  for (const l of high.keys()) delete pos[l];
  return normalise(pos, routes, size);
}

/**
 * Tops as close to `want` as they can be while keeping the order and `gap` between
 * neighbours: least squares under order constraints (pool adjacent violators).
 */
export function stackNear(want: readonly number[], heights: readonly number[], gap: number): number[] {
  const offset: number[] = [];
  heights.reduce((s, h, i) => ((offset[i] = s), s + h + gap), 0);
  const blocks: { sum: number; n: number }[] = [];
  for (let i = 0; i < want.length; i++) {
    blocks.push({ sum: want[i] - offset[i], n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.n <= b.sum / b.n) break;
      blocks.splice(-2, 2, { sum: a.sum + b.sum, n: a.n + b.n });
    }
  }
  const out: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.n; k++) out.push(b.sum / b.n + offset[out.length]);
  return out;
}

function normalise(pos: Record<string, Point>, routes: Record<string, Point[]>, size: Map<string, Box>): Group {
  const ids = Object.keys(pos);
  const lanes = Object.values(routes).flat();
  const x0 = Math.min(...ids.map((u) => pos[u].x), ...lanes.map((p) => p.x));
  const y0 = Math.min(...ids.map((u) => pos[u].y), ...lanes.map((p) => p.y));
  let w = 0;
  let h = 0;
  for (const u of ids) {
    pos[u] = { x: Math.round(pos[u].x - x0), y: Math.round(pos[u].y - y0) };
    w = Math.max(w, pos[u].x + size.get(u)!.w);
    h = Math.max(h, pos[u].y + size.get(u)!.h);
  }
  const moved: Record<string, Point[]> = {};
  for (const [k, list] of Object.entries(routes)) moved[k] = list.map((p) => ({ x: Math.round(p.x - x0), y: Math.round(p.y - y0) }));
  for (const p of Object.values(moved).flat()) h = Math.max(h, p.y);
  return { pos, routes: moved, w, h };
}

/** Groups in rows about as wide as the whole is tall times 1.6, biggest group first. */
function pack(groups: Group[]): Laid {
  const area = groups.reduce((s, g) => s + (g.w + GAP_GROUP) * (g.h + GAP_GROUP), 0);
  const limit = Math.max(...groups.map((g) => g.w), Math.sqrt(area * 1.6));
  const out: Laid = { pos: {}, routes: {} };
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const g of groups) {
    if (x > 0 && x + g.w > limit) {
      x = 0;
      y += rowH + GAP_GROUP;
      rowH = 0;
    }
    for (const [id, p] of Object.entries(g.pos)) out.pos[id] = { x: p.x + x, y: p.y + y };
    for (const [k, list] of Object.entries(g.routes)) out.routes[k] = list.map((p) => ({ x: p.x + x, y: p.y + y }));
    x += g.w + GAP_GROUP;
    rowH = Math.max(rowH, g.h);
  }
  return out;
}

/** Lane points live with the cards' corners, so they move (and animate) with them. */
const laneId = (key: string, i: number) => `\u0000${key}#${i}`;

/** Cards' corners and the lanes of their lines, in one record. */
export function flatten(laid: Laid): Record<string, Point> {
  const out = { ...laid.pos };
  for (const [key, list] of Object.entries(laid.routes)) list.forEach((p, i) => (out[laneId(key, i)] = p));
  return out;
}

/** The lanes a line passes, from its child end, or none. */
export function lanesOf(pos: Readonly<Record<string, Point>>, key: string): Point[] {
  const out: Point[] = [];
  for (let i = 0; pos[laneId(key, i)]; i++) out.push(pos[laneId(key, i)]);
  return out;
}

/** Whether an id in the record is a lane rather than a card. */
export const isLane = (id: string) => id.startsWith('\u0000');

/** The record without the lanes of lines to or from `card`, once it has moved. */
export function dropLanes(pos: Readonly<Record<string, Point>>, card: string): Record<string, Point> {
  const out: Record<string, Point> = {};
  for (const [id, p] of Object.entries(pos)) {
    if (isLane(id)) {
      const key = id.slice(1, id.lastIndexOf('#'));
      const [parent, child] = key.split('>');
      if (parent === card || child === card) continue;
    }
    out[id] = p;
  }
  return out;
}

/**
 * A spot for a card added to a diagram someone has arranged by hand: right of a
 * parent, else left of a child, else right of everything, moved down past any card
 * in the way.
 */
export function placeNear(box: Box, links: readonly Link[], placed: Readonly<Record<string, Rect>>): Point {
  const others = Object.values(placed);
  const parent = links.find((l) => l.from === box.id && l.to !== box.id && placed[l.to]);
  const child = links.find((l) => l.to === box.id && l.from !== box.id && placed[l.from]);
  let p: Point;
  if (parent) {
    const r = placed[parent.to];
    p = { x: r.x + r.w + GAP_X, y: r.y };
  } else if (child) {
    const r = placed[child.from];
    p = { x: r.x - box.w - GAP_X, y: r.y };
  } else if (others.length) {
    const b = bounds(others)!;
    p = { x: b.x + b.w + GAP_GROUP, y: b.y };
  } else p = { x: 0, y: 0 };
  for (let i = 0; i < 200; i++) {
    const hit = others.find((r) => p.x < r.x + r.w + 24 && p.x + box.w + 24 > r.x && p.y < r.y + r.h + 24 && p.y + box.h + 24 > r.y);
    if (!hit) break;
    p = { x: p.x, y: hit.y + hit.h + GAP_Y };
  }
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

export function bounds(rects: readonly Rect[]): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const x2 = Math.max(...rects.map((r) => r.x + r.w));
  const y2 = Math.max(...rects.map((r) => r.y + r.h));
  return { x, y, w: x2 - x, h: y2 - y };
}

// ---------------------------------------------------------------------------
// Lines between cards
// ---------------------------------------------------------------------------

export interface EdgeShape {
  /** SVG path data. */
  d: string;
  /** The child end, and which way the line leaves the card: 1 right, -1 left. */
  start: Point & { dir: 1 | -1 };
  /** The parent end. */
  end: Point & { dir: 1 | -1 };
  /** Halfway along, for a label. */
  mid: Point;
}

const cubic = (a: number, b: number, c: number, d: number, t: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d;

/**
 * A curve from a child's lookup row to its parent's header. Cards side by side join
 * facing edges; cards in one column join on their right; a card that looks up to
 * itself gets a loop.
 */
export function edgeShape(child: Rect, rowY: number, parent: Rect, self: boolean, endY: number = CARD.header / 2): EdgeShape {
  const y1 = child.y + rowY;
  const y2 = parent.y + endY;
  let x1: number;
  let x2: number;
  let d1: 1 | -1;
  let d2: 1 | -1;
  let reach: number;
  if (self) {
    x1 = x2 = child.x + child.w;
    d1 = d2 = 1;
    reach = 36 + Math.abs(y1 - y2) * 0.25;
  } else {
    const cc = child.x + child.w / 2;
    const pc = parent.x + parent.w / 2;
    const apart = Math.abs(cc - pc) > (child.w + parent.w) / 2 + 16;
    if (!apart) {
      x1 = child.x + child.w;
      x2 = parent.x + parent.w;
      d1 = d2 = 1;
      reach = 44 + Math.abs(x1 - x2) + Math.abs(y1 - y2) * 0.12;
      const far = Math.max(x1, x2) + reach;
      const c1x = far;
      const c2x = far;
      return shape(x1, y1, c1x, c2x, x2, y2, d1, d2);
    }
    if (cc > pc) {
      x1 = child.x;
      x2 = parent.x + parent.w;
      d1 = -1;
      d2 = 1;
    } else {
      x1 = child.x + child.w;
      x2 = parent.x;
      d1 = 1;
      d2 = -1;
    }
    reach = Math.max(48, Math.abs(x2 - x1) / 2);
  }
  return shape(x1, y1, x1 + d1 * reach, x2 + d2 * reach, x2, y2, d1, d2);
}

/**
 * A line through lanes: it leaves the child on the side facing the first lane, passes
 * each lane level, and joins the parent on the side facing the last. Each bend is a
 * curve that starts and ends level, so the line reads as one smooth stroke.
 */
export function routedShape(child: Rect, rowY: number, parent: Rect, lanes: readonly Point[], endY: number = CARD.header / 2): EdgeShape {
  const first = lanes[0];
  const last = lanes[lanes.length - 1];
  const d1: 1 | -1 = first.x < child.x + child.w / 2 ? -1 : 1;
  const d2: 1 | -1 = last.x < parent.x + parent.w / 2 ? -1 : 1;
  const start = { x: d1 < 0 ? child.x : child.x + child.w, y: child.y + rowY };
  const end = { x: d2 < 0 ? parent.x : parent.x + parent.w, y: parent.y + endY };
  const points = [start, ...lanes, end];
  const r = (n: number) => Math.round(n * 10) / 10;
  let d = `M${r(start.x)},${r(start.y)}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a.y === b.y) {
      d += ` L${r(b.x)},${r(b.y)}`;
      continue;
    }
    const cx = (a.x + b.x) / 2;
    d += ` C${r(cx)},${r(a.y)} ${r(cx)},${r(b.y)} ${r(b.x)},${r(b.y)}`;
  }
  const a = lanes[Math.floor((lanes.length - 1) / 2)];
  const b = lanes[Math.ceil((lanes.length - 1) / 2)];
  return { d, start: { ...start, dir: d1 }, end: { ...end, dir: d2 }, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
}

/**
 * Where lines meet a card's header when several arrive on one side: spread a few
 * pixels apart, in the order they come from (top first), so their ends don't pile up.
 * `from` holds the height each line comes from.
 */
export function spreadEnds(from: readonly number[]): number[] {
  const n = from.length;
  if (n < 2) return from.map(() => CARD.header / 2);
  const step = Math.min(8, (CARD.header - 16) / (n - 1));
  const order = from.map((y, i) => [y, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: number[] = new Array(n);
  order.forEach(([, i], k) => (out[i] = CARD.header / 2 + (k - (n - 1) / 2) * step));
  return out;
}

function shape(x1: number, y1: number, c1x: number, c2x: number, x2: number, y2: number, d1: 1 | -1, d2: 1 | -1): EdgeShape {
  const r = (n: number) => Math.round(n * 10) / 10;
  return {
    d: `M${r(x1)},${r(y1)} C${r(c1x)},${r(y1)} ${r(c2x)},${r(y2)} ${r(x2)},${r(y2)}`,
    start: { x: x1, y: y1, dir: d1 },
    end: { x: x2, y: y2, dir: d2 },
    mid: { x: cubic(x1, c1x, c2x, x2, 0.5), y: cubic(y1, y1, y2, y2, 0.5) },
  };
}

/** Crow's foot at the child end: "many". */
export function manyMark(p: Point & { dir: 1 | -1 }): string {
  const tip = p.x + p.dir * 11;
  return `M${tip},${p.y} L${p.x},${p.y - 5} M${tip},${p.y} L${p.x},${p.y} M${tip},${p.y} L${p.x},${p.y + 5}`;
}

/** Bars at the parent end: one for a lookup ("at most one"), two for master-detail ("exactly one"). */
export function oneMark(p: Point & { dir: 1 | -1 }, master: boolean): string {
  const a = p.x + p.dir * 7;
  const b = p.x + p.dir * 11;
  return master ? `M${a},${p.y - 5} L${a},${p.y + 5} M${b},${p.y - 5} L${b},${p.y + 5}` : `M${b},${p.y - 5} L${b},${p.y + 5}`;
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

export interface View {
  x: number;
  y: number;
  k: number;
}

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2.5;

/** A view that shows all of `box` in a `w` × `h` area, no bigger than 100%. */
export function fitView(box: Rect | null, w: number, h: number, pad = 48): View {
  if (!box || w <= 0 || h <= 0) return { x: pad, y: pad, k: 1 };
  const k = clamp(Math.min((w - pad * 2) / Math.max(box.w, 1), (h - pad * 2) / Math.max(box.h, 1), 1), MIN_ZOOM, MAX_ZOOM);
  return { x: (w - box.w * k) / 2 - box.x * k, y: (h - box.h * k) / 2 - box.y * k, k };
}

/** Zooms to `k`, keeping the diagram point under `px`, `py` (in view pixels) where it is. */
export function zoomAround(v: View, k: number, px: number, py: number): View {
  const next = clamp(k, MIN_ZOOM, MAX_ZOOM);
  const wx = (px - v.x) / v.k;
  const wy = (py - v.y) / v.k;
  return { x: px - wx * next, y: py - wy * next, k: next };
}

// ---------------------------------------------------------------------------
// Adding related objects
// ---------------------------------------------------------------------------

/**
 * Objects an object links to that the diagram doesn't have yet: its parents (lookup
 * targets) and its children (child relationships), each once, by name. `hidden`
 * holds history, share, feed and change event objects (lower-cased), left out.
 */
export function relatedObjects(
  info: ObjectInfo,
  opts: { available: (name: string) => string | null; inDiagram: (name: string) => string | null; hidden: ReadonlySet<string>; system: boolean },
): { parents: string[]; children: string[] } {
  const take = (list: string[], name: string) => {
    const a = opts.available(name);
    if (!a || opts.inDiagram(a) || opts.hidden.has(lower(a)) || list.includes(a)) return;
    list.push(a);
  };
  const parents: string[] = [];
  for (const f of info.fields) {
    if (f.type !== 'reference' || (!opts.system && isSystemLookup(f))) continue;
    for (const n of f.referenceTo ?? []) take(parents, n);
  }
  const children: string[] = [];
  for (const c of info.childRelationships ?? []) take(children, c.childSObject);
  const byName = (a: string, b: string) => coll().compare(a, b);
  return { parents: parents.sort(byName), children: children.sort(byName) };
}

// ---------------------------------------------------------------------------
// Mermaid
// ---------------------------------------------------------------------------

/** A name Mermaid takes as an entity or attribute. */
function mermaidName(s: string): string {
  const clean = s.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(clean) ? clean : `_${clean}`;
}

/**
 * The diagram as a Mermaid entity-relationship diagram, which GitHub, GitLab,
 * Confluence and Notion draw: each card with its rows, each line with its field.
 */
export function mermaid(cards: readonly Card[], edges: readonly DiagramEdge[]): string {
  const lines = ['erDiagram'];
  for (const e of edges) {
    // Parent side: exactly one for master-detail, at most one for a lookup. Child side: any number.
    lines.push(`    ${mermaidName(e.to)} ${e.master ? '||' : '|o'}--o{ ${mermaidName(e.from)} : "${e.field}"`);
  }
  for (const c of cards) {
    if (c.state !== 'ready') continue;
    lines.push(`    ${mermaidName(c.name)} {`);
    for (const r of c.rows) {
      const key = r.kind === 'id' ? ' PK' : r.kind === 'ref' ? ' FK' : '';
      const type = mermaidName(r.kind === 'ref' ? (r.master ? 'master_detail' : 'lookup') : r.type.replace(/\(.*$/, '').trim().toLowerCase() || 'field');
      lines.push(`        ${type} ${mermaidName(r.field)}${key} "${r.type.replace(/"/g, "'")}"`);
    }
    lines.push('    }');
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Saved diagrams
// ---------------------------------------------------------------------------

/** The objects in each diagram, by connection and API (`username|d`), kept on this computer, with when each last changed. */
export type DiagramSets = Record<string, { objects: string[]; changed: number }>;
/** Diagrams kept: the ones changed most recently. */
const KEEP_DIAGRAMS = 30;

export function loadDiagramSets(v: unknown): DiagramSets {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const all: [string, DiagramSets[string]][] = [];
  for (const [k, s] of Object.entries(v as Record<string, unknown>)) {
    if (!s || typeof s !== 'object' || !Array.isArray((s as { objects?: unknown }).objects)) continue;
    const { objects, changed } = s as { objects: unknown[]; changed?: unknown };
    all.push([k, { objects: objects.filter((n): n is string => typeof n === 'string' && isApiName(n)).slice(0, MAX_DIAGRAM), changed: typeof changed === 'number' && Number.isFinite(changed) ? changed : 0 }]);
  }
  all.sort((a, b) => b[1].changed - a[1].changed);
  return Object.fromEntries(all.slice(0, KEEP_DIAGRAMS));
}
