import { describe, expect, it } from 'vitest';
import { mockDescribe, mockObjects } from './mock-query';
import {
  bounds,
  CARD,
  cardEdges,
  cardHeight,
  cardRows,
  dropLanes,
  edgeShape,
  fitView,
  flatten,
  isLane,
  isSystemLookup,
  lanesOf,
  layout,
  loadDiagramSets,
  manyMark,
  MAX_ZOOM,
  mermaid,
  MIN_ZOOM,
  oneMark,
  placeNear,
  readyCard,
  relatedObjects,
  routedShape,
  routeKey,
  rowMiddle,
  rowTarget,
  spreadEnds,
  stackNear,
  waitingCard,
  zoomAround,
  type Box,
  type Card,
  type FieldsMode,
  type Link,
  type Rect,
} from './schema-diagram';
import type { FieldInfo, ObjectInfo } from './soql';

const lower = (s: string) => s.toLowerCase();
const finder = (names: string[]) => {
  const m = new Map(names.map((n) => [lower(n), n]));
  return (n: string) => m.get(lower(n)) ?? null;
};
const ORG = finder(mockObjects());
const measure = (text: string) => text.length * 7;
const card = (name: string, inDiagram: string[], mode: FieldsMode = 'linked', system = false): Card =>
  readyCard(name, mockDescribe(name, false), { mode, system, inDiagram: finder(inDiagram), available: ORG, measure });
const cardsFor = (names: string[], mode: FieldsMode = 'linked') => names.map((n) => card(n, names, mode));

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

