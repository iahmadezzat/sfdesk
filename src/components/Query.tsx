// The Query page: pick an object and fields, or type SOQL, and run it on the
// active connection with `sf data query`. The Tooling API switch changes the
// object list, the field list and the query together.

import { ChevronLeft, Copy, Download, History, Info, Search, Table2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatSoql } from '../lib/format';
import { plural, relTime } from '../lib/orgs';
import { deletable, pickedIds, rowId, withoutIds } from '../lib/records';
import { idColumns, objectAt } from '../lib/record-view';
import { matchingIndexes } from '../lib/table-search';
import {
  addRecent,
  flattenRecords,
  isApiName,
  oneLine,
  parseSelect,
  selectedFields,
  soqlProblem,
  sortFields,
  starterFields,
  starterQuery,
  toggleField,
  TOOLING_OBJECTS,
  withFields,
  type Cell,
  type ObjectInfo,
  type QueryResult,
  type RecentQuery,
} from '../lib/soql';
import { completeSoql, opensSuggestions, type DescribeLookup } from '../lib/soql-complete';
import { autoFix, lintSoql } from '../lib/soql-lint';
import { errorText, isSfError, type Org } from '../lib/types';
import type { Snippet } from '../lib/snippets';
import { useRequest, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { CodeEditor } from './CodeEditor';
import { SavedButton, type SavedHandle } from './Snippets';
import { DeleteRecordsDialog, SelectionBar } from './DeleteRecords';
import { openInSalesforce, PANEL_WIDTH, RecordViewer, useRoomFor, type Viewing } from './RecordViewer';
import { DataTable, ErrorAlert, MenuButton, NoConnection, NoMatches, PageShell, Placeholder, ResultSearch, RunButton, ShowSaved, SignInAgain, Working, copyItems, matchText, needsSignIn, rowsText, saveItems, seconds, useFindShortcut, useTableExport, useTableView, type MenuGroup, type MenuItem, type TableFormat, type TableSort } from './Page';
import { PopHeader, Popover, SecondaryButton, Spinner, srOnly } from './ui';

const STORE_KEY = 'sfdesk.query';
/** Rows drawn in the table. Copy, Save and Select all always cover every row (every matching row while searching). */
const SHOW_ROWS = 500;
/** Objects drawn in the list before typing narrows it down. */
const SHOW_OBJECTS = 400;
/** The page width the record viewer fits beside: the object list, room for results, and the viewer. */
const VIEWER_ROOM = 248 + 480 + PANEL_WIDTH;

interface Saved {
  text: string;
  tooling: boolean;
  allRows: boolean;
  recent: RecentQuery[];
}

const FIRST_QUERY = 'SELECT Id, Name\nFROM Account\nLIMIT 100';

function loadSaved(): Saved {
  const fallback: Saved = { text: FIRST_QUERY, tooling: false, allRows: false, recent: [] };
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<Saved> | null;
    if (!v || typeof v !== 'object') return fallback;
    return {
      text: typeof v.text === 'string' ? v.text : fallback.text,
      tooling: v.tooling === true,
      allRows: v.allRows === true,
      recent: Array.isArray(v.recent) ? v.recent.filter((r) => r && typeof r.query === 'string').slice(0, 20) : [],
    };
  } catch {
    return fallback;
  }
}

/** The query, its switches and recent queries, remembered on this computer. */
function useSaved(): [Saved, (patch: Partial<Saved>) => void] {
  const [saved, setSaved] = useState<Saved>(loadSaved);
  const update = (patch: Partial<Saved>) =>
    setSaved((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(next));
      } catch {
        /* storage can be unavailable */
      }
      return next;
    });
  return [saved, update];
}

interface Result {
  /** Which run this is, so a delete that ends after a new run leaves the new results alone. */
  run: number;
  columns: string[];
  rows: Cell[][];
  /** The records as sf returned them, one per row, for JSON. */
  records: Record<string, unknown>[];
  totalSize: number;
  fetched: number;
  ms: number;
  org: string;
  /** The connection the query ran on. Deleting goes there, whatever is active now. */
  username: string;
  object: string | null;
  query: string;
  tooling: boolean;
  /** Records deleted from these results so far. */
  deleted: number;
}

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: string };

const lower = (s: string) => s.toLowerCase();

