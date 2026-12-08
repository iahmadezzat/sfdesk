// The Schema page: the active connection's objects, their fields and how they relate,
// from `sf sobject list` and `sf sobject describe`. An object is described only when
// it is shown, and kept for the session; Refresh reads it again. The Diagram view
// draws objects picked in the list as cards, with their lookups as lines.

import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronRight, Copy, List, Network, RefreshCw, Search, Table2, Workflow, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { plural } from '../lib/orgs';
import {
  accessText,
  BADGES,
  childRelationships,
  companions,
  defaultText,
  FIELD_FILTERS,
  fieldBadges,
  fieldType,
  filterObjects,
  isMasterDetail,
  KIND_NOTE,
  lookupFields,
  objectKind,
  objectQuery,
  onDeleteText,
  parentPath,
  picklistRows,
  relationMatches,
  shownFields,
  sizeText,
  subquery,
  type FieldFilter,
  type FieldSort,
  type FieldSortKey,
  type ObjectFilter,
  type ObjectKind,
} from '../lib/schema';
import { FIELDS_MODES, MAX_DIAGRAM, relatedObjects } from '../lib/schema-diagram';
import { isApiName, TOOLING_OBJECTS, type FieldInfo, type ObjectInfo } from '../lib/soql';
import { errorText, type Org } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { NoConnection, PageShell, Placeholder, RunError, useCopy, useFindShortcut, useRemembered } from './Page';
import { Badge, Select, Tabs } from './Panels';
import { SchemaDiagram, type DiagramPrefs, type SavedDiagram, type Starter } from './SchemaDiagram';
import { IconButton, SecondaryButton, Spinner, srOnly } from './ui';

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: unknown };
type Tab = 'fields' | 'relationships' | 'types';
type ViewKind = 'details' | 'diagram';

interface Prefs {
  /** One object's details, or a diagram of several. */
  view: ViewKind;
  diagram: DiagramPrefs;
  tooling: boolean;
  filter: ObjectFilter;
  /** Show history, share, feed and change event objects without searching for them. */
  withCompanions: boolean;
  tab: Tab;
  sort: FieldSort;
}

function loadPrefs(v: unknown): Prefs {
  const r = (v ?? {}) as Partial<Prefs>;
  const sort = r.sort && ['label', 'name', 'type'].includes(r.sort.key) && ['asc', 'desc'].includes(r.sort.dir) ? r.sort : { key: 'label' as const, dir: 'asc' as const };
  const d = (r.diagram ?? {}) as Partial<DiagramPrefs>;
  return {
    view: r.view === 'diagram' ? 'diagram' : 'details',
    diagram: { fields: FIELDS_MODES.some((m) => m.value === d.fields) ? d.fields! : 'linked', system: d.system === true },
    tooling: r.tooling === true,
    filter: r.filter === 'standard' || r.filter === 'custom' ? r.filter : 'all',
    withCompanions: r.withCompanions === true,
    tab: r.tab === 'relationships' || r.tab === 'types' ? r.tab : 'fields',
    sort,
  };
}

/** The objects in each diagram, by connection and API (`username|d`), kept on this computer. */
type DiagramSets = Record<string, string[]>;

function loadSets(v: unknown): DiagramSets {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: DiagramSets = {};
  for (const [k, list] of Object.entries(v as Record<string, unknown>).slice(-30)) {
    if (Array.isArray(list)) out[k] = list.filter((n): n is string => typeof n === 'string' && isApiName(n)).slice(0, MAX_DIAGRAM);
  }
  return out;
}

/** Objects read at once for a diagram: each one is an sf command. */
const DESCRIBE_AT_ONCE = 4;
/** Objects "Start with X and what it links to" adds, at most. */
const START_RELATED = 10;
const NO_LIST: string[] = [];

const lower = (s: string) => s.toLowerCase();
/** Rows drawn at first in the object list and the field table; scrolling down draws more. */
const STEP_OBJECTS = 300;
const STEP_FIELDS = 150;
/** Picklist values and relationship rows drawn before "and N more". */
const SHOW_VALUES = 300;
const SHOW_RELATIONS = 500;
const NO_NAMES: string[] = [];
const TOOLING_LIST: Load<string[]> = { state: 'ready', value: [...TOOLING_OBJECTS] };
/** Shortcuts on the empty page. */
const COMMON = { data: ['Account', 'Contact', 'Opportunity', 'Case', 'Lead', 'User'], tooling: ['ApexClass', 'CustomField', 'Flow', 'ValidationRule', 'EntityDefinition'] };

const KIND_TEXT: Record<ObjectKind, string> = {
  standard: 'Standard object',
  custom: 'Custom object',
  metadata: 'Custom metadata type',
  event: 'Platform event',
  external: 'External object',
  big: 'Big object',
};

/** More rows as a list scrolls near its end. `need` makes sure a row is drawn, for the keyboard. */
function useGrowing(step: number, reset: unknown) {
  const [count, setCount] = useState(step);
  useEffect(() => setCount(step), [reset, step]);
  return {
    count,
    onScroll: (e: { currentTarget: HTMLElement }) => {
      const el = e.currentTarget;
      if (el.scrollTop + el.clientHeight > el.scrollHeight - 400) setCount((n) => n + step);
    },
    need: (index: number) => setCount((n) => (index < n ? n : Math.ceil((index + 1) / step) * step)),
  };
}