describe('diagram cards', () => {
  it('lists Id, the name field and lookups to objects in the diagram', () => {
    const { rows, more } = cardRows(mockDescribe('Contact', false), { mode: 'linked', system: false, inDiagram: finder(['Contact', 'Account']), available: ORG });
    expect(rows.map((r) => r.field)).toEqual(['Id', 'Name', 'AccountId', 'ReportsToId']);
    expect(rows.map((r) => r.kind)).toEqual(['id', 'name', 'ref', 'ref']);
    expect(rows[2]).toMatchObject({ linked: ['Account'], type: 'Lookup(Account)', master: false });
    expect(more).toBe(mockDescribe('Contact', false).fields.length - 4);
  });

  it('leaves out Owner, Created By and Last Modified By unless asked', () => {
    const info = mockDescribe('Opportunity', false);
    const off = cardRows(info, { mode: 'lookups', system: false, inDiagram: finder(['Opportunity', 'User']), available: ORG });
    expect(off.rows.some((r) => r.field === 'OwnerId' || r.field === 'CreatedById')).toBe(false);
    const on = cardRows(info, { mode: 'linked', system: true, inDiagram: finder(['Opportunity', 'User']), available: ORG });
    expect(on.rows.filter((r) => r.linked.includes('User')).map((r) => r.field)).toEqual(['CreatedById', 'LastModifiedById', 'OwnerId']);
    expect(isSystemLookup({ name: 'OwnerId', label: 'Owner', type: 'reference' })).toBe(true);
    expect(isSystemLookup({ name: 'OwnerId', label: 'Owner', type: 'string' })).toBe(false);
  });

  it('shows other lookups as objects to add, then every field', () => {
    const lookups = cardRows(mockDescribe('Case', false), { mode: 'lookups', system: false, inDiagram: finder(['Case']), available: ORG });
    const account = lookups.rows.find((r) => r.field === 'AccountId')!;
    expect(account).toMatchObject({ linked: [], addable: ['Account'] });
    expect(rowTarget(account)).toBe('+ Account');
    // Linked ones come first: the self lookup to Case.
    expect(lookups.rows.map((r) => r.field).slice(0, 4)).toEqual(['Id', 'CaseNumber', 'Subject', 'ParentId']);
    const all = cardRows(mockDescribe('Case', false), { mode: 'all', system: false, inDiagram: finder(['Case']), available: ORG });
    expect(all.rows.length).toBe(mockDescribe('Case', false).fields.length - 3);
    expect(all.more).toBe(3);
    expect(new Set(all.rows.map((r) => r.field)).size).toBe(all.rows.length);
  });

  it('never cuts a lookup that draws a line', () => {
    const fields: FieldInfo[] = [{ name: 'Id', label: 'Id', type: 'id' }];
    for (let i = 0; i < 10; i++) fields.push({ name: `F${i}__c`, label: `F${i}`, type: 'reference', referenceTo: ['Account'] });
    const info: ObjectInfo = { name: 'X__c', fields };
    const { rows, more } = cardRows(info, { mode: 'all', system: false, inDiagram: finder(['X__c', 'Account']), available: ORG, max: 3 });
    expect(rows.length).toBe(11);
    expect(more).toBe(0);
    const cut = cardRows({ name: 'X__c', fields: [...fields, { name: 'A', label: 'A', type: 'string' }] }, { mode: 'all', system: false, inDiagram: finder(['X__c']), available: ORG, max: 3 });
    expect(cut.rows.length).toBe(3);
    expect(cut.more).toBe(9);
  });

  it('says where a lookup points', () => {
    const r = { field: 'WhatId', label: 'What', kind: 'ref' as const, type: 'Lookup', targets: ['Account', 'Case', 'Opportunity'], linked: [] as string[], addable: [] as string[], master: false };
    expect(rowTarget(r)).toBe('→ Account +2');
    expect(rowTarget({ ...r, linked: ['Account', 'Case'] })).toBe('→ Account, Case');
    expect(rowTarget({ ...r, kind: 'field', type: 'Text(80)' })).toBe('Text(80)');
  });

  it('sizes cards to their text, within limits', () => {
    const c = card('Invoice_Line__c', ['Invoice_Line__c', 'Invoice__c', 'Product2']);
    expect(c.w).toBeGreaterThanOrEqual(CARD.minW);
    expect(c.w).toBeLessThanOrEqual(CARD.maxW);
    expect(c.h).toBe(cardHeight(c.rows.length, c.more > 0));
    expect(c.note).toBe('Custom');
    expect(c.system).toBe(2);
    // Shown on request: none of them is hidden by the setting, so none is counted.
    const all = readyCard('Invoice_Line__c', mockDescribe('Invoice_Line__c', false), { mode: 'linked', system: true, inDiagram: finder(['Invoice_Line__c', 'Invoice__c', 'Product2']), available: ORG, measure: (t) => t.length * 7 });
    expect(all.system).toBe(0);
    const wide = readyCard('Account', mockDescribe('Account', false), { mode: 'all', system: false, inDiagram: finder(['Account']), available: ORG, measure: (t) => t.length * 40 });
    expect(wide.w).toBe(CARD.maxW);
    expect(waitingCard('Thing__c', 'loading')).toMatchObject({ state: 'loading', custom: true, rows: [], w: CARD.minW });
    expect(rowMiddle(0)).toBe(CARD.header + CARD.padTop + CARD.row / 2);
  });
});

