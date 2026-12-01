// The GraphQL page: write a query for the Salesforce GraphQL API (UI API) and
// run it on the active connection with `sf api request graphql`. Results show
// as a table of records or as the JSON response.

import { Copy, Download, FileCode } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatGraphql } from '../lib/format';
import { graphqlErrors, graphqlProblem, graphqlTables, jsonName, STARTER_GRAPHQL } from '../lib/graphql';
import { offsetOf } from '../lib/apex';
import { idColumns } from '../lib/record-view';
import type { Cell } from '../lib/soql';
import { isSfError } from '../lib/types';
import type { Snippet } from '../lib/snippets';
import { useRequest, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { CodeEditor } from './CodeEditor';
import { GraphqlIcon } from './icons';
import { SavedButton, type SavedHandle } from './Snippets';
import { openInSalesforce, PANEL_WIDTH, RecordViewer, useRoomFor, type Viewing } from './RecordViewer';
import { DataTable, ErrorAlert, MenuButton, NoConnection, NoMatches, PageShell, Placeholder, ResultSearch, RunButton, RunError, ShowSaved, ToolButton, Working, copyItems, matchText, rowsText, saveItems, seconds, useCopy, useFindShortcut, useRemembered, useTableExport, useTableView, type MenuGroup, type MenuItem, type TableSort } from './Page';
import { Spinner } from './ui';

const SHOW_ROWS = 500;
/** JSON longer than this shows in plain text, without colours. */
const COLOUR_LIMIT = 200_000;
/** JSON drawn on the page. Copy and Save always include all of it. */
const SHOW_JSON = 1_000_000;
const NO_ROWS: Cell[][] = [];

interface Saved {
  text: string;
  view: 'table' | 'json';
}

interface Response {
  status: number;
  body: unknown;
  ms: number;
  org: string;
  /** The connection it ran on. Records open from it there. */
  username: string;
}

/** The page width the record viewer fits beside: room for the results, and the viewer. */
const VIEWER_ROOM = 560 + PANEL_WIDTH;

export function GraphqlView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, seg } = useUi();
  const copy = useCopy();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [saved, save] = useRemembered<Saved>('sfdesk.graphql', (v) => {
    const r = (v ?? {}) as Partial<Saved>;
    return { text: typeof r.text === 'string' ? r.text : STARTER_GRAPHQL, view: r.view === 'json' ? 'json' : 'table' };
  });
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [res, setRes] = useState<Response | null>(null);
  const [tableIndex, setTableIndex] = useState(0);
  const [savedFile, setSavedFile] = useState<string | null>(null);
  const [sort, setSort] = useState<TableSort>(null);
  const [search, setSearch] = useState('');
  const tableExport = useTableExport(setSavedFile);
  const runId = useRef(0);
  const editor = useRef<HTMLTextAreaElement | null>(null);
  const searchBox = useRef<HTMLInputElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  /** The saved query the editor's text came from, and the Saved menu, for ⌘S. */
  const [origin, setOrigin] = useState<string | null>(null);
  const savedMenu = useRef<SavedHandle | null>(null);
  // The record viewer, opened from an id in the results.
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const viewSeq = useRef(0);
  const body = useRef<HTMLDivElement | null>(null);
  const viewOrg = viewing ? (s.orgs.find((o) => o.username === viewing.username) ?? null) : null;
  const viewBeside = useRoomFor(body, VIEWER_ROOM, !!viewOrg);
  useEffect(() => setViewing(null), [active?.username]);

  const loadSnippet = (sn: Snippet) => {
    save({ text: sn.text });
    setOrigin(sn.id);
    setProblem(null);
    setTimeout(() => editor.current?.focus(), 0);
  };
  // Saved queries opened from the command palette.
  useRequest('graphql', (r) => {
    if (r.what === 'snippet') loadSnippet(r.snippet);
  });

  const tables =useMemo(() => (res ? graphqlTables(res.body) : []), [res]);
  const errors = useMemo(() => (res ? graphqlErrors(res.body) : []), [res]);
  const json = useMemo(() => (res ? (typeof res.body === 'string' ? res.body : JSON.stringify(res.body, null, 2)) : ''), [res]);
  const table = tables[Math.min(tableIndex, tables.length - 1)] ?? null;
  const view = tables.length ? saved.view : 'json';
  const rows = useTableView(table?.rows ?? NO_ROWS, sort, search);
  const hasTable = view === 'table' && !!table && table.rows.length > 0;
  const searching = hasTable && rows.searching;
  const found = rows.matching.length;
  const idCols = useMemo(() => (table ? idColumns(table.columns, table.rows) : []), [table]);
  useFindShortcut(visible && hasTable && !running, searchBox);
  // A new search starts at the top of the table.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [rows.terms]);

  // The response belongs to the connection it came from: another active connection
  // clears it, with its search. The query stays.
  const responseFor = useRef(active?.username);
  useEffect(() => {
    if (responseFor.current === active?.username) return;
    responseFor.current = active?.username;
    if (running) {
      runId.current++;
      setRunning(false);
      act.cancelGraphql();
    }
    setRes(null);
    setError(null);
    setProblem(null);
    setTableIndex(0);
    setSort(null);
    setSearch('');
    setSavedFile(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.username]);

  if (!active) {
    return (
      <PageShell visible={visible} title="GraphQL" org={null}>
        <NoConnection Icon={GraphqlIcon} what="run GraphQL queries" />
      </PageShell>
    );
  }

  const run = async () => {
    if (running) return;
    const p = graphqlProblem(saved.text);
    setProblem(p);
    if (p) {
      setRes(null);
      setError(null);
      return;
    }
    const id = ++runId.current;
    setRunning(true);
    setError(null);
    try {
      const r = await act.runGraphql(active, saved.text);
      if (id !== runId.current) return;
      const out = (r.result ?? {}) as { statusCode?: number; body?: unknown };
      setRes({ status: out.statusCode ?? 200, body: out.body ?? null, ms: r.ms, org: active.name, username: active.username });
      setTableIndex(0);
      setSort(null);
      setSearch('');
      setSavedFile(null);
    } catch (e) {
      if (id !== runId.current) return;
      if (!(isSfError(e) && e.kind === 'cancelled')) {
        setError(e);
        setRes(null);
      }
    } finally {
      if (id === runId.current) setRunning(false);
    }
  };

  const stop = () => {
    runId.current++;
    setRunning(false);
    act.cancelGraphql();
  };

  const goTo = (line: number, column: number) => {
    const el = editor.current;
    if (!el) return;
    const at = offsetOf(saved.text, line, column);
    el.focus();
    el.setSelectionRange(at, at);
  };

  const records = tables.reduce((n, x) => n + x.rows.length, 0);
  const httpError = res && res.status >= 400;
  const errorLine = errors.find((e) => e.line !== null)?.line ?? null;
  // Record ids open the record viewer on the connection the response came from. The
  // table's name can be an alias, so the id's key prefix finds the object.
  const from = res ? (s.orgs.find((o) => o.username === res.username) ?? null) : null;
  const idLinks =
    res && from && idCols.some(Boolean)
      ? {
          cols: idCols,
          open: viewOrg ? (viewing?.id ?? null) : null,
          onOpen: (row: Cell[], col: number) => setViewing({ id: String(row[col]), object: null, tooling: false, username: res.username, seq: ++viewSeq.current }),
          onBrowser: (row: Cell[], col: number) => openInSalesforce(act, from, String(row[col])),
        }
      : undefined;

  // While searching, Copy and Save offer the matching records first, and every record below them.
  const scoped = (scope: 'matching' | 'all') => {
    const all = table?.rows ?? NO_ROWS;
    return scope === 'matching' && searching ? { rows: rows.matching, what: rowsText(found, 'matching record', 'matching records') } : { rows: all, what: rowsText(all.length, 'record', 'records') };
  };
  const copyFor = (scope: 'matching' | 'all') =>
    copyItems((as) => {
      if (!table) return;
      const x = scoped(scope);
      tableExport.copy(as, table.columns, x.rows, x.what);
    });
  const saveFor = (scope: 'matching' | 'all') =>
    saveItems((as) => {
      if (!table) return;
      tableExport.save(as, table.name.split('.').pop() ?? 'graphql', table.columns, scoped(scope).rows);
    });
  const menu = (items: (scope: 'matching' | 'all') => MenuItem[]): MenuGroup[] | undefined =>
    searching && table
      ? [
          { label: rowsText(found, 'matching record', 'matching records'), items: items('matching').map((it) => ({ ...it, disabled: !found })) },
          { label: `All ${rowsText(table.rows.length, 'record', 'records')}`, items: items('all') },
        ]
      : undefined;
  const clearSearch = () => {
    setSearch('');
    searchBox.current?.focus();
  };

  const status = running ? (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <Spinner size={12} />
      Running on {active.name}…
    </span>
  ) : res && table && searching ? (
    <span>
      <strong style={{ color: t.text, fontWeight: 600 }}>{matchText(found, table.rows.length, 'record', 'records')}</strong>
      {found > SHOW_ROWS && ` · showing the first ${SHOW_ROWS}. Copy or save to get all of them.`}
    </span>
  ) : res ? (
    <span>
      <strong style={{ color: t.text, fontWeight: 600 }}>{tables.length ? rowsText(records, 'record', 'records') : httpError ? `HTTP ${res.status}` : 'Response'}</strong> from {res.org} · {seconds(res.ms)}
      {table && table.totalCount !== null && table.totalCount > table.rows.length && ` · ${table.totalCount.toLocaleString()} in all. Raise first: (up to 2,000) to get more.`}
    </span>
  ) : null;

  return (
    <PageShell visible={visible} title="GraphQL" org={active} inset={viewOrg && viewBeside ? PANEL_WIDTH : 0}>
      <div ref={body} style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', borderTop: `1px solid ${t.divider}` }}>
        <div style={{ padding: '14px 18px 0' }}>
          <CodeEditor
            format={formatGraphql}
            copyWhat="query"
            id="graphql"
            lang="graphql"
            label="GraphQL query"
            editorRef={editor}
            value={saved.text}
            onChange={(v) => save({ text: v })}
            onRun={run}
            height={230}
            indent={2}
            lineNumbers
            noWrap
            markLine={errorLine}
            placeholder="query { uiapi { query { Account { edges { node { Id } } } } } }"
            onSave={() => savedMenu.current?.save()}
            toolbar={
              <>
                <RunButton running={running} onRun={run} onStop={stop} />
                <span className="od-bar-note od-bar-hide" style={{ fontSize: 12.5, color: t.text2 }}>Reads records with the UI API. Mutations don't run here.</span>
                <span style={{ flex: 1 }} />
                <SavedButton visible={visible} kind="graphql" text={saved.text} origin={origin} onOrigin={setOrigin} onLoad={loadSnippet} handle={savedMenu} />
                <button
                  type="button"
                  className="od-act"
                  onClick={() => {
                    save({ text: STARTER_GRAPHQL });
                    setOrigin(null);
                  }}
                  aria-label="Example query"
                  title="Put an example query in the editor"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 10px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text, fontSize: 12.5 }}
                >
                  <FileCode size={14} strokeWidth={2} aria-hidden />
                  <span className="od-bar-label">Example query</span>
                </button>
              </>
            }
          />
        </div>

        <section aria-label="Response" style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 18px 12px' }}>
          {running && <Working />}
          {(status || res) && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px', minHeight: 28, fontSize: 12.5, color: t.text2 }}>
              <span role="status" style={{ flex: '1 1 240px', minWidth: 0 }}>
                {status}
              </span>
              {res && !running && (
                <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {tables.length > 1 && view === 'table' && (
                    <select
                      aria-label="Records"
                      value={tableIndex}
                      onChange={(e) => {
                        setTableIndex(Number(e.target.value));
                        setSort(null);
                      }}
                      style={{ height: 28, padding: '0 8px', borderRadius: t.fieldRadius, border: t.fieldBorder, background: t.fieldBg, color: t.text, fontSize: 12.5 }}
                    >
                      {tables.map((x, i) => (
                        <option key={x.name + i} value={i}>
                          {x.name} ({x.rows.length})
                        </option>
                      ))}
                    </select>
                  )}
                  {tables.length > 0 && (
                    <div role="group" aria-label="Show as" style={{ display: 'flex', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
                      {(['table', 'json'] as const).map((v) => (
                        <button key={v} type="button" aria-pressed={view === v} onClick={() => save({ view: v })} style={{ height: 24, padding: '0 10px', border: 0, borderRadius: t.segItemRadius, fontSize: 12, ...seg(view === v) }}>
                          {v === 'table' ? 'Table' : 'JSON'}
                        </button>
                      ))}
                    </div>
                  )}
                  {savedFile && <ShowSaved />}
                  {view === 'table' && table ? (
                    <>
                      {hasTable && <ResultSearch value={search} onChange={setSearch} rows={table.rows.length} inputRef={searchBox} />}
                      <MenuButton Icon={Copy} label="Copy" items={copyFor('all')} groups={menu(copyFor)} />
                      <MenuButton Icon={Download} label="Save" items={saveFor('all')} groups={menu(saveFor)} />
                    </>
                  ) : (
                    <>
                      <ToolButton Icon={Copy} onClick={() => copy(json, 'the response')}>
                        Copy JSON
                      </ToolButton>
                      <ToolButton
                        Icon={Download}
                        onClick={async () => {
                          const file = await act.saveFile(jsonName(new Date()), 'json', json);
                          if (file) setSavedFile(file);
                        }}
                      >
                        Save JSON
                      </ToolButton>
                    </>
                  )}
                </span>
              )}
            </div>
          )}

          {problem && !running && <ErrorAlert>{problem}</ErrorAlert>}
          {error !== null && !running && <RunError error={error} org={active} />}
          {res && !running && httpError && <ErrorAlert>{httpMessage(res)}</ErrorAlert>}
          {res && !running && errors.length > 0 && (
            <ErrorAlert>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {errors.slice(0, 8).map((e, i) => (
                  <span key={i}>
                    {e.line !== null && (
                      <button type="button" onClick={() => goTo(e.line ?? 1, e.column ?? 1)} style={{ marginRight: 6, padding: 0, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', fontWeight: 600, textDecoration: 'underline', cursor: 'pointer' }}>
                        Line {e.line}
                        {e.column !== null && `, column ${e.column}`}
                      </button>
                    )}
                    {e.message}
                  </span>
                ))}
                {errors.length > 8 && <span>And {errors.length - 8} more. The JSON view has all of them.</span>}
              </span>
            </ErrorAlert>
          )}

          {(res || (!error && !problem) || running) && (
            <div ref={scroller} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
              {!res ? (
                <Placeholder>{running ? 'Waiting for Salesforce…' : 'Write a query, then press Run. Records come back as a table, and the JSON is one click away.'}</Placeholder>
              ) : view === 'table' && table ? (
                !table.rows.length ? (
                  <Placeholder>No records match this query.</Placeholder>
                ) : searching && !rows.shown.length ? (
                  <NoMatches search={search} what="records" onClear={clearSearch} />
                ) : (
                  <DataTable columns={table.columns} rows={rows.shown} max={SHOW_ROWS} sort={sort} onSort={setSort} marks={rows.terms} ids={idLinks} />
                )
              ) : (
                <JsonView text={json} />
              )}
            </div>
          )}
        </section>
      </div>
      {viewing && viewOrg && <RecordViewer org={viewOrg} start={viewing} overlay={!viewBeside} onClose={() => setViewing(null)} />}
    </PageShell>
  );
}

/** What went wrong when Salesforce answered with an HTTP error. */
function httpMessage(res: Response): string {
  const b = res.body;
  const first = Array.isArray(b) ? (b[0] as { message?: unknown; errorCode?: unknown } | undefined) : null;
  const msg = first && typeof first.message === 'string' ? first.message : typeof b === 'string' && b.trim() ? b.trim().slice(0, 400) : null;
  return `Salesforce answered with HTTP ${res.status}${msg ? `: ${msg}` : '.'}`;
}

/** JSON text with keys, strings, numbers and literals in different colours. */
function JsonView({ text }: { text: string }) {
  const { t, dark } = useUi();
  const shown = text.length > SHOW_JSON ? text.slice(0, SHOW_JSON) : text;
  const parts = useMemo(() => {
    if (shown.length > COLOUR_LIMIT) return null;
    const c = { key: dark ? '#9cc3ff' : '#1f55b8', str: dark ? '#80e3a2' : '#17663a', num: dark ? '#ffb27a' : '#a63a06', lit: dark ? '#c4a7ff' : '#7a3fd6' };
    const out: ReactNode[] = [];
    const re = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    let n = 0;
    while ((m = re.exec(shown))) {
      if (m.index > last) out.push(shown.slice(last, m.index));
      const color = m[1] ? (m[2] ? c.key : c.str) : m[3] ? c.lit : c.num;
      out.push(
        <span key={n++} style={{ color }}>
          {m[1] ?? m[0]}
        </span>,
      );
      if (m[2]) out.push(m[2]);
      last = re.lastIndex;
    }
    out.push(shown.slice(last));
    return out;
  }, [shown, dark]);
  return (
    <pre style={{ margin: 0, padding: '10px 12px', fontFamily: t.mono, fontSize: 12.5, lineHeight: 1.5, color: t.text, userSelect: 'text', WebkitUserSelect: 'text', whiteSpace: 'pre' }}>
      {parts ?? shown}
      {text.length > SHOW_JSON && `\n\n… The rest is left out here. Copy or save to get all of it.`}
    </pre>
  );
}