export function SchemaView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, seg } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.schema', loadPrefs);
  const tooling = prefs.tooling;
  const api = tooling ? 't' : 'd';

  const [objects, setObjects] = useState<Record<string, Load<string[]>>>({});
  const [describes, setDescribes] = useState<Record<string, Load<ObjectInfo>>>({});
  /** The object shown for each connection and API, for the session. */
  const [shownObject, setShownObject] = useState<Record<string, string>>({});
  /** Objects opened before this one through a link, for the back button. */
  const [history, setHistory] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>('all');
  const searchBox = useRef<HTMLInputElement | null>(null);
  const [sets, saveSets] = useRemembered<DiagramSets>('sfdesk.schema.diagram', loadSets);
  const diagramMemory = useRef<Record<string, SavedDiagram>>({});

  const where = active ? `${active.username}|${api}` : '';
  const current = active ? (shownObject[where] ?? null) : null;
  const descKey = (o: Org, name: string, tool: boolean) => `${o.username}|${tool ? 't' : 'd'}|${lower(name)}`;
  const diagram = prefs.view === 'diagram';
  const inDiagram = (where && sets[where]) || NO_LIST;

  // Data objects come from sf; Tooling objects are a fixed list, as on the Query page.
  const listLoad: Load<string[]> | undefined = tooling ? TOOLING_LIST : active ? objects[active.username] : undefined;
  const loadObjects = (o: Org) => {
    setObjects((p) => ({ ...p, [o.username]: { state: 'loading' } }));
    act
      .listObjects(o)
      .then((list) => setObjects((p) => ({ ...p, [o.username]: { state: 'ready', value: [...list].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })) } })))
      .catch((e) => setObjects((p) => ({ ...p, [o.username]: { state: 'error', error: e } })));
  };
  useEffect(() => {
    if (visible && active && !tooling && !objects[active.username]) loadObjects(active);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, active?.username, tooling]);

  const describe = (o: Org, name: string, tool: boolean) => {
    const key = descKey(o, name, tool);
    setDescribes((p) => ({ ...p, [key]: { state: 'loading' } }));
    act
      .describeObject(o, name, tool)
      .then((info) => setDescribes((p) => ({ ...p, [key]: { state: 'ready', value: info } })))
      .catch((e) => setDescribes((p) => ({ ...p, [key]: { state: 'error', error: e } })));
  };

  // Describe the object shown, after a short pause, so arrowing down the list doesn't describe every object it passes.
  const infoLoad = active && current ? describes[descKey(active, current, tooling)] : undefined;
  useEffect(() => {
    if (!visible || !active || !current || infoLoad || diagram) return;
    const o = active;
    const id = setTimeout(() => describe(o, current, tooling), 160);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, active?.username, current, tooling, infoLoad, diagram]);

  // The diagram's objects, a few at a time.
  useEffect(() => {
    if (!visible || !active || !diagram) return;
    const loads = inDiagram.map((n) => describes[descKey(active, n, tooling)]);
    const busy = loads.filter((l) => l?.state === 'loading').length;
    const todo = inDiagram.filter((_, i) => !loads[i]);
    for (const n of todo.slice(0, Math.max(0, DESCRIBE_AT_ONCE - busy))) describe(active, n, tooling);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, active?.username, tooling, diagram, inDiagram, describes]);
  const diagramLoads = useMemo(
    () => (active ? Object.fromEntries(inDiagram.map((n) => [n, describes[descKey(active, n, tooling)]])) : {}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active?.username, tooling, inDiagram, describes],
  );

  // Another connection or API starts a new trail and a new search.
  useEffect(() => {
    setHistory([]);
    setSearch('');
  }, [active?.username, tooling]);

  const names = listLoad?.state === 'ready' ? listLoad.value : NO_NAMES;
  const hidden = useMemo(() => (tooling ? new Set<string>() : companions(names)), [names, tooling]);
  const shown = useMemo(
    () => filterObjects(names, { search, filter: tooling ? 'all' : prefs.filter, withCompanions: tooling || prefs.withCompanions, hidden }),
    [names, search, tooling, prefs.filter, prefs.withCompanions, hidden],
  );
  // A Tooling API object that isn't in the list can be typed, as on the Query page.
  const typed = tooling && isApiName(search.trim()) && !names.some((n) => lower(n) === lower(search.trim())) ? search.trim() : null;

  const show = (name: string) => setShownObject((p) => ({ ...p, [where]: name }));
  /** From the list: a fresh start, without a trail back. */
  const pick = (name: string) => {
    if (current && name === current) return;
    show(name);
    setHistory([]);
  };
  /** From a link to a related object: the back button returns here. */
  const follow = (name: string) => {
    if (!current || lower(name) === lower(current)) return;
    setHistory((h) => [...h, current].slice(-50));
    show(name);
  };
  const back = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((h) => h.slice(0, -1));
    show(prev);
  };

  const setDiagram = (list: string[]) => saveSets({ [where]: list.slice(0, MAX_DIAGRAM) });
  const addToDiagram = (list: string[]) => {
    const have = new Set(inDiagram.map(lower));
    const fresh: string[] = [];
    for (const n of list) {
      if (have.has(lower(n))) continue;
      have.add(lower(n));
      fresh.push(n);
    }
    if (!fresh.length) return;
    if (inDiagram.length + fresh.length > MAX_DIAGRAM) act.toast(`A diagram holds up to ${MAX_DIAGRAM} objects. Remove some to add others.`);
    setDiagram([...inDiagram, ...fresh]);
  };
  const removeFromDiagram = (name: string) => setDiagram(inDiagram.filter((n) => lower(n) !== lower(name)));
  const toggleInDiagram = (name: string) => (inDiagram.some((n) => lower(n) === lower(name)) ? removeFromDiagram(name) : addToDiagram([name]));
  const setView = (view: ViewKind) => savePrefs({ view });
  /** From the diagram: the object's details. */
  const openDetails = (name: string) => {
    show(name);
    setHistory([]);
    setView('details');
  };

  const refresh = () => {
    if (!active) return;
    const prefix = `${active.username}|${api}|`;
    setDescribes((p) => Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith(prefix))));
    if (!tooling) loadObjects(active);
  };

  const move = (to: number | 'first' | 'last') => {
    if (!shown.length) return;
    const at = current ? shown.findIndex((n) => lower(n) === lower(current)) : -1;
    const i = to === 'first' ? 0 : to === 'last' ? shown.length - 1 : at < 0 ? (to > 0 ? 0 : shown.length - 1) : Math.max(0, Math.min(shown.length - 1, at + to));
    if (diagram) show(shown[i]);
    else pick(shown[i]);
  };

  const busy = listLoad?.state === 'loading' || infoLoad?.state === 'loading';
  const apiSwitch = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div role="group" aria-label="View" style={{ display: 'flex', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
        {(
          [
            { key: 'details', label: 'Details', Icon: List, title: 'One object’s fields, relationships and record types' },
            { key: 'diagram', label: 'Diagram', Icon: Workflow, title: 'Objects you pick, with their lookups drawn as lines' },
          ] as const
        ).map((b) => (
          <button
            key={b.key}
            type="button"
            aria-pressed={prefs.view === b.key}
            title={b.title}
            onClick={() => setView(b.key)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 28, padding: '0 12px 0 10px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(prefs.view === b.key) }}
          >
            <b.Icon size={13} strokeWidth={2.2} aria-hidden />
            {b.label}
          </button>
        ))}
      </div>
      <div role="group" aria-label="API" style={{ display: 'flex', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
        {[
          { on: !tooling, label: 'Data', title: 'Objects that hold records, like accounts and contacts' },
          { on: tooling, label: 'Tooling API', title: 'Metadata objects, like Apex classes, flows and fields' },
        ].map((b, i) => (
          <button key={b.label} type="button" aria-pressed={b.on} title={b.title} onClick={() => savePrefs({ tooling: i === 1 })} style={{ height: 28, padding: '0 12px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(b.on) }}>
            {b.label}
          </button>
        ))}
      </div>
      <IconButton label={tooling ? 'Refresh this object' : 'Refresh objects and fields'} onClick={refresh} disabled={busy} style={{ width: 32, height: 32, border: t.btnBorder, background: t.btnBg }}>
        {busy ? <Spinner size={14} /> : <RefreshCw size={15} strokeWidth={2} />}
      </IconButton>
    </div>
  );

  const have = new Map(names.map((n) => [lower(n), n]));
  const starters: Starter[] = [];
  const currentInfo = infoLoad?.state === 'ready' ? infoLoad.value : null;
  if (current && currentInfo) {
    const rel = relatedObjects(currentInfo, { available: (n) => have.get(lower(n)) ?? null, inDiagram: () => null, hidden, system: false });
    const near = [...rel.parents, ...rel.children].filter((n) => lower(n) !== lower(current)).slice(0, START_RELATED);
    if (near.length) starters.push({ label: `${current} and what it links to`, names: [current, ...near] });
  }
  if (!tooling) {
    const sales = ['Account', 'Contact', 'Opportunity', 'Case', 'Lead'].map((n) => have.get(lower(n))).filter((n): n is string => !!n);
    if (sales.length > 1) starters.push({ label: 'Accounts, contacts and deals', names: sales });
  }

  if (!active) {
    return (
      <PageShell visible={visible} title="Schema" org={null}>
        <NoConnection Icon={Network} what="browse its objects" />
      </PageShell>
    );
  }

  return (
    <PageShell visible={visible} title="Schema" org={active} right={apiSwitch}>
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', borderTop: `1px solid ${t.divider}` }}>
        <aside aria-label={tooling ? 'Tooling API objects' : 'Objects'} style={{ flex: '0 0 264px', width: 264, minHeight: 0, display: 'flex', flexDirection: 'column', borderRight: `1px solid ${t.divider}` }}>
          <ObjectList
            load={listLoad}
            tooling={tooling}
            names={names}
            shown={shown}
            hiddenCount={hidden.size}
            typed={typed}
            search={search}
            setSearch={setSearch}
            searchRef={searchBox}
            filter={prefs.filter}
            setFilter={(filter) => savePrefs({ filter })}
            withCompanions={prefs.withCompanions}
            setWithCompanions={(withCompanions) => savePrefs({ withCompanions })}
            current={current}
            onPick={
              diagram
                ? (n) => {
                    show(n);
                    toggleInDiagram(n);
                  }
                : pick
            }
            onMove={move}
            onRetry={() => loadObjects(active)}
            checked={diagram ? new Set(inDiagram.map(lower)) : null}
          />
        </aside>
        <section aria-label={diagram ? 'Diagram' : 'Object'} style={{ flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {diagram ? (
            <SchemaDiagram
              key={where}
              where={where}
              org={active}
              tooling={tooling}
              names={inDiagram}
              loads={diagramLoads}
              orgNames={names}
              hidden={hidden}
              prefs={prefs.diagram}
              setPrefs={(p) => savePrefs((prev) => ({ diagram: { ...prev.diagram, ...p } }))}
              onAdd={addToDiagram}
              onRemove={removeFromDiagram}
              onClear={() => setDiagram([])}
              onOpen={openDetails}
              onRetry={(n) => describe(active, n, tooling)}
              memory={diagramMemory}
              starters={starters}
            />
          ) : current ? (
            <ObjectPanel
              key={`${where}|${current}`}
              visible={visible}
              org={active}
              name={current}
              load={infoLoad}
              tooling={tooling}
              back={history[history.length - 1] ?? null}
              onBack={back}
              onOpen={follow}
              onRetry={() => describe(active, current, tooling)}
              tab={prefs.tab}
              setTab={(tab) => savePrefs({ tab })}
              sort={prefs.sort}
              setSort={(sort) => savePrefs({ sort })}
              fieldFilter={fieldFilter}
              setFieldFilter={setFieldFilter}
              inDiagram={inDiagram.some((n) => lower(n) === lower(current))}
              onDiagram={() => {
                addToDiagram([current]);
                setView('diagram');
              }}
            />
          ) : (
            <Start tooling={tooling} names={names} onPick={pick} />
          )}
        </section>
      </div>
    </PageShell>
  );
}

/** The right side before an object is picked. */
function Start({ tooling, names, onPick }: { tooling: boolean; names: string[]; onPick: (n: string) => void }) {
  const { t } = useUi();
  const have = new Set(names.map(lower));
  const common = (tooling ? COMMON.tooling : COMMON.data).filter((n) => have.has(lower(n)));
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '40px 16px', textAlign: 'center' }}>
      <span aria-hidden style={{ width: 52, height: 52, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
        <Network size={26} strokeWidth={1.7} />
      </span>
      <span style={{ maxWidth: 380, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>Pick an object to see its fields, how it relates to other objects and what you can do with its records.</span>
      {common.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, maxWidth: 560 }}>
          {common.map((n) => (
            <SecondaryButton key={n} onClick={() => onPick(n)} style={{ height: 28, padding: '0 12px', fontSize: 12.5 }}>
              {n}
            </SecondaryButton>
          ))}
        </div>
      )}
    </div>
  );
}

function ListSearch({ value, onChange, placeholder, label, inputRef, onKeyDown, style }: { value: string; onChange: (v: string) => void; placeholder: string; label: string; inputRef?: RefObject<HTMLInputElement | null>; onKeyDown?: (e: ReactKeyboardEvent<HTMLInputElement>) => void; style?: CSSProperties }) {
  const { t } = useUi();
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, height: 30, padding: '0 6px 0 10px', boxSizing: 'border-box', borderRadius: t.searchRadius, background: t.fieldBg, border: t.fieldBorder, boxShadow: t.fieldUnderline, color: t.text2, minWidth: 0, ...style }}>
      <Search size={13} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto' }} />
      <span style={srOnly}>{label}</span>
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            e.stopPropagation();
            onChange('');
            return;
          }
          onKeyDown?.(e);
        }}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        style={{ flex: 1, minWidth: 0, height: 26, padding: 0, border: 0, background: 'transparent', color: t.text, fontSize: 12.5, outline: 'none' }}
      />
      {value && (
        <button type="button" className="od-act" aria-label="Clear search" title="Clear search (Esc)" onClick={() => onChange('')} style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 20, height: 20, padding: 0, border: 0, borderRadius: 999, background: 'transparent', color: t.text2 }}>
          <X size={13} strokeWidth={2.4} aria-hidden />
        </button>
      )}
    </label>
  );
}