describe('diagram lines', () => {
  it('draws one line per lookup and object in the diagram', () => {
    const cards = cardsFor(['Task', 'Account', 'Contact', 'Case']);
    const edges = cardEdges(cards);
    const task = edges.filter((e) => e.from === 'Task').map((e) => `${e.field}>${e.to}`);
    // WhatId can point to Account or Case; both are here.
    expect(task).toEqual(['WhatId>Account', 'WhatId>Case', 'WhoId>Contact']);
    expect(edges.find((e) => e.id === 'Case.ParentId>Case')).toMatchObject({ from: 'Case', to: 'Case' });
    const md = cardEdges(cardsFor(['Invoice__c', 'Invoice_Line__c']));
    expect(md).toEqual([{ id: 'Invoice_Line__c.Invoice__c>Invoice__c', from: 'Invoice_Line__c', field: 'Invoice__c', row: 2, to: 'Invoice__c', master: true }]);
  });

  it('joins facing sides of cards side by side', () => {
    const parent = { x: 0, y: 0, w: 200, h: 100 };
    const child = { x: 400, y: 50, w: 200, h: 100 };
    const s = edgeShape(child, 70, parent, false);
    expect(s.start).toMatchObject({ x: 400, y: 120, dir: -1 });
    expect(s.end).toMatchObject({ x: 200, y: CARD.header / 2, dir: 1 });
    expect(s.d.startsWith('M400,120 C')).toBe(true);
    const back = edgeShape(parent, 70, child, false, 10);
    expect(back.start).toMatchObject({ x: 200, dir: 1 });
    expect(back.end).toMatchObject({ x: 400, y: 60, dir: -1 });
  });

  it('loops cards in one column, and a card to itself, on the right', () => {
    const a = { x: 0, y: 0, w: 200, h: 100 };
    const b = { x: 10, y: 300, w: 200, h: 100 };
    const s = edgeShape(b, 70, a, false);
    expect(s.start).toMatchObject({ x: 210, dir: 1 });
    expect(s.end).toMatchObject({ x: 200, dir: 1 });
    expect(s.mid.x).toBeGreaterThan(210);
    const self = edgeShape(a, 70, a, true);
    expect(self.start).toMatchObject({ x: 200, y: 70, dir: 1 });
    expect(self.end).toMatchObject({ x: 200, y: CARD.header / 2, dir: 1 });
  });

  it('runs routed lines level through each lane', () => {
    const child = { x: 700, y: 0, w: 200, h: 100 };
    const parent = { x: 0, y: 0, w: 200, h: 100 };
    const s = routedShape(child, 60, parent, [
      { x: 580, y: 300 },
      { x: 320, y: 300 },
    ]);
    expect(s.start).toMatchObject({ x: 700, y: 60, dir: -1 });
    expect(s.end).toMatchObject({ x: 200, y: CARD.header / 2, dir: 1 });
    expect(s.d).toContain('L320,300');
    expect(s.mid).toEqual({ x: 450, y: 300 });
  });

  it('spreads ends that arrive on one side, in the order they come from', () => {
    expect(spreadEnds([50])).toEqual([CARD.header / 2]);
    const ends = spreadEnds([300, -40, 90]);
    expect(ends[1]).toBeLessThan(ends[2]);
    expect(ends[2]).toBeLessThan(ends[0]);
    expect(Math.min(...ends)).toBeGreaterThanOrEqual(8);
    expect(Math.max(...ends)).toBeLessThanOrEqual(CARD.header - 8);
  });

  it('marks the many and the one ends', () => {
    expect(manyMark({ x: 0, y: 0, dir: 1 })).toBe('M11,0 L0,-5 M11,0 L0,0 M11,0 L0,5');
    expect(oneMark({ x: 0, y: 0, dir: -1 }, false)).toBe('M-11,-5 L-11,5');
    expect(oneMark({ x: 0, y: 0, dir: 1 }, true).match(/M/g)).toHaveLength(2);
  });
});