export function QueryView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, seg } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [saved, save] = useSaved();
  const { text, tooling, allRows } = saved;

  const [objects, setObjects] = useState<Record<string, Load<string[]>>>({});
  const [describes, setDescribes] = useState<Record<string, Load<ObjectInfo>>>({});
  const [picked, setPicked] = useState<string | null>(null);
  const [objSearch, setObjSearch] = useState('');
  const [fieldSearch, setFieldSearch] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signInFix, setSignInFix] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [savedFile, setSavedFile] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<TableSort>(null);
  const [search, setSearch] = useState('');
  /** The query Run last stopped on because of problems. Run again runs it anyway. */
  const [held, setHeld] = useState<string | null>(null);
  const table = useTableExport(setSavedFile);
  const runId = useRef(0);
  /** The query sfDesk wrote when an object was picked; it gets the name field once the fields load. */
  const autoText = useRef<string | null>(null);
  const editor = useRef<HTMLTextAreaElement | null>(null);
  /** The saved query the editor's text came from, and the Saved menu, for ⌘S. */
  const [origin, setOrigin] = useState<string | null>(null);
  const savedMenu = useRef<SavedHandle | null>(null);

  const loadSnippet = (sn: Snippet) => {
    save({ text: sn.text, tooling: sn.tooling });
    autoText.current = null;
    setOrigin(sn.id);
    setError(null);
    setTimeout(() => editor.current?.focus(), 0);
  };
  // Saved queries opened from the command palette.
  useRequest('query', (r) => {
    if (r.what === 'snippet') loadSnippet(r.snippet);
  });

  // The record viewer, opened from an id in the results. It reads and saves on the results' connection.
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const viewSeq = useRef(0);
  const body = useRef<HTMLDivElement | null>(null);
  const viewOrg = viewing ? (s.orgs.find((o) => o.username === viewing.username) ?? null) : null;
  const viewBeside = useRoomFor(body, VIEWER_ROOM, !!viewOrg);
  useEffect(() => setViewing(null), [active?.username]);

  const descKey =(o: Org, name: string, tool: boolean) => `${o.username}|${tool ? 't' : 'd'}|${lower(name)}`;

  // The data object list comes from sf; Tooling objects are a fixed list.
  const objectsLoad: Load<string[]> | undefined = tooling ? { state: 'ready', value: [...TOOLING_OBJECTS] } : active ? objects[active.username] : undefined;
  const loadObjects = (o: Org) => {
    setObjects((p) => ({ ...p, [o.username]: { state: 'loading' } }));
    act
      .listObjects(o)
      .then((list) => setObjects((p) => ({ ...p, [o.username]: { state: 'ready', value: [...list].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })) } })))
      .catch((e) => setObjects((p) => ({ ...p, [o.username]: { state: 'error', error: errorText(e) } })));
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
      .then((info) => {
        setDescribes((p) => ({ ...p, [key]: { state: 'ready', value: info } }));
        // Still the query written on pick? Give it the object's name field too.
        if (autoText.current !== null && lower(parseSelect(autoText.current)?.object ?? '') === lower(name)) {
          const better = starterQuery(info.name, starterFields(info));
          save({ text: better });
          autoText.current = better;
        }
      })
      .catch((e) => setDescribes((p) => ({ ...p, [key]: { state: 'error', error: errorText(e) } })));
  };

  const pickedLoad = active && picked ? describes[descKey(active, picked, tooling)] : undefined;
  useEffect(() => {
    if (visible && active && picked && !describes[descKey(active, picked, tooling)]) describe(active, picked, tooling);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, active?.username, picked, tooling]);

  // Switching connection or API goes back to the object list.
  useEffect(() => {
    setPicked(null);
    setObjSearch('');
  }, [active?.username, tooling]);

  // Results belong to the connection they came from: another active connection clears
  // them, with their selection and search. The query stays.
  const resultsFor = useRef(active?.username);
  useEffect(() => {
    if (resultsFor.current === active?.username) return;
    resultsFor.current = active?.username;
    if (running) {
      runId.current++;
      setRunning(false);
      act.cancelQuery();
    }
    setResult(null);
    setError(null);
    setSignInFix(false);
    setChecked(new Set());
    setSort(null);
    setSearch('');
    setSavedFile(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.username]);

  // When the FROM object in the editor changes to another listed object, the field list follows it.
  const fromObject = parseSelect(text)?.object ?? null;
  const names = objectsLoad?.state === 'ready' ? objectsLoad.value : [];
  useEffect(() => {
    if (!picked || !fromObject || lower(fromObject) === lower(picked)) return;
    const known = names.find((n) => lower(n) === lower(fromObject));
    if (known) {
      const id = setTimeout(() => setPicked(known), 400);
      return () => clearTimeout(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromObject]);

  const pickObject = (name: string) => {
    if (!active) return;
    setPicked(name);
    setFieldSearch('');
    const cached = describes[descKey(active, name, tooling)];
    const q = starterQuery(name, cached?.state === 'ready' ? starterFields(cached.value) : ['Id']);
    autoText.current = cached?.state === 'ready' ? null : q;
    save({ text: q });
    setOrigin(null);
    setError(null);
  };

  const setText = (v: string) => {
    autoText.current = null;
    save({ text: v });
  };

  // Autocomplete and the live check read the same object descriptions as the field list.
  const lookup: DescribeLookup = (name) => {
    const d = active ? describes[descKey(active, name, tooling)] : undefined;
    if (!d) return undefined;
    return d.state === 'ready' ? d.value : d.state;
  };
  const lintWith = { describe: lookup, objects: !tooling && objectsLoad?.state === 'ready' ? names : null };
  const lint = lintSoql(text, lintWith);
  // Describe the objects the query names, so its fields can be checked.
  const lintNeed = lint.need.join('|');
  useEffect(() => {
    if (!visible || !active || !lintNeed || (!tooling && objectsLoad?.state !== 'ready')) return;
    for (const n of lintNeed.split('|')) {
      if (!describes[descKey(active, n, tooling)] && (tooling ? isApiName(n) : names.some((x) => lower(x) === lower(n)))) describe(active, n, tooling);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, lintNeed, active?.username, tooling, objectsLoad?.state]);
  // A query handed over from another page, like "Query this object" in Schema: fill it in, don't run it.
  useEffect(() => {
    const r = s.queryRequest;
    if (!r) return;
    act.set({ queryRequest: null });
    autoText.current = null;
    save({ text: r.text, tooling: r.tooling });
    setError(null);
    editor.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.queryRequest]);

  const run = async () => {
    if (!active || running) return;
    const problem = soqlProblem(text);
    if (problem) {
      setError(problem);
      setResult(null);
      return;
    }
    // Fields read twice and a semicolon at the end are fixed without asking. Other problems
    // stop the run once, so they can be fixed; Run again runs the query as it is.
    const fixedUp = autoFix(text, lint.problems);
    const query = fixedUp.text;
    if (fixedUp.note) {
      setText(query);
      act.toast(fixedUp.note);
    }
    const errors = (fixedUp.note ? lintSoql(query, lintWith) : lint).problems.filter((p) => p.severity === 'error');
    if (errors.length && held !== query) {
      setHeld(query);
      return;
    }
    setHeld(null);
    const id = ++runId.current;
    const rows = tooling ? false : allRows;
    setRunning(true);
    setError(null);
    setSignInFix(false);
    try {
      const r = await act.runQuery(active, query, tooling, rows);
      if (id !== runId.current) return;
      const res = (r.result ?? {}) as Partial<QueryResult>;
      const records = Array.isArray(res.records) ? res.records : [];
      const { columns, rows: cells } = flattenRecords(records);
      const totalSize = typeof res.totalSize === 'number' ? res.totalSize : records.length;
      setResult({ run: id, columns, rows: cells, records, totalSize, fetched: records.length, ms: r.ms, org: active.name, username: active.username, object: parseSelect(query)?.object ?? null, query, tooling, deleted: 0 });
      setChecked(new Set());
      setSort(null);
      setSearch('');
      setSavedFile(null);
      // The query worked, so a failed object list (say, before signing in again) can load now.
      if (!tooling && objects[active.username]?.state === 'error') loadObjects(active);
      save({ recent: addRecent(saved.recent, { query, tooling, allRows: rows, at: Date.now(), rows: totalSize }) });
    } catch (e) {
      if (id !== runId.current) return;
      if (!(isSfError(e) && e.kind === 'cancelled')) {
        setError(errorText(e));
        setSignInFix(needsSignIn(e));
        setResult(null);
      }
    } finally {
      if (id === runId.current) setRunning(false);
    }
  };

  const stop = () => {
    runId.current++;
    setRunning(false);
    act.cancelQuery();
  };

  const apiSwitch = (
    <div role="group" aria-label="API" style={{ display: 'flex', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
      {[
        { on: !tooling, label: 'Data', title: 'Records, like accounts and contacts' },
        { on: tooling, label: 'Tooling API', title: 'Metadata, like Apex classes, flows and fields' },
      ].map((b, i) => (
        <button
          key={b.label}
          type="button"
          aria-pressed={b.on}
          title={b.title}
          onClick={() => save({ tooling: i === 1 })}
          style={{ height: 28, padding: '0 12px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(b.on) }}
        >
          {b.label}
        </button>
      ))}
    </div>
  );

  if (!active) {
    return (
      <PageShell visible={visible} title="Query" org={null}>
        <NoConnection Icon={Table2} what="query" />
      </PageShell>
    );
  }

  const completeAt = (q: string, caret: number) => completeSoql(q, caret, { objects: names, describe: lookup });
  const fetchFields = (list: string[]) => {
    for (const n of list) {
      if (describes[descKey(active, n, tooling)]) continue;
      // Only names Salesforce knows, so a half-typed name doesn't run a failing command.
      const known = tooling ? isApiName(n) : objectsLoad?.state !== 'ready' || names.some((x) => lower(x) === lower(n));
      if (known) describe(active, n, tooling);
    }
  };

  const chosen = picked ? selectedFields(text, picked) : new Set<string>();
  const setFields = (fields: string[]) => {
    if (!picked) return;
    const p = parseSelect(text);
    setText(p && lower(p.object) === lower(picked) ? withFields(text, fields.length ? fields : ['Id']) : starterQuery(picked, fields.length ? fields : ['Id']));
  };

  return (
    <PageShell visible={visible} title="Query" org={active} right={apiSwitch} inset={viewOrg && viewBeside ? PANEL_WIDTH : 0}>
      <div ref={body} style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', borderTop: `1px solid ${t.divider}` }}>
        <aside aria-label={tooling ? 'Tooling API objects' : 'Objects'} style={{ flex: '0 0 248px', width: 248, minHeight: 0, display: 'flex', flexDirection: 'column', borderRight: `1px solid ${t.divider}` }}>
          {picked ? (
            <FieldPane
              object={picked}
              load={pickedLoad}
              chosen={chosen}
              search={fieldSearch}
              setSearch={setFieldSearch}
              onBack={() => setPicked(null)}
              onRetry={() => describe(active, picked, tooling)}
              onToggle={(name) => setText(toggleField(text, picked, name))}
              onSetAll={(names, on) => {
                const p = parseSelect(text);
                const current = p && lower(p.object) === lower(picked) ? p.fields : [];
                const set = new Set(names.map(lower));
                setFields(on ? [...current, ...names.filter((n) => !chosen.has(lower(n)))] : current.filter((f) => !set.has(lower(f))));
              }}
            />
          ) : (
            <ObjectPane load={objectsLoad} tooling={tooling} search={objSearch} setSearch={setObjSearch} current={fromObject} onPick={pickObject} onRetry={() => loadObjects(active)} />
          )}
        </aside>

        <div style={{ flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '14px 18px 0' }}>
            <CodeEditor
              format={(q) => formatSoql(q)}
              copyWhat="query"
              id="soql"
              lang="soql"
              label="SOQL query"
              editorRef={editor}
              value={text}
              onChange={setText}
              onRun={run}
              height={128}
              placeholder="SELECT Id, Name FROM Account LIMIT 100"
              complete={completeAt}
              onNeed={fetchFields}
              opensOn={opensSuggestions}
              problems={held === text ? lint.problems : lint.problems.filter((p) => !p.incomplete)}
              problemsNote={held === text ? `Fix ${lint.problems.filter((p) => p.severity === 'error').length === 1 ? 'this' : 'these'} first, or press Run again to run the query as it is.` : undefined}
              onSave={() => savedMenu.current?.save()}
              toolbar={
                <>
                  <RunButton running={running} onRun={run} onStop={stop} />
                  {tooling ? (
                    <span className="od-bar-note od-bar-hide" style={{ fontSize: 12.5, color: t.text2 }}>Tooling API: metadata like Apex classes, flows and fields</span>
                  ) : (
                    <label className="od-bar-note" title="Include deleted and archived records" style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: t.text }}>
                      <input type="checkbox" checked={allRows} onChange={() => save({ allRows: !allRows })} style={{ flex: '0 0 auto', width: 14, height: 14, margin: 0, accentColor: t.accent }} />
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>Include deleted and archived records</span>
                    </label>
                  )}
                  <span style={{ flex: 1 }} />
                  <SavedButton visible={visible} kind="soql" text={text} tooling={tooling} origin={origin} onOrigin={setOrigin} onLoad={loadSnippet} handle={savedMenu} />
                  <RecentButton
                    recent={saved.recent}
                    onPick={(r) => {
                      save({ text: r.query, tooling: r.tooling, allRows: r.allRows });
                      autoText.current = null;
                      setOrigin(null);
                      act.set({ pop: null });
                      editor.current?.focus();
                    }}
                    onClear={() => {
                      save({ recent: [] });
                      act.set({ pop: null });
                    }}
                  />
                </>
              }
            />
          </div>

          <Results
            visible={visible}
            result={result}
            running={running}
            error={error}
            org={active}
            signIn={signInFix && active.kind !== 'scratch'}
            savedFile={savedFile}
            onCopy={(as, rows, records, what) => result && table.copy(as, result.columns, rows, what, records)}
            onSave={(as, rows, records) => result && table.save(as, result.object, result.columns, rows, records)}
            search={search}
            setSearch={setSearch}
            picked={checked}
            setPicked={setChecked}
            sort={sort}
            setSort={setSort}
            onDeleted={(run, idCol, gone) => {
              if (!gone.length) return;
              const set = new Set(gone);
              setResult((p) => {
                if (!p || p.run !== run) return p;
                const left = withoutIds(p.rows, p.records, idCol, set);
                const n = p.rows.length - left.rows.length;
                return { ...p, ...left, totalSize: Math.max(0, p.totalSize - n), fetched: Math.max(0, p.fetched - n), deleted: p.deleted + n };
              });
              setChecked((prev) => new Set([...prev].filter((x) => !set.has(x))));
            }}
            viewingId={viewOrg ? (viewing?.id ?? null) : null}
            onView={(v) => setViewing({ ...v, seq: ++viewSeq.current })}
          />
        </div>
      </div>
      {viewing && viewOrg && <RecordViewer org={viewOrg} start={viewing} overlay={!viewBeside} onClose={() => setViewing(null)} />}
    </PageShell>
  );
}

function PaneSearch({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder: string; label: string }) {
  const { t } = useUi();
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, height: 30, margin: '0 12px 8px', padding: '0 10px', boxSizing: 'border-box', borderRadius: t.searchRadius, background: t.fieldBg, border: t.fieldBorder, boxShadow: t.fieldUnderline, color: t.text2 }}>
      <Search size={13} strokeWidth={2} aria-hidden />
      <span style={srOnly}>{label}</span>
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        style={{ flex: 1, minWidth: 0, height: 26, padding: 0, border: 0, background: 'transparent', color: t.text, fontSize: 12.5, outline: 'none' }}
      />
    </label>
  );
}

function PaneNote({ children, tone }: { children: ReactNode; tone?: 'error' }) {
  const { t } = useUi();
  return <div style={{ padding: '10px 16px', fontSize: 12.5, lineHeight: 1.45, color: tone === 'error' ? t.danger : t.text2, overflowWrap: 'anywhere' }}>{children}</div>;
}

function ObjectPane({ load, tooling, search, setSearch, current, onPick, onRetry }: { load: Load<string[]> | undefined; tooling: boolean; search: string; setSearch: (v: string) => void; current: string | null; onPick: (name: string) => void; onRetry: () => void }) {
  const { t } = useUi();
  const list = load?.state === 'ready' ? load.value : [];
  const q = search.trim();
  const shown = q ? list.filter((n) => lower(n).includes(lower(q))) : list;
  const exact = list.some((n) => lower(n) === lower(q));
  return (
    <>
      <div style={{ padding: '12px 16px 8px', display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <strong style={{ fontSize: 12.5 }}>{tooling ? 'Tooling API objects' : 'Objects'}</strong>
        {load?.state === 'ready' && <span style={{ fontSize: 11.5, color: t.text2 }}>{q ? `${shown.length} of ${list.length}` : list.length}</span>}
      </div>
      <PaneSearch value={search} onChange={setSearch} placeholder={tooling ? 'Search or type a name' : `Search ${list.length || ''} objects`.replace('  ', ' ')} label="Search objects" />
      <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '0 8px 10px' }}>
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
            <PaneNote tone="error">{load.error}</PaneNote>
            <div style={{ padding: '0 16px' }}>
              <SecondaryButton onClick={onRetry} style={{ height: 28, fontSize: 12.5 }}>
                Try again
              </SecondaryButton>
            </div>
          </>
        )}
        {load?.state === 'ready' && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {q && !exact && isApiName(q) && (
              <li>
                <ObjectRow name={q} label={`Use “${q}”`} onPick={onPick} />
              </li>
            )}
            {shown.slice(0, SHOW_OBJECTS).map((n) => (
              <li key={n}>
                <ObjectRow name={n} on={!!current && lower(current) === lower(n)} onPick={onPick} />
              </li>
            ))}
          </ul>
        )}
        {load?.state === 'ready' && !shown.length && !isApiName(q) && <PaneNote>No objects match “{q}”.</PaneNote>}
        {load?.state === 'ready' && shown.length > SHOW_OBJECTS && <PaneNote>Type to find the other {(shown.length - SHOW_OBJECTS).toLocaleString()} objects.</PaneNote>}
        {tooling && load?.state === 'ready' && !q && <PaneNote>These are the most used ones. Type the name of any other Tooling API object to use it.</PaneNote>}
      </div>
    </>
  );
}