function PaneNote({ children, tone }: { children: ReactNode; tone?: 'error' }) {
  const { t } = useUi();
  return <div style={{ padding: '10px 16px', fontSize: 12.5, lineHeight: 1.45, color: tone === 'error' ? t.danger : t.text2, overflowWrap: 'anywhere' }}>{children}</div>;
}

function ObjectList({
  load,
  tooling,
  names,
  shown,
  hiddenCount,
  typed,
  search,
  setSearch,
  searchRef,
  filter,
  setFilter,
  withCompanions,
  setWithCompanions,
  current,
  onPick,
  onMove,
  onRetry,
  checked,
}: {
  load: Load<string[]> | undefined;
  tooling: boolean;
  names: string[];
  shown: string[];
  hiddenCount: number;
  typed: string | null;
  search: string;
  setSearch: (v: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  filter: ObjectFilter;
  setFilter: (f: ObjectFilter) => void;
  withCompanions: boolean;
  setWithCompanions: (on: boolean) => void;
  current: string | null;
  onPick: (n: string) => void;
  onMove: (to: number | 'first' | 'last') => void;
  onRetry: () => void;
  /** In the Diagram view: the objects in the diagram, lower-cased. Rows get checkboxes. */
  checked: ReadonlySet<string> | null;
}) {
  const { t, seg } = useUi();
  const box = useRef<HTMLDivElement | null>(null);
  const grow = useGrowing(STEP_OBJECTS, shown);
  const q = search.trim();
  const ready = load?.state === 'ready';
  const at = current ? shown.findIndex((n) => lower(n) === lower(current)) : -1;

  // Keep the object shown in view, drawing more rows if the keyboard went past them.
  useEffect(() => {
    if (at < 0) return;
    grow.need(at);
    requestAnimationFrame(() => box.current?.querySelector(`[data-name="${shown[at]}"]`)?.scrollIntoView({ block: 'nearest' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, shown]);

  const keys = (e: ReactKeyboardEvent) => {
    if (checked && e.key === ' ' && !(e.target instanceof HTMLInputElement) && current) {
      e.preventDefault();
      onPick(current);
      return;
    }
    const step: Record<string, number | 'first' | 'last'> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10, Home: 'first', End: 'last' };
    const to = step[e.key];
    if (to === undefined) return;
    // In the search box, Home and End move the caret.
    if ((e.key === 'Home' || e.key === 'End') && e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    onMove(to);
  };

  const count = !ready ? '' : q || filter !== 'all' || (!withCompanions && hiddenCount) ? `${shown.length.toLocaleString()} of ${names.length.toLocaleString()}` : names.length.toLocaleString();
  const empty = ready && !shown.length && !typed;

  return (
    <>
      <div style={{ padding: '12px 16px 8px', display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <strong style={{ fontSize: 12.5 }}>{tooling ? 'Tooling API objects' : 'Objects'}</strong>
        <span style={{ fontSize: 11.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{count}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '0 12px 8px' }}>
        <ListSearch
          inputRef={searchRef}
          value={search}
          onChange={setSearch}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (typed && !shown.length) onPick(typed);
              else if (shown.length && (!current || !shown.some((n) => lower(n) === lower(current)))) onPick(shown[0]);
              return;
            }
            keys(e);
          }}
          placeholder={tooling ? 'Search or type a name' : `Search ${names.length ? names.length.toLocaleString() : ''} objects`.replace('  ', ' ')}
          label="Search objects"
        />
        {!tooling && (
          <div role="group" aria-label="Show" style={{ display: 'flex', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
            {(
              [
                ['all', 'All'],
                ['standard', 'Standard'],
                ['custom', 'Custom'],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} style={{ flex: 1, height: 24, padding: '0 8px', border: 0, borderRadius: t.segItemRadius, fontSize: 12, ...seg(filter === k) }}>
                {label}
              </button>
            ))}
          </div>
        )}
        {!tooling && hiddenCount > 0 && (
          <label
            title="Salesforce makes these for other objects: field history, sharing, Chatter feeds and change events. A search always finds them."
            style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden' }}
          >
            <input type="checkbox" checked={withCompanions} onChange={() => setWithCompanions(!withCompanions)} style={{ flex: '0 0 auto', width: 13, height: 13, margin: 0, accentColor: t.accent }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>Show {hiddenCount.toLocaleString()} history and sharing objects</span>
          </label>
        )}
      </div>
      <div
        ref={box}
        role="listbox"
        aria-label={tooling ? 'Tooling API objects' : 'Objects'}
        aria-multiselectable={checked ? true : undefined}
        aria-activedescendant={at >= 0 ? `schema-obj-${shown[at]}` : undefined}
        tabIndex={ready && shown.length ? 0 : -1}
        onKeyDown={keys}
        onScroll={grow.onScroll}
        style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '0 8px 10px', outline: 'none' }}
      >
        {(!load || load.state === 'loading') && (
          <PaneNote>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Spinner size={12} />
              Loading objects…
            </span>
          </PaneNote>
        )}
        {load?.state === 'error' && (
          <>
            <PaneNote tone="error">{errorText(load.error)}</PaneNote>
            <div style={{ padding: '0 16px' }}>
              <SecondaryButton onClick={onRetry} style={{ height: 28, fontSize: 12.5 }}>
                Try again
              </SecondaryButton>
            </div>
          </>
        )}
        {typed && (
          <ObjectRow name={typed} label={`Use “${typed}”`} on={!!current && lower(current) === lower(typed)} checked={checked ? checked.has(lower(typed)) : undefined} onPick={onPick} />
        )}
        {ready &&
          shown.slice(0, grow.count).map((n) => {
            const on = !!current && lower(current) === lower(n);
            return <ObjectRow key={n} name={n} on={on} note={tooling ? '' : KIND_NOTE[objectKind(n)]} checked={checked ? checked.has(lower(n)) : undefined} onPick={onPick} />;
          })}
        {empty && <PaneNote>{q ? `No objects match “${q}”.` : 'No objects to show.'}</PaneNote>}
        {tooling && ready && !q && <PaneNote>These are the most used ones. Type the name of any other Tooling API object to see it.</PaneNote>}
      </div>
    </>
  );
}

function ObjectRow({ name, label, note, on, checked, onPick }: { name: string; label?: string; note?: string; on: boolean; checked?: boolean; onPick: (n: string) => void }) {
  const { t, selBg } = useUi();
  const box = checked !== undefined;
  return (
    <div
      id={`schema-obj-${name}`}
      data-name={name}
      role="option"
      aria-selected={box ? checked : on}
      className={on ? undefined : 'od-act'}
      onClick={() => onPick(name)}
      title={name}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        height: 28,
        padding: '0 8px',
        borderRadius: t.navRadius,
        background: on ? selBg : 'transparent',
        color: label ? t.accentText : t.text,
        fontSize: 13,
        fontWeight: on || label ? 600 : 400,
        cursor: 'default',
      }}
    >
      {box && (
        <span
          aria-hidden
          style={{
            flex: '0 0 auto',
            width: 14,
            height: 14,
            boxSizing: 'border-box',
            borderRadius: 4,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: checked ? 0 : `1.5px solid ${t.dashed}`,
            background: checked ? t.accent : 'transparent',
            color: '#ffffff',
          }}
        >
          {checked && <Check size={10} strokeWidth={3.2} />}
        </span>
      )}
      <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label ?? name}</span>
      {note && <span style={{ flex: '0 0 auto', fontSize: 10.5, color: t.text2 }}>{note}</span>}
    </div>
  );
}