describe('diagram layout', () => {
  const boxes = (cards: Card[]): Box[] => cards.map((c) => ({ id: c.name, w: c.w, h: c.h }));
  const linksOf = (cards: Card[]): Link[] => cardEdges(cards).map((e) => ({ from: e.from, to: e.to }));
  const rect = (laid: ReturnType<typeof layout>, b: Box): Rect => ({ ...laid.pos[b.id], w: b.w, h: b.h });

  it('puts parents left of their children, without overlaps', () => {
    const cards = cardsFor(['Case', 'Contact', 'Account', 'Opportunity', 'OpportunityLineItem', 'Product2', 'Invoice__c', 'Invoice_Line__c', 'Project__c', 'Shipment__c', 'Lead']);
    const bs = boxes(cards);
    const laid = layout(bs, linksOf(cards));
    expect(Object.keys(laid.pos).sort()).toEqual(bs.map((b) => b.id).sort());
    for (const e of cardEdges(cards)) {
      if (e.from === e.to) continue;
      expect(laid.pos[e.to].x, `${e.from} → ${e.to}`).toBeLessThan(laid.pos[e.from].x);
    }
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(overlap(rect(laid, bs[i]), rect(laid, bs[j])), `${bs[i].id} / ${bs[j].id}`).toBe(false);
    const b = bounds(bs.map((x) => rect(laid, x)))!;
    expect(b.x).toBe(0);
    expect(b.y).toBe(0);
    // The same input gives the same picture.
    expect(layout(bs, linksOf(cards))).toEqual(laid);
  });

  it('routes a line that skips a column through a lane, child end first', () => {
    const bs: Box[] = ['A', 'B', 'C'].map((id) => ({ id, w: 200, h: 120 }));
    // C looks up to B and to A; B looks up to A. So A, B, C sit in three columns.
    const laid = layout(bs, [
      { from: 'B', to: 'A' },
      { from: 'C', to: 'B' },
      { from: 'C', to: 'A' },
    ]);
    expect(laid.pos.A.x).toBeLessThan(laid.pos.B.x);
    expect(laid.pos.B.x).toBeLessThan(laid.pos.C.x);
    const lane = laid.routes[routeKey('A', 'C')];
    expect(lane).toHaveLength(2);
    expect(lane[0].x).toBeGreaterThan(lane[1].x);
    expect(lane[0].y).toBe(lane[1].y);
    expect(lane[1].x).toBe(laid.pos.B.x);
    expect(lane[0].x).toBe(laid.pos.B.x + 200);
    // The lane passes above or below B, not through it.
    expect(lane[0].y < laid.pos.B.y || lane[0].y > laid.pos.B.y + 120).toBe(true);
    expect(laid.routes[routeKey('A', 'B')]).toBeUndefined();
  });

  it('copes with cycles and lookups both ways', () => {
    const bs: Box[] = ['A', 'B', 'C'].map((id) => ({ id, w: 200, h: 100 }));
    const laid = layout(bs, [
      { from: 'A', to: 'B' },
      { from: 'B', to: 'A' },
      { from: 'B', to: 'C' },
      { from: 'C', to: 'A' },
      { from: 'A', to: 'A' },
    ]);
    expect(Object.keys(laid.pos).sort()).toEqual(['A', 'B', 'C']);
    for (const p of Object.values(laid.pos)) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });

  it('packs unconnected cards into rows', () => {
    const bs: Box[] = Array.from({ length: 9 }, (_, i) => ({ id: `O${i}`, w: 200, h: 100 }));
    const laid = layout(bs, []);
    const rows = new Set(Object.values(laid.pos).map((p) => p.y));
    expect(rows.size).toBeGreaterThan(1);
    expect(rows.size).toBeLessThan(9);
    expect(layout([], [])).toEqual({ pos: {}, routes: {} });
  });

  it('keeps lanes with the cards, and drops them when a card moves', () => {
    const pos = flatten({ pos: { A: { x: 0, y: 0 }, C: { x: 600, y: 0 } }, routes: { [routeKey('A', 'C')]: [{ x: 500, y: 200 }, { x: 300, y: 200 }] } });
    expect(Object.keys(pos).filter(isLane)).toHaveLength(2);
    expect(lanesOf(pos, routeKey('A', 'C'))).toEqual([
      { x: 500, y: 200 },
      { x: 300, y: 200 },
    ]);
    expect(lanesOf(pos, routeKey('C', 'A'))).toEqual([]);
    expect(Object.keys(dropLanes(pos, 'C'))).toEqual(['A', 'C']);
    expect(Object.keys(dropLanes(pos, 'B'))).toHaveLength(4);
  });

  it('stacks cards near where they want to be, in order, apart', () => {
    expect(stackNear([0, 200], [100, 100], 20)).toEqual([0, 200]);
    // Both want 0: they share the overlap.
    expect(stackNear([0, 0], [100, 100], 20)).toEqual([-60, 60]);
    const tops = stackNear([50, 10, 400], [80, 80, 80], 10);
    expect(tops[1] - tops[0]).toBeGreaterThanOrEqual(90 - 1e-9);
    expect(tops[2]).toBe(400);
  });

  it('finds room for a card added by hand', () => {
    const placed: Record<string, Rect> = { Account: { x: 0, y: 0, w: 200, h: 100 }, Contact: { x: 320, y: 0, w: 200, h: 100 } };
    const p = placeNear({ id: 'Case', w: 200, h: 100 }, [{ from: 'Case', to: 'Account' }], placed);
    expect(p.x).toBe(320);
    expect(p.y).toBeGreaterThanOrEqual(100);
    expect(overlap({ ...p, w: 200, h: 100 }, placed.Contact)).toBe(false);
    const parent = placeNear({ id: 'User', w: 200, h: 100 }, [{ from: 'Account', to: 'User' }], placed);
    expect(parent.x).toBeLessThan(0);
    const alone = placeNear({ id: 'Lead', w: 200, h: 100 }, [], placed);
    expect(alone.x).toBeGreaterThan(520);
    expect(placeNear({ id: 'Lead', w: 200, h: 100 }, [], {})).toEqual({ x: 0, y: 0 });
  });
});