function ObjectRow({ name, label, on, onPick }: { name: string; label?: string; on?: boolean; onPick: (n: string) => void }) {
  const { t, selBg } = useUi();
  return (
    <button
      type="button"
      className={on ? undefined : 'od-act'}
      onClick={() => onPick(name)}
      aria-current={on || undefined}
      title={name}
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        height: 28,
        padding: '0 8px',
        border: 0,
        borderRadius: t.navRadius,
        background: on ? selBg : 'transparent',
        color: label ? t.accentText : t.text,
        fontSize: 13,
        fontWeight: on || label ? 600 : 400,
        textAlign: 'left',
      }}
    >
      <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label ?? name}</span>
      {!label && name.endsWith('__c') && <span style={{ flex: '0 0 auto', fontSize: 10.5, color: t.text2 }}>custom</span>}
    </button>
  );
}

function FieldPane({
  object,
  load,
  chosen,
  search,
  setSearch,
  onBack,
  onRetry,
  onToggle,
  onSetAll,
}: {
  object: string;
  load: Load<ObjectInfo> | undefined;
  chosen: Set<string>;
  search: string;
  setSearch: (v: string) => void;
  onBack: () => void;
  onRetry: () => void;
  onToggle: (name: string) => void;
  onSetAll: (names: string[], on: boolean) => void;
}) {
  const { t } = useUi();
  const info = load?.state === 'ready' ? load.value : null;
  const fields = useMemo(() => (info ? sortFields(info.fields) : []), [info]);
  const q = lower(search.trim());
  const shown = q ? fields.filter((f) => lower(f.name).includes(q) || lower(f.label ?? '').includes(q)) : fields;
  const onCount = shown.filter((f) => chosen.has(lower(f.name))).length;
  const all = shown.length > 0 && onCount === shown.length;
  const some = onCount > 0 && !all;
  const allBox = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (allBox.current) allBox.current.indeterminate = some;
  }, [some]);

  return (
    <>
      <div style={{ padding: '8px 8px 6px', display: 'flex', alignItems: 'center', gap: 4 }}>
        <button type="button" className="od-act" onClick={onBack} aria-label="Back to all objects" title="All objects" style={{ flex: '0 0 auto', width: 28, height: 28, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: t.navRadius, background: 'transparent', color: t.text2 }}>
          <ChevronLeft size={16} strokeWidth={2.2} aria-hidden />
        </button>
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <strong style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={info?.name ?? object}>
            {info?.name ?? object}
          </strong>
          {info && <span style={{ fontSize: 11.5, color: t.text2 }}>{plural(fields.length, 'field', 'fields')}</span>}
        </span>
      </div>
      {info && <PaneSearch value={search} onChange={setSearch} placeholder={`Search ${fields.length} fields`} label="Search fields" />}
      <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '0 8px 10px' }}>
        {(!load || load.state === 'loading') && (
          <PaneNote>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Spinner size={12} />
              Loading fields…
            </span>
          </PaneNote>
        )}
        {load?.state === 'error' && (
          <>
            <PaneNote tone="error">{load.error}</PaneNote>
            <div style={{ padding: '0 16px' }}>
              <SecondaryButton onClick={onRetry} style={{ height: 28, fontSize: 12.5 }}>
                Try again
              </SecondaryButton>
            </div>
          </>
        )}
        {info && shown.length > 0 && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 9, height: 28, padding: '0 8px', fontSize: 12.5, color: t.text2 }}>
            <input ref={allBox} type="checkbox" checked={all} onChange={() => onSetAll(shown.map((f) => f.name), !all)} style={{ width: 14, height: 14, margin: 0, accentColor: t.accent }} />
            {q ? `All ${shown.length} shown` : 'All fields'}
          </label>
        )}
        {shown.map((f) => {
          const on = chosen.has(lower(f.name));
          const ref = f.referenceTo?.length ? f.referenceTo.join(', ') : null;
          return (
            <label
              key={f.name}
              className="od-act"
              title={`${f.label} (${f.type}${ref ? ` to ${ref}` : ''})`}
              style={{ display: 'flex', alignItems: 'center', gap: 9, minHeight: 28, padding: '0 8px', borderRadius: t.navRadius, fontSize: 13 }}
            >
              <input type="checkbox" checked={on} onChange={() => onToggle(f.name)} style={{ flex: '0 0 auto', width: 14, height: 14, margin: 0, accentColor: t.accent }} />
              <span style={{ flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: on ? 600 : 400 }}>{f.name}</span>
              <span style={{ flex: '0 1 auto', minWidth: 0, maxWidth: '45%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 11, color: t.text2 }}>{ref ? `→ ${ref}` : f.type}</span>
            </label>
          );
        })}
        {info && !shown.length && <PaneNote>No fields match “{search.trim()}”.</PaneNote>}
      </div>
    </>
  );
}