function ObjectPanel({
  visible,
  org,
  name,
  load,
  tooling,
  back,
  onBack,
  onOpen,
  onRetry,
  tab,
  setTab,
  sort,
  setSort,
  fieldFilter,
  setFieldFilter,
  inDiagram,
  onDiagram,
}: {
  visible: boolean;
  org: Org;
  name: string;
  load: Load<ObjectInfo> | undefined;
  tooling: boolean;
  back: string | null;
  onBack: () => void;
  onOpen: (name: string) => void;
  onRetry: () => void;
  tab: Tab;
  setTab: (t: Tab) => void;
  sort: FieldSort;
  setSort: (s: FieldSort) => void;
  fieldFilter: FieldFilter;
  setFieldFilter: (f: FieldFilter) => void;
  inDiagram: boolean;
  onDiagram: () => void;
}) {
  const { act } = useStore();
  const { t } = useUi();
  const copy = useCopy();
  const info = load?.state === 'ready' ? load.value : null;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const searchRef = useRef<HTMLInputElement | null>(null);
  useFindShortcut(visible && !!info, searchRef);

  const relations = info ? lookupFields(info).length + (info.childRelationships?.length ?? 0) : 0;
  const types = info?.recordTypeInfos ?? [];
  const showTab: Tab = tab === 'types' && !types.length ? 'fields' : tab;
  const pickedNames = info ? info.fields.filter((f) => picked.has(f.name)).map((f) => f.name) : [];

  const query = () => {
    if (!info) return;
    const q = objectQuery(info, pickedNames, tooling);
    act.openQuery(q.text, tooling);
    if (q.fields < q.total) act.toast(`The query has the first ${q.fields} of ${q.total} fields, as many as one query can send. Pick fields on the Schema page to choose others.`);
  };

  const title = info?.label ?? name;
  const queryLabel = pickedNames.length ? `Query ${plural(pickedNames.length, 'field', 'fields')}` : 'Query this object';

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 18px 10px', borderBottom: `1px solid ${t.divider}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, minHeight: 30 }}>
          {back && (
            <IconButton label={`Back to ${back}`} onClick={onBack} style={{ width: 28, height: 28 }}>
              <ArrowLeft size={15} strokeWidth={2} />
            </IconButton>
          )}
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, minWidth: 0, flex: '0 1 auto', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={title}>
            {title}
          </h2>
          <ApiName name={info?.name ?? name} what="the object’s API name" />
          <span style={{ flex: '1 1 0', minWidth: 0 }} />
          <SecondaryButton
            onClick={onDiagram}
            title={inDiagram ? 'Shows the diagram, where this object already is' : 'Adds this object to the diagram and shows it'}
            style={{ flex: '0 0 auto', height: 30, padding: '0 12px 0 10px', fontSize: 12.5 }}
          >
            <Workflow size={14} strokeWidth={2} aria-hidden />
            {inDiagram ? 'Show in diagram' : 'Add to diagram'}
          </SecondaryButton>
          <SecondaryButton
            onClick={query}
            disabled={!info || info.queryable === false}
            title={info?.queryable === false ? 'Salesforce doesn’t let you query this object' : 'Opens the Query page with a SELECT of these fields. It runs when you press Run.'}
            style={{ flex: '0 0 auto', height: 30, padding: '0 12px 0 10px', fontSize: 12.5 }}
          >
            <Table2 size={14} strokeWidth={2} aria-hidden />
            {queryLabel}
          </SecondaryButton>
        </div>
        {info && <ObjectFacts info={info} />}
      </div>

      {(!load || load.state === 'loading') && (
        <Placeholder>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Spinner size={12} />
            Reading {name}…
          </span>
        </Placeholder>
      )}
      {load?.state === 'error' && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10, padding: '14px 18px' }}>
          <div style={{ alignSelf: 'stretch' }}>
            <RunError error={load.error} org={org} />
          </div>
          <SecondaryButton onClick={onRetry} style={{ height: 28, fontSize: 12.5 }}>
            Try again
          </SecondaryButton>
        </div>
      )}

      {info && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 18px', borderBottom: `1px solid ${t.divider}` }}>
            <Tabs
              label="Show"
              value={showTab}
              onChange={setTab}
              items={[
                { key: 'fields' as const, label: 'Fields', count: info.fields.length },
                { key: 'relationships' as const, label: 'Relationships', count: relations },
                ...(types.length ? [{ key: 'types' as const, label: 'Record types', count: types.length }] : []),
              ]}
            />
          </div>
          {showTab === 'fields' && (
            <FieldsTab
              info={info}
              sort={sort}
              setSort={setSort}
              filter={fieldFilter}
              setFilter={setFieldFilter}
              picked={picked}
              setPicked={setPicked}
              onOpen={onOpen}
              searchRef={searchRef}
              onCopyNames={(list) => copy(list.join(', '), list.length === 1 ? list[0] : `${list.length} field names`)}
            />
          )}
          {showTab === 'relationships' && <RelationshipsTab info={info} onOpen={onOpen} searchRef={searchRef} />}
          {showTab === 'types' && <RecordTypesTab info={info} />}
        </>
      )}
    </>
  );
}