describe('diagram view', () => {
  it('fits everything, at most at 100%', () => {
    const small = fitView({ x: 0, y: 0, w: 200, h: 100 }, 1000, 600);
    expect(small.k).toBe(1);
    expect(small.x).toBe(400);
    expect(small.y).toBe(250);
    const big = fitView({ x: 100, y: 100, w: 4000, h: 1000 }, 1000, 600, 50);
    expect(big.k).toBeCloseTo(900 / 4000);
    expect(big.x + 100 * big.k).toBeCloseTo(50);
    expect(fitView({ x: 0, y: 0, w: 1e6, h: 1e6 }, 1000, 600).k).toBe(MIN_ZOOM);
    expect(fitView(null, 1000, 600)).toEqual({ x: 48, y: 48, k: 1 });
  });

  it('zooms around the pointer, within limits', () => {
    const v = zoomAround({ x: 0, y: 0, k: 1 }, 2, 100, 50);
    expect(v).toEqual({ x: -100, y: -50, k: 2 });
    expect(zoomAround(v, 99, 0, 0).k).toBe(MAX_ZOOM);
    expect(zoomAround(v, 0, 0, 0).k).toBe(MIN_ZOOM);
  });
});

describe('adding related objects', () => {
  it('offers parents and children the diagram lacks, without companions or system lookups', () => {
    const hidden = new Set(['accounthistory', 'accountshare', 'accountfeed']);
    const r = relatedObjects(mockDescribe('Account', false), { available: ORG, inDiagram: finder(['Account', 'Contact']), hidden, system: false });
    expect(r.parents).toEqual([]);
    expect(r.children).toEqual(['Case', 'Invoice__c', 'Opportunity', 'Project__c', 'Shipment__c', 'Task']);
    const withUser = relatedObjects(mockDescribe('Account', false), { available: ORG, inDiagram: finder(['Account']), hidden, system: true });
    expect(withUser.parents).toEqual(['User']);
    expect(withUser.children).toContain('Contact');
  });
});

describe('mermaid', () => {
  it('writes the cards and lines as an entity-relationship diagram', () => {
    const cards = cardsFor(['Invoice__c', 'Invoice_Line__c', 'Account']);
    const text = mermaid([...cards, waitingCard('Product2', 'loading')], cardEdges(cards));
    expect(text.startsWith('erDiagram\n')).toBe(true);
    expect(text).toContain('    Invoice__c ||--o{ Invoice_Line__c : "Invoice__c"\n');
    expect(text).toContain('    Account |o--o{ Invoice__c : "Account__c"\n');
    expect(text).toContain('    Account |o--o{ Account : "ParentId"\n');
    expect(text).toContain('        id Id PK "ID"\n');
    expect(text).toContain('        master_detail Invoice__c FK "Master-Detail(Invoice__c)"\n');
    expect(text).toContain('        auto_number Name "Auto Number"\n');
    expect(text).not.toContain('Product2 {');
  });
});

describe('saved diagrams', () => {
  it('keeps the most recently changed ones and only object names', () => {
    const raw: Record<string, unknown> = { 'old|d': { objects: ['Account'], changed: 1 } };
    for (let i = 0; i < 30; i++) raw[`u${i}|d`] = { objects: ['Contact'], changed: 100 + i };
    raw['old|d'] = { objects: ['Account', 'Case', 'not a name!', 7], changed: 1000 };
    raw['bad|d'] = ['Account'];
    const sets = loadDiagramSets(raw);
    expect(Object.keys(sets)).toHaveLength(30);
    expect(sets['old|d']).toEqual({ objects: ['Account', 'Case'], changed: 1000 });
    expect(sets['u0|d']).toBeUndefined();
    expect(sets['bad|d']).toBeUndefined();
    expect(loadDiagramSets(null)).toEqual({});
    expect(loadDiagramSets({ 'x|d': { objects: ['Account'] } })).toEqual({ 'x|d': { objects: ['Account'], changed: 0 } });
  });
});