function RecentButton({ recent, onPick, onClear }: { recent: RecentQuery[]; onPick: (r: RecentQuery) => void; onClear: () => void }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const open = s.pop === 'recent';
  if (!recent.length) return null;
  return (
    <span style={{ position: 'relative' }}>
      <button
        type="button"
        className="od-act"
        onClick={() => act.set({ pop: open ? null : 'recent' })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Recent queries"
        title="Recent queries"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 10px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text, fontSize: 12.5 }}
      >
        <History size={14} strokeWidth={2} aria-hidden />
        <span className="od-bar-label">Recent</span>
      </button>
      {open && (
        <Popover label="Recent queries" style={{ right: 0, top: 34, width: 420, maxWidth: 'min(420px, 60vw)', maxHeight: 380, overflow: 'auto', gap: 8, padding: 12 }}>
          <PopHeader title="Recent queries" onClose={() => act.set({ pop: null })} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, margin: '0 -4px' }}>
            {recent.map((r) => (
              <button
                key={`${r.at}-${r.query}`}
                type="button"
                className="od-act"
                onClick={() => onPick(r)}
                style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 2, padding: '7px 8px', border: 0, borderRadius: t.fieldRadius, background: 'transparent', color: t.text, textAlign: 'left' }}
              >
                <code style={{ fontFamily: t.mono, fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'none' }}>{oneLine(r.query)}</code>
                <span style={{ fontSize: 11.5, color: t.text2 }}>
                  {[r.tooling ? 'Tooling API' : null, r.allRows ? 'with deleted' : null, r.rows === null ? null : rowsText(r.rows), relTime(r.at, Date.now()).toLowerCase()].filter(Boolean).join(' · ')}
                </span>
              </button>
            ))}
          </div>
          <div>
            <SecondaryButton onClick={onClear} style={{ height: 28, fontSize: 12.5 }}>
              Clear recent queries
            </SecondaryButton>
          </div>
        </Popover>
      )}
    </span>
  );
}