/** An API name in code type, with a button that copies it. */
function ApiName({ name, what, size = 12 }: { name: string; what?: string; size?: number }) {
  const { t } = useUi();
  const copy = useCopy();
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, minWidth: 0, flex: '0 1 auto' }}>
      <code style={{ minWidth: 0, fontFamily: t.mono, fontSize: size, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' }} title={name}>
        {name}
      </code>
      <CopyButton onClick={() => copy(name, what ?? name)} label={`Copy ${name}`} />
    </span>
  );
}

function CopyButton({ onClick, label }: { onClick: () => void; label: string }) {
  const { t } = useUi();
  return (
    <button
      type="button"
      className="od-act"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, padding: 0, border: 0, borderRadius: 6, background: 'transparent', color: t.text2 }}
    >
      <Copy size={12} strokeWidth={2} aria-hidden />
    </button>
  );
}

function Fact({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  const { t } = useUi();
  return (
    <div title={title} style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <dt style={{ fontSize: 11.5, color: t.text2 }}>{label}</dt>
      <dd style={{ margin: 0, minWidth: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 4px', fontSize: 12.5, fontWeight: 500, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{children}</dd>
    </div>
  );
}

function ObjectFacts({ info }: { info: ObjectInfo }) {
  const { t, tone } = useUi();
  const kind: ObjectKind = info.custom ? (objectKind(info.name) === 'standard' ? 'custom' : objectKind(info.name)) : 'standard';
  const rights: [string, boolean | undefined][] = [
    ['Create', info.createable],
    ['Edit', info.updateable],
    ['Delete', info.deletable],
    ['Query', info.queryable],
  ];
  return (
    <dl style={{ margin: 0, display: 'flex', flexWrap: 'wrap', gap: '8px 24px' }}>
      <Fact label="Kind">{info.customSetting ? 'Custom setting' : KIND_TEXT[kind]}</Fact>
      {info.labelPlural && <Fact label="Plural label">{info.labelPlural}</Fact>}
      <Fact label="Key prefix" title="The first three characters of its record IDs">
        {info.keyPrefix ? <code style={{ fontFamily: t.mono, fontSize: 12 }}>{info.keyPrefix}</code> : <span style={{ color: t.text2 }}>None</span>}
      </Fact>
      <Fact label="You can" title="What the signed-in user can do with these records">
        {rights.map(([label, ok]) => (
          <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginRight: 6, color: ok ? t.text : t.text2, textDecoration: ok ? undefined : 'line-through', textDecorationColor: t.text2 }}>
            {ok ? <Check size={12} strokeWidth={2.6} color={tone('green')[2]} aria-hidden /> : <X size={12} strokeWidth={2.6} aria-hidden />}
            <span>
              {label}
              <span style={srOnly}>{ok ? ': yes' : ': no'}</span>
            </span>
          </span>
        ))}
      </Fact>
    </dl>
  );
}

/** A related object's name that opens it here. */
function ObjectLink({ name, onOpen }: { name: string; onOpen: (n: string) => void }) {
  const { t } = useUi();
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen(name);
      }}
      title={`Show ${name}`}
      style={{ display: 'inline', padding: 0, border: 0, background: 'transparent', color: t.accentText, font: 'inherit', fontWeight: 600, cursor: 'pointer', textDecoration: 'underline', textDecorationColor: 'transparent', textUnderlineOffset: 2 }}
      onMouseEnter={(e) => (e.currentTarget.style.textDecorationColor = 'currentColor')}
      onMouseLeave={(e) => (e.currentTarget.style.textDecorationColor = 'transparent')}
    >
      {name}
    </button>
  );
}

/** "Lookup(Account, Contact)" with each object a link. */
function TypeWithLinks({ f, object, onOpen, max = 3 }: { f: FieldInfo; object: string; onOpen: (n: string) => void; max?: number }) {
  const text = fieldType(f, object);
  const to = f.referenceTo ?? [];
  const open = text.indexOf('(');
  if (f.type !== 'reference' || !to.length || open < 0) return <>{text}</>;
  const head = text.slice(0, open);
  const more = to.length - max;
  return (
    <>
      {head}(
      {to.slice(0, max).map((n, i) => (
        <Fragment key={n}>
          {i > 0 && ', '}
          <ObjectLink name={n} onOpen={onOpen} />
        </Fragment>
      ))}
      {more > 0 && ` +${more}`})
    </>
  );
}

const SORT_COLUMNS: { key: FieldSortKey; label: string }[] = [
  { key: 'label', label: 'Label' },
  { key: 'name', label: 'API name' },
  { key: 'type', label: 'Type' },
];

function FieldsTab({
  info,
  sort,
  setSort,
  filter,
  setFilter,
  picked,
  setPicked,
  onOpen,
  searchRef,
  onCopyNames,
}: {
  info: ObjectInfo;
  sort: FieldSort;
  setSort: (s: FieldSort) => void;
  filter: FieldFilter;
  setFilter: (f: FieldFilter) => void;
  picked: Set<string>;
  setPicked: (next: Set<string>) => void;
  onOpen: (name: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  onCopyNames: (names: string[]) => void;
}) {
  const { t, selBg, inspBg } = useUi();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const shown = useMemo(() => shownFields(info.fields, { search, filter, sort, object: info.name }), [info, search, filter, sort]);
  const grow = useGrowing(STEP_FIELDS, shown);
  const at = open ? shown.findIndex((f) => f.name === open) : -1;
  const pickedShown = shown.filter((f) => picked.has(f.name)).length;
  const allShown = shown.length > 0 && pickedShown === shown.length;
  const allBox = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (allBox.current) allBox.current.indeterminate = pickedShown > 0 && !allShown;
  });
  // In table order, so a copied list reads like the table.
  const pickedList = shown.filter((f) => picked.has(f.name)).map((f) => f.name);
  const pickedHidden = picked.size - pickedList.length;

  useEffect(() => {
    if (at < 0) return;
    grow.need(at);
    requestAnimationFrame(() => box.current?.querySelector(`[data-field="${shown[at].name}"]`)?.scrollIntoView({ block: 'nearest' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  const toggle = (name: string) => {
    const next = new Set(picked);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setPicked(next);
  };
  const keys = (e: ReactKeyboardEvent) => {
    if (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') return;
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      setOpen(null);
      return;
    }
    const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
    if (step[e.key] === undefined || !shown.length) return;
    e.preventDefault();
    const i = at < 0 ? (step[e.key] > 0 ? 0 : shown.length - 1) : Math.max(0, Math.min(shown.length - 1, at + step[e.key]));
    setOpen(shown[i].name);
  };

  const th: CSSProperties = { position: 'sticky', top: 0, zIndex: 1, padding: 0, background: solid(t.dlgFootSticky), borderBottom: `1px solid ${t.divider}`, textAlign: 'left', fontWeight: 500, whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '6px 10px', borderBottom: `1px solid ${t.divider}`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'middle' };

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 18px', borderBottom: `1px solid ${t.divider}`, minWidth: 0 }}>
        <ListSearch
          inputRef={searchRef}
          value={search}
          onChange={setSearch}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && shown.length) {
              e.preventDefault();
              setOpen(shown[0].name);
              box.current?.focus();
            }
          }}
          placeholder={`Search ${info.fields.length.toLocaleString()} fields`}
          label="Search fields"
          style={{ flex: '1 1 220px', maxWidth: 320, height: 28 }}
        />
        <Select label="Show" value={filter} onChange={setFilter} options={FIELD_FILTERS} width={168} />
        <span style={{ flex: '1 1 0', minWidth: 0, fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'right' }}>
          {picked.size ? `${picked.size} selected${pickedHidden ? `, ${pickedHidden} not shown` : ''}` : search || filter !== 'all' ? `${shown.length.toLocaleString()} of ${info.fields.length.toLocaleString()}` : ''}
        </span>
        {picked.size > 0 && (
          <>
            <SecondaryButton onClick={() => onCopyNames(info.fields.filter((f) => picked.has(f.name)).map((f) => f.name))} title="Copy the selected API names as a comma list, for a SELECT" style={{ flex: '0 0 auto', height: 28, padding: '0 10px', fontSize: 12.5 }}>
              <Copy size={13} strokeWidth={2} aria-hidden />
              Copy names
            </SecondaryButton>
            <IconButton label="Clear selection" onClick={() => setPicked(new Set())} style={{ width: 28, height: 28 }}>
              <X size={14} strokeWidth={2.2} />
            </IconButton>
          </>
        )}
      </div>
      <div ref={box} tabIndex={0} onKeyDown={keys} onScroll={grow.onScroll} aria-label="Fields" role="region" style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', outline: 'none' }}>
        {!shown.length ? (
          <Placeholder>{search.trim() ? `No fields match “${search.trim()}”.` : 'No fields of this kind.'}</Placeholder>
        ) : (
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 640, tableLayout: 'fixed', fontSize: 12.5 }}>
            <colgroup>
              <col style={{ width: 36 }} />
              <col style={{ width: '25%' }} />
              <col style={{ width: '26%' }} />
              <col style={{ width: '25%' }} />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" style={{ ...th, padding: '0 4px 0 16px' }}>
                  <input
                    ref={allBox}
                    type="checkbox"
                    checked={allShown}
                    onChange={() => {
                      const next = new Set(picked);
                      for (const f of shown) {
                        if (allShown) next.delete(f.name);
                        else next.add(f.name);
                      }
                      setPicked(next);
                    }}
                    aria-label={search || filter !== 'all' ? 'Select the fields shown' : 'Select all fields'}
                    title={search || filter !== 'all' ? 'Select the fields shown' : 'Select all fields'}
                    style={{ display: 'block', width: 14, height: 14, margin: 0, accentColor: t.accent }}
                  />
                </th>
                {SORT_COLUMNS.map((c) => {
                  const on = sort.key === c.key;
                  const Arrow = on && sort.dir === 'desc' ? ArrowDown : ArrowUp;
                  return (
                    <th key={c.key} scope="col" style={th} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                      <button
                        type="button"
                        className="od-act od-sort"
                        data-on={on || undefined}
                        onClick={() => setSort({ key: c.key, dir: on && sort.dir === 'asc' ? 'desc' : 'asc' })}
                        title={on ? (sort.dir === 'asc' ? 'Sorted A to Z. Click for Z to A' : 'Sorted Z to A. Click for A to Z') : `Sort by ${c.label.toLowerCase()}`}
                        style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', height: 30, padding: '0 10px', border: 0, borderRadius: 0, background: 'transparent', color: on ? t.text : t.text2, fontSize: 12, fontWeight: on ? 600 : 500 }}
                      >
                        {c.label}
                        <Arrow className="od-sort-i" size={12} strokeWidth={2.4} aria-hidden />
                      </button>
                    </th>
                  );
                })}
                <th scope="col" style={{ ...th, padding: '0 10px', color: t.text2, fontSize: 12 }}>
                  Details
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, grow.count).map((f) => {
                const isOpen = f.name === open;
                const on = picked.has(f.name);
                const badges = fieldBadges(f);
                return (
                  <Fragment key={f.name}>
                    <tr
                      data-field={f.name}
                      className="od-row"
                      data-state={isOpen ? 'selected' : undefined}
                      aria-expanded={isOpen}
                      onClick={() => setOpen(isOpen ? null : f.name)}
                      style={{ background: isOpen ? selBg : on ? inspBg : undefined, cursor: 'default' }}
                    >
                      <td style={{ ...td, padding: '6px 4px 6px 16px' }} onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" checked={on} onChange={() => toggle(f.name)} aria-label={`Select ${f.name}`} style={{ display: 'block', width: 14, height: 14, margin: 0, accentColor: t.accent }} />
                      </td>
                      <td style={td} title={f.label}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                          <ChevronRight size={13} strokeWidth={2.2} aria-hidden style={{ flex: '0 0 auto', color: t.text2, transform: isOpen ? 'rotate(90deg)' : undefined, transition: 'transform 0.12s' }} />
                          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: isOpen ? 600 : 500 }}>{f.label || f.name}</span>
                        </span>
                      </td>
                      <td style={{ ...td, padding: '3px 4px 3px 10px' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                          <code style={{ minWidth: 0, fontFamily: t.mono, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' }} title={f.name}>
                            {f.name}
                          </code>
                          <CopyButton onClick={() => onCopyNames([f.name])} label={`Copy ${f.name}`} />
                        </span>
                      </td>
                      <td style={{ ...td, color: t.text2 }} title={fieldType(f, info.name)}>
                        <TypeWithLinks f={f} object={info.name} onOpen={onOpen} />
                      </td>
                      <td style={{ ...td, padding: '4px 10px' }}>
                        <span style={{ display: 'flex', gap: 4, overflow: 'hidden' }}>
                          {badges.map((b) => (
                            <Badge key={b} tone={BADGES[b].tone} title={BADGES[b].title} style={{ height: 18, padding: '0 6px', fontSize: 11, fontWeight: 600 }}>
                              {BADGES[b].label}
                            </Badge>
                          ))}
                        </span>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={5} style={{ padding: 0, borderBottom: `1px solid ${t.divider}`, background: inspBg }}>
                          <FieldDetails f={f} object={info.name} onOpen={onOpen} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

/** Makes a translucent header color solid, so rows don't show through a sticky header. */
const solid = (c: string) => c.replace(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*[\d.]+\)/, 'rgb($1, $2, $3)');

function FieldDetails({ f, object, onOpen }: { f: FieldInfo; object: string; onOpen: (n: string) => void }) {
  const { t } = useUi();
  const copy = useCopy();
  const size = sizeText(f);
  const def = defaultText(f);
  const values = picklistRows(f);
  const to = f.referenceTo ?? [];
  const path = f.relationshipName && to.length ? parentPath(f.relationshipName, to) : null;
  const master = isMasterDetail(f);
  const block: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 5 };
  const blockTitle: CSSProperties = { fontSize: 11.5, color: t.text2 };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '10px 18px 14px 56px', cursor: 'auto' }} onClick={(e) => e.stopPropagation()}>
      <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '10px 18px' }}>
        <Fact label="API name">
          <ApiName name={f.name} size={12} />
        </Fact>
        <Fact label="Type">
          <span>
            <TypeWithLinks f={f} object={object} onOpen={onOpen} max={50} />
          </span>
        </Fact>
        {size && <Fact label="Size">{size}</Fact>}
        <Fact label="You can set it" title="For the signed-in user">
          {accessText(f)}
        </Fact>
        {def !== null && <Fact label="Default">{f.defaultValueFormula ? <code style={{ fontFamily: t.mono, fontSize: 12 }}>{def}</code> : def}</Fact>}
        {path && (
          <Fact label="In SOQL" title="Read the parent’s fields through this relationship name">
            <code style={{ fontFamily: t.mono, fontSize: 12 }}>{path}</code>
            <CopyButton onClick={() => copy(path, path)} label={`Copy ${path}`} />
          </Fact>
        )}
        {master && <Fact label="When the parent is deleted">{f.cascadeDelete === false ? 'This record stays' : 'This record is deleted too'}</Fact>}
        {master && <Fact label="Moving to another parent">{f.updateable ? 'Allowed' : 'Not allowed'}</Fact>}
        {f.dependentPicklist && f.controllerName && <Fact label="Depends on">{f.controllerName}</Fact>}
        {f.restrictedPicklist && <Fact label="Other values">Not allowed</Fact>}
        {f.unique && <Fact label="Unique">Yes</Fact>}
        {f.externalId && <Fact label="External ID">Yes, upserts can match on it</Fact>}
      </dl>
      {f.inlineHelpText && (
        <div style={block}>
          <span style={blockTitle}>Help text</span>
          <span style={{ fontSize: 12.5, lineHeight: 1.45, userSelect: 'text', WebkitUserSelect: 'text', overflowWrap: 'anywhere' }}>{f.inlineHelpText}</span>
        </div>
      )}
      {f.calculatedFormula && (
        <div style={block}>
          <span style={{ ...blockTitle, display: 'flex', alignItems: 'center', gap: 4 }}>
            Formula
            <CopyButton onClick={() => copy(f.calculatedFormula ?? '', 'the formula')} label="Copy the formula" />
          </span>
          <pre style={{ margin: 0, padding: '8px 10px', borderRadius: 6, background: t.codeBg, fontFamily: t.mono, fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{f.calculatedFormula}</pre>
        </div>
      )}
      {values.length > 0 && (
        <div style={block}>
          <span style={{ ...blockTitle, display: 'flex', alignItems: 'center', gap: 4 }}>
            {plural(values.length, 'value', 'values')}
            <CopyButton onClick={() => copy(values.map((v) => v.value).join('\n'), plural(values.length, 'value', 'values'))} label="Copy the values" />
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '2px 18px', fontSize: 12.5 }}>
            {values.slice(0, SHOW_VALUES).map((v) => (
              <span key={v.value} style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, userSelect: 'text', WebkitUserSelect: 'text' }}>
                <code style={{ fontFamily: t.mono, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }} title={v.value}>
                  {v.value}
                </code>
                {v.label !== v.value && <span style={{ color: t.text2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }} title={v.label}>{v.label}</span>}
                {v.isDefault && <Badge tone="slate" style={{ height: 16, padding: '0 5px', fontSize: 10.5, fontWeight: 600 }}>Default</Badge>}
              </span>
            ))}
          </div>
          {values.length > SHOW_VALUES && <span style={{ fontSize: 12, color: t.text2 }}>And {(values.length - SHOW_VALUES).toLocaleString()} more. Copy them to see all.</span>}
        </div>
      )}
    </div>
  );
}