const NO_ROWS: Cell[][] = [];

function Results({
  visible,
  result,
  running,
  error,
  org,
  signIn,
  savedFile,
  onCopy,
  onSave,
  search,
  setSearch,
  picked,
  setPicked,
  sort,
  setSort,
  onDeleted,
  viewingId,
  onView,
}: {
  visible: boolean;
  result: Result | null;
  running: boolean;
  error: string | null;
  org: Org;
  signIn: boolean;
  savedFile: string | null;
  onCopy: (as: TableFormat, rows: Cell[][], records: Record<string, unknown>[], what: string) => void;
  onSave: (as: TableFormat, rows: Cell[][], records: Record<string, unknown>[]) => void;
  search: string;
  setSearch: (v: string) => void;
  picked: Set<string>;
  setPicked: (next: Set<string>) => void;
  sort: TableSort;
  setSort: (next: TableSort) => void;
  onDeleted: (run: number, idCol: number, ids: string[]) => void;
  /** The record the viewer shows. */
  viewingId: string | null;
  onView: (v: Omit<Viewing, 'seq'>) => void;
}) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const [deleting, setDeleting] = useState<{ run: number; ids: string[]; hidden: number; unmatched: number; unfetched: number } | null>(null);
  const searchBox = useRef<HTMLInputElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const count = result ? (result.columns.length ? result.rows.length : result.totalSize) : 0;
  const hasTable = !!result && result.columns.length > 0 && result.rows.length > 0;
  const view = useTableView(result?.rows ?? NO_ROWS, sort, search);
  const searching = hasTable && view.searching;
  const found = view.matching.length;
  useFindShortcut(visible && hasTable && !running, searchBox);
  // A new search starts at the top of the table.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [view.terms]);

  // Deleting goes to the connection the results came from, and only for records of one Data API object.
  const from = result ? (s.orgs.find((o) => o.username === result.username) ?? null) : null;
  const can = useMemo(() => (result ? deletable(result) : null), [result]);
  const idCol = can?.ok && from ? can.idCol : -1;
  // The ids in the rows the search finds (every row when not searching): what Select all picks.
  const allIds = useMemo(() => (idCol >= 0 ? [...new Set(view.matching.map((r) => rowId(r, idCol)).filter((x): x is string => x !== null))] : []), [view.matching, idCol]);
  // The rows the table draws, in its order, so the bar can say how many picked rows it doesn't show.
  const drawn = useMemo(() => (idCol < 0 ? new Set<string>() : new Set(view.shown.slice(0, SHOW_ROWS).map((r) => rowId(r, idCol)).filter((x): x is string => x !== null))), [view.shown, idCol]);
  // Every picked record still in the results, found by the search or not: the selection is what Delete deletes.
  const ids = useMemo(() => (result && idCol >= 0 ? pickedIds(result.rows, idCol, picked) : []), [result, idCol, picked]);
  const inSearch = useMemo(() => new Set(allIds), [allIds]);
  const unmatched = searching ? ids.filter((id) => !inSearch.has(id)).length : 0;
  const hidden = ids.filter((id) => !drawn.has(id)).length;
  const allDrawn = drawn.size > 0 && [...drawn].every((id) => picked.has(id));
  const hint = can && !can.ok && result?.rows.length ? can.hint : null;
  // Record ids open the record viewer, on the connection the results came from.
  const idCols = useMemo(() => (result ? idColumns(result.columns, result.rows) : []), [result]);
  const idLinks =
    result && from && idCols.some(Boolean)
      ? {
          cols: idCols,
          open: viewingId,
          onOpen: (row: Cell[], col: number) => {
            // Rows are the result's own arrays, so the row's place finds its record, and the record its object.
            const at = result.rows.indexOf(row);
            onView({ id: String(row[col]), object: at >= 0 ? objectAt(result.records[at], result.columns[col]) : null, tooling: result.tooling, username: result.username });
          },
          onBrowser: (row: Cell[], col: number) => openInSalesforce(act, from, String(row[col])),
        }
      : undefined;

  const status = running ? (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <Spinner size={12} />
      Running on {org.name}…
    </span>
  ) : result && searching ? (
    <span>
      <strong style={{ color: t.text, fontWeight: 600 }}>{matchText(found, result.rows.length)}</strong>
      {found > SHOW_ROWS && ` · showing the first ${SHOW_ROWS}. Copy or save to get all of them.`}
    </span>
  ) : result ? (
    <span>
      <strong style={{ color: t.text, fontWeight: 600 }}>{rowsText(count)}</strong> from {result.org} · {seconds(result.ms)}
      {result.deleted > 0 && ` · ${result.deleted.toLocaleString()} deleted`}
      {result.columns.length > 0 && result.rows.length > SHOW_ROWS && ` · showing the first ${SHOW_ROWS}. Copy or save to get all of them.`}
      {result.totalSize > result.fetched && result.fetched > 0 && ` · Salesforce found ${result.totalSize.toLocaleString()}; sf fetched the first ${result.fetched.toLocaleString()}.`}
    </span>
  ) : null;

  // While searching, Copy and Save offer the matching rows first, and every row below them.
  const menu = (items: (scope: 'matching' | 'all') => MenuItem[]): MenuGroup[] | undefined =>
    searching && result
      ? [
          { label: rowsText(found, 'matching row', 'matching rows'), items: items('matching').map((it) => ({ ...it, disabled: !found })) },
          { label: `All ${rowsText(result.rows.length)}`, items: items('all') },
        ]
      : undefined;
  const scoped = (scope: 'matching' | 'all') => {
    if (!result) return { rows: NO_ROWS, records: [] as Record<string, unknown>[], what: '' };
    if (scope === 'all' || !searching) return { rows: result.rows, records: result.records, what: rowsText(result.rows.length) };
    // Records line up with rows one to one, so the matching positions pick their records too.
    return { rows: view.matching, records: matchingIndexes(result.rows, view.terms).map((i) => result.records[i]), what: rowsText(found, 'matching row', 'matching rows') };
  };
  const copyFor = (scope: 'matching' | 'all') =>
    copyItems((as) => {
      const x = scoped(scope);
      onCopy(as, x.rows, x.records, x.what);
    });
  const saveFor = (scope: 'matching' | 'all') =>
    saveItems((as) => {
      const x = scoped(scope);
      onSave(as, x.rows, x.records);
    });
  const clearSearch = () => {
    setSearch('');
    searchBox.current?.focus();
  };

  return (
    <section aria-label="Results" style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 18px 12px' }}>
      {running && <Working />}
      {(status || result) && (
        <div style={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px', minHeight: 28, fontSize: 12.5, color: t.text2 }}>
          <span role="status" style={{ flex: '1 1 240px', minWidth: 0 }}>
            {status}
          </span>
          {result && !running && hasTable && (
            <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              {hint && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginRight: 4, fontSize: 12, color: t.text2 }}>
                  <Info size={13} strokeWidth={2} aria-hidden />
                  {hint}
                </span>
              )}
              {savedFile && <ShowSaved />}
              <ResultSearch value={search} onChange={setSearch} rows={result.rows.length} inputRef={searchBox} />
              <MenuButton Icon={Copy} label="Copy" items={copyFor('all')} groups={menu(copyFor)} />
              <MenuButton Icon={Download} label="Save" items={saveFor('all')} groups={menu(saveFor)} />
            </span>
          )}
        </div>
      )}
      {error && !running && <ErrorAlert action={signIn ? <SignInAgain org={org} /> : undefined}>{error}</ErrorAlert>}
      {result && !running && can?.ok && ids.length > 0 && (
        <SelectionBar
          object={can.object}
          count={ids.length}
          hidden={hidden}
          unmatched={unmatched}
          searching={searching}
          allDrawn={allDrawn}
          total={allIds.length}
          onSelectAll={() => setPicked(new Set([...ids, ...allIds]))}
          onClear={() => setPicked(new Set())}
          onDelete={() => setDeleting({ run: result.run, ids, hidden, unmatched, unfetched: !searching && ids.length === allIds.length ? Math.max(0, result.totalSize - result.fetched) : 0 })}
        />
      )}

      {(result || !error || running) && (
        <div ref={scroller} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
          {!result ? (
            <Placeholder>{running ? (
                'Waiting for Salesforce…'
              ) : (
                <>
                  Pick an object on the left, or type a query, then press Run.
                  <br />
                  Suggestions show as you type, or press {mac ? 'Control-Space' : 'Ctrl+Space'}.
                </>
              )}</Placeholder>
          ) : !result.columns.length ? (
            result.totalSize > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, height: '100%', minHeight: 120 }}>
                <strong style={{ fontSize: 28, fontWeight: 700 }}>{result.totalSize.toLocaleString()}</strong>
                <span style={{ fontSize: 12.5, color: t.text2 }}>matching rows</span>
              </div>
            ) : (
              <Placeholder>No rows match this query.</Placeholder>
            )
          ) : !result.rows.length ? (
            <Placeholder>{result.deleted > 0 ? 'You deleted every record in these results.' : 'No rows match this query.'}</Placeholder>
          ) : searching && !view.shown.length ? (
            <NoMatches search={search} what="rows" onClear={clearSearch} />
          ) : (
            <DataTable columns={result.columns} rows={view.shown} max={SHOW_ROWS} sort={sort} onSort={setSort} marks={view.terms} pick={idCol >= 0 ? { keyOf: (r) => rowId(r, idCol), picked, onChange: setPicked } : undefined} ids={idLinks} />
          )}
        </div>
      )}
      {deleting && result && deleting.run === result.run && from && can?.ok && (
        <DeleteRecordsDialog
          org={from}
          object={can.object}
          ids={deleting.ids}
          columns={result.columns}
          rows={result.rows}
          idCol={can.idCol}
          hidden={deleting.hidden}
          unmatched={deleting.unmatched}
          unfetched={deleting.unfetched}
          onClose={() => setDeleting(null)}
          onDeleted={(gone) => onDeleted(deleting.run, can.idCol, gone)}
        />
      )}
    </section>
  );
}