function RelationshipsTab({ info, onOpen, searchRef }: { info: ObjectInfo; onOpen: (n: string) => void; searchRef: RefObject<HTMLInputElement | null> }) {
  const { t } = useUi();
  const copy = useCopy();
  const [search, setSearch] = useState('');
  const lookups = useMemo(() => lookupFields(info), [info]);
  const children = useMemo(() => childRelationships(info), [info]);
  const ls = lookups.filter((f) => relationMatches(search, f.label, f.name, f.relationshipName, ...(f.referenceTo ?? [])));
  const cs = children.filter((c) => relationMatches(search, c.childSObject, c.field, c.relationshipName));
  const th: CSSProperties = { padding: '0 10px', height: 30, background: solid(t.dlgFootSticky), borderBottom: `1px solid ${t.divider}`, textAlign: 'left', fontSize: 12, fontWeight: 500, color: t.text2, whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '6px 10px', borderBottom: `1px solid ${t.divider}`, verticalAlign: 'middle', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
  const code: CSSProperties = { fontFamily: t.mono, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' };
  const table: CSSProperties = { borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 640, tableLayout: 'fixed', fontSize: 12.5, borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' };
  const searching = !!search.trim();

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 18px', borderBottom: `1px solid ${t.divider}` }}>
        <ListSearch inputRef={searchRef} value={search} onChange={setSearch} placeholder="Search relationships" label="Search relationships" style={{ flex: '1 1 220px', maxWidth: 320, height: 28 }} />
      </div>
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 18, padding: '14px 18px 18px' }}>
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>Lookups to other objects</h3>
            <span style={{ fontSize: 12, color: t.text2 }}>{searching ? `${ls.length} of ${lookups.length}` : lookups.length}</span>
          </div>
          <span style={{ fontSize: 12, color: t.text2 }}>Fields on {info.name} that point to a parent record. Read the parent’s fields in SOQL with dot notation.</span>
          {ls.length ? (
            <table style={table}>
              <colgroup>
                <col style={{ width: '30%' }} />
                <col style={{ width: '25%' }} />
                <col style={{ width: '17%' }} />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th style={th}>Field</th>
                  <th style={th}>Points to</th>
                  <th style={th}>Kind</th>
                  <th style={th}>In SOQL</th>
                </tr>
              </thead>
              <tbody>
                {ls.slice(0, SHOW_RELATIONS).map((f) => {
                  const path = f.relationshipName ? parentPath(f.relationshipName, f.referenceTo ?? []) : null;
                  const to = f.referenceTo ?? [];
                  return (
                    <tr key={f.name} className="od-row">
                      <td style={td} title={`${f.label} (${f.name})`}>
                        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                          <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.label}</span>
                          <code style={{ ...code, fontSize: 11, color: t.text2 }}>{f.name}</code>
                        </span>
                      </td>
                      <td style={{ ...td, whiteSpace: 'normal' }}>
                        {to.slice(0, 8).map((n, i) => (
                          <Fragment key={n}>
                            {i > 0 && ', '}
                            <ObjectLink name={n} onOpen={onOpen} />
                          </Fragment>
                        ))}
                        {to.length > 8 && <span style={{ color: t.text2 }}> and {to.length - 8} more</span>}
                      </td>
                      <td style={{ ...td, color: t.text2 }}>{isMasterDetail(f) ? 'Master-detail' : to.length > 1 ? 'Lookup, any of these' : 'Lookup'}</td>
                      <td style={{ ...td, padding: '3px 4px 3px 10px' }}>
                        {path ? (
                          <span style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                            <code style={code} title={path}>
                              {path}
                            </code>
                            <CopyButton onClick={() => copy(path, path)} label={`Copy ${path}`} />
                          </span>
                        ) : (
                          <span style={{ color: t.text2 }}>–</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <span style={{ fontSize: 12.5, color: t.text2 }}>{searching ? 'None match.' : `${info.name} doesn’t look up to other objects.`}</span>
          )}
        </section>

        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>Child relationships</h3>
            <span style={{ fontSize: 12, color: t.text2 }}>{searching ? `${cs.length} of ${children.length}` : children.length}</span>
          </div>
          <span style={{ fontSize: 12, color: t.text2 }}>Objects with a lookup to {info.name}. Read them in SOQL with a subquery on the relationship name.</span>
          {cs.length ? (
            <table style={table}>
              <colgroup>
                <col style={{ width: '26%' }} />
                <col style={{ width: '22%' }} />
                <col style={{ width: '17%' }} />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th style={th}>Child object</th>
                  <th style={th}>Its field</th>
                  <th style={th} title={`What deleting a ${info.name} record does to these records`}>
                    On delete
                  </th>
                  <th style={th}>In SOQL</th>
                </tr>
              </thead>
              <tbody>
                {cs.slice(0, SHOW_RELATIONS).map((c) => {
                  const sub = subquery(c);
                  return (
                    <tr key={`${c.childSObject}.${c.field}.${c.relationshipName}`} className="od-row">
                      <td style={td}>
                        <ObjectLink name={c.childSObject} onOpen={onOpen} />
                      </td>
                      <td style={td}>
                        <code style={code} title={c.field}>
                          {c.field ?? '–'}
                        </code>
                      </td>
                      <td style={{ ...td, color: c.cascadeDelete || c.restrictedDelete ? t.text : t.text2 }}>{onDeleteText(c)}</td>
                      <td style={{ ...td, padding: '3px 4px 3px 10px' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                          <code style={code} title={sub}>
                            {sub}
                          </code>
                          <CopyButton onClick={() => copy(sub, 'the subquery')} label={`Copy ${sub}`} />
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <span style={{ fontSize: 12.5, color: t.text2 }}>{searching ? 'None match.' : `No objects look up to ${info.name}.`}</span>
          )}
          {cs.length > SHOW_RELATIONS && <span style={{ fontSize: 12, color: t.text2 }}>Showing the first {SHOW_RELATIONS}. Search to find the others.</span>}
        </section>
      </div>
    </>
  );
}

function RecordTypesTab({ info }: { info: ObjectInfo }) {
  const { t } = useUi();
  const copy = useCopy();
  const types = info.recordTypeInfos ?? [];
  const th: CSSProperties = { padding: '0 10px', height: 30, background: solid(t.dlgFootSticky), borderBottom: `1px solid ${t.divider}`, textAlign: 'left', fontSize: 12, fontWeight: 500, color: t.text2, whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '7px 10px', borderBottom: `1px solid ${t.divider}`, verticalAlign: 'middle', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
  const code: CSSProperties = { fontFamily: t.mono, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' };
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '14px 18px 18px' }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 560, tableLayout: 'fixed', fontSize: 12.5, borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
        <colgroup>
          <col style={{ width: '30%' }} />
          <col style={{ width: '28%' }} />
          <col style={{ width: '27%' }} />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th style={th}>Name</th>
            <th style={th}>API name</th>
            <th style={th}>Record type ID</th>
            <th style={th}>
              <span style={srOnly}>Status</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {types.map((r) => (
            <tr key={r.developerName} className="od-row" style={{ opacity: r.active ? 1 : 0.65 }}>
              <td style={{ ...td, fontWeight: 600 }} title={r.name}>
                {r.name}
              </td>
              <td style={{ ...td, padding: '3px 4px 3px 10px' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                  <code style={code} title={r.developerName}>
                    {r.developerName}
                  </code>
                  <CopyButton onClick={() => copy(r.developerName, r.developerName)} label={`Copy ${r.developerName}`} />
                </span>
              </td>
              <td style={{ ...td, padding: '3px 4px 3px 10px' }}>
                {r.recordTypeId ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                    <code style={code}>{r.recordTypeId}</code>
                    <CopyButton onClick={() => copy(r.recordTypeId ?? '', `the ID of ${r.name}`)} label={`Copy the ID of ${r.name}`} />
                  </span>
                ) : (
                  <span style={{ color: t.text2 }}>–</span>
                )}
              </td>
              <td style={td}>
                <span style={{ display: 'flex', gap: 4 }}>
                  {!r.active && <Badge tone="gray" style={{ height: 18, padding: '0 6px', fontSize: 11, fontWeight: 600 }}>Inactive</Badge>}
                  {r.defaultRecordTypeMapping && (
                    <Badge tone="slate" title="New records get this one unless you choose another" style={{ height: 18, padding: '0 6px', fontSize: 11, fontWeight: 600 }}>
                      Your default
                    </Badge>
                  )}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
