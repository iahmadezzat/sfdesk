// The Query page: pick an object and fields, or type SOQL, and run it on the
// active connection with `sf data query`. The Tooling API switch changes the
// object list, the field list and the query together.

import { ArrowDown, ArrowUp, ChevronLeft, Copy, Download, FolderOpen, History, Play, Search, Square, Table2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { KINDS, plural, relTime } from '../lib/orgs';
import {
  addRecent,
  cellText,
  csvName,
  flattenRecords,
  isApiName,
  oneLine,
  parseSelect,
  selectedFields,
  soqlProblem,
  sortFields,
  sortRows,
  starterFields,
  starterQuery,
  toCsv,
  toggleField,
  TOOLING_OBJECTS,
  withFields,
  type Cell,
  type ObjectInfo,
  type QueryResult,
  type RecentQuery,
} from '../lib/soql';
import { errorText, isSfError, type Org } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { KindAvatar, PopHeader, Popover, PrimaryButton, SecondaryButton, Spinner, srOnly } from './ui';

const STORE_KEY = 'sfdesk.query';
/** Rows drawn in the table. Copy and Save CSV always include every row. */
const SHOW_ROWS = 500;
/** Objects drawn in the list before typing narrows it down. */
const SHOW_OBJECTS = 400;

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
  columns: string[];
  rows: Cell[][];
  totalSize: number;
  fetched: number;
  ms: number;
  org: string;
  object: string | null;
}

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: string };

const lower = (s: string) => s.toLowerCase();

/** Errors that a fresh browser sign-in fixes. */
function needsSignIn(e: unknown): boolean {
  const text = `${isSfError(e) ? (e.name ?? '') : ''} ${errorText(e)}`;
  return /RefreshTokenAuthError|INVALID_SESSION_ID|invalid_grant|expired access\/refresh token|Session expired/i.test(text);
}
const rowsText = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'row' : 'rows'}`;

export function QueryView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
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
  const runId = useRef(0);
  /** The query sfDesk wrote when an object was picked; it gets the name field once the fields load. */
  const autoText = useRef<string | null>(null);
  const editor = useRef<HTMLTextAreaElement | null>(null);

  const descKey = (o: Org, name: string, tool: boolean) => `${o.username}|${tool ? 't' : 'd'}|${lower(name)}`;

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
    setError(null);
  };

  const setText = (v: string) => {
    autoText.current = null;
    save({ text: v });
  };

  const run = async () => {
    if (!active || running) return;
    const problem = soqlProblem(text);
    if (problem) {
      setError(problem);
      setResult(null);
      return;
    }
    const id = ++runId.current;
    const rows = tooling ? false : allRows;
    setRunning(true);
    setError(null);
    setSignInFix(false);
    try {
      const r = await act.runQuery(active, text, tooling, rows);
      if (id !== runId.current) return;
      const res = (r.result ?? {}) as Partial<QueryResult>;
      const records = Array.isArray(res.records) ? res.records : [];
      const { columns, rows: cells } = flattenRecords(records);
      const totalSize = typeof res.totalSize === 'number' ? res.totalSize : records.length;
      setResult({ columns, rows: cells, totalSize, fetched: records.length, ms: r.ms, org: active.name, object: parseSelect(text)?.object ?? null });
      setSavedFile(null);
      // The query worked, so a failed object list (say, before signing in again) can load now.
      if (!tooling && objects[active.username]?.state === 'error') loadObjects(active);
      save({ recent: addRecent(saved.recent, { query: text, tooling, allRows: rows, at: Date.now(), rows: totalSize }) });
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

  if (!active) {
    return (
      <Shell visible={visible} active={null} tooling={tooling} onTooling={(v) => save({ tooling: v })}>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '48px 16px', textAlign: 'center' }}>
          <span aria-hidden style={{ width: 56, height: 56, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
            <Table2 size={28} strokeWidth={1.7} />
          </span>
          <strong style={{ fontSize: 16 }}>{s.orgs.length ? 'Choose a connection to query' : 'Add a connection to query'}</strong>
          <span style={{ maxWidth: 400, fontSize: 13, lineHeight: 1.45, color: t.text2 }}>Queries run on the active connection. You can change it at any time from the sidebar.</span>
          {s.orgs.length ? (
            <PrimaryButton onClick={() => act.set({ pop: 'picker' })} aria-haspopup="dialog">
              Choose connection
            </PrimaryButton>
          ) : (
            <PrimaryButton
              onClick={() => {
                act.showView('connections');
                act.openAdd();
              }}
            >
              Add connection
            </PrimaryButton>
          )}
        </div>
      </Shell>
    );
  }

  const chosen = picked ? selectedFields(text, picked) : new Set<string>();
  const setFields = (fields: string[]) => {
    if (!picked) return;
    const p = parseSelect(text);
    setText(p && lower(p.object) === lower(picked) ? withFields(text, fields.length ? fields : ['Id']) : starterQuery(picked, fields.length ? fields : ['Id']));
  };

  return (
    <Shell visible={visible} active={active} tooling={tooling} onTooling={(v) => save({ tooling: v })}>
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', borderTop: `1px solid ${t.divider}` }}>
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
            <div className="od-editor" style={{ position: 'relative', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
              <label htmlFor="soql" style={srOnly}>
                SOQL query
              </label>
              <textarea
                id="soql"
                ref={editor}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    run();
                  }
                }}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                placeholder="SELECT Id, Name FROM Account LIMIT 100"
                style={{
                  display: 'block',
                  width: '100%',
                  boxSizing: 'border-box',
                  height: 128,
                  minHeight: 64,
                  maxHeight: '45vh',
                  resize: 'vertical',
                  padding: '10px 12px',
                  border: 0,
                  outline: 'none',
                  background: 'transparent',
                  color: t.text,
                  fontFamily: t.mono,
                  fontSize: 13,
                  lineHeight: 1.55,
                }}
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px', padding: '8px 10px', borderTop: `1px solid ${t.divider}` }}>
                {running ? (
                  <SecondaryButton onClick={stop} style={{ height: 30, padding: '0 14px 0 12px' }}>
                    <Square size={12} strokeWidth={2.4} fill="currentColor" aria-hidden />
                    Stop
                  </SecondaryButton>
                ) : (
                  <PrimaryButton onClick={run} title={`Run (${mac ? '⌘↵' : 'Ctrl+Enter'})`} style={{ height: 30, padding: '0 16px 0 12px' }}>
                    <Play size={13} strokeWidth={2.4} fill="currentColor" aria-hidden />
                    Run
                  </PrimaryButton>
                )}
                <span aria-hidden style={{ fontSize: 12, color: t.text2 }}>
                  {mac ? '⌘↵' : 'Ctrl+Enter'}
                </span>
                {tooling ? (
                  <span style={{ fontSize: 12.5, color: t.text2 }}>Tooling API: metadata like Apex classes, flows and fields</span>
                ) : (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: t.text }}>
                    <input type="checkbox" checked={allRows} onChange={() => save({ allRows: !allRows })} style={{ width: 14, height: 14, margin: 0, accentColor: t.accent }} />
                    Include deleted and archived records
                  </label>
                )}
                <span style={{ flex: 1 }} />
                <RecentButton
                  recent={saved.recent}
                  onPick={(r) => {
                    save({ text: r.query, tooling: r.tooling, allRows: r.allRows });
                    autoText.current = null;
                    act.set({ pop: null });
                    editor.current?.focus();
                  }}
                  onClear={() => {
                    save({ recent: [] });
                    act.set({ pop: null });
                  }}
                />
              </div>
            </div>
          </div>

          <Results
            result={result}
            running={running}
            error={error}
            org={active}
            onSignIn={signInFix && active.kind !== 'scratch' ? () => act.relogin([active.username]) : null}
            signingIn={s.signing.includes(active.username)}
            savedFile={savedFile}
            onCopy={() => {
              if (!result) return;
              navigator.clipboard
                .writeText(toCsv(result.columns, result.rows))
                .then(() => act.toast(`Copied ${rowsText(result.rows.length)} as CSV`))
                .catch(() => act.toast("Couldn't copy to the clipboard", 'error'));
            }}
            onSave={async () => {
              if (!result) return;
              // The byte order mark tells Excel the file is UTF-8, so accents and other scripts show correctly.
              const file = await act.saveCsv(csvName(result.object, new Date()), `﻿${toCsv(result.columns, result.rows)}`);
              if (file) setSavedFile(file);
            }}
          />
        </div>
      </div>
    </Shell>
  );
}

/** The page header (title, connection, Data or Tooling API) around the page body. */
function Shell({ visible: show, active: org, tooling: tool, onTooling, children }: { visible: boolean; active: Org | null; tooling: boolean; onTooling: (v: boolean) => void; children: ReactNode }) {
  const { t, seg } = useUi();
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: show ? 'flex' : 'none', flexDirection: 'column' }}>
      <div data-tauri-drag-region style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '16px 18px 14px' }}>
        <div data-tauri-drag-region style={{ flex: '1 1 200px', minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: t.h1, lineHeight: 1.2, fontWeight: Number(t.h1w), letterSpacing: '-0.01em' }}>Query</h1>
          <p style={{ margin: '3px 0 0', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: t.text2, minWidth: 0 }}>
            {org ? (
              <>
                <span>Runs on</span>
                <KindAvatar kind={org.kind} size={16} letter radius="4px" />
                <strong style={{ fontWeight: 600, color: t.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{org.name}</strong>
                <span style={{ whiteSpace: 'nowrap' }}>· {KINDS[org.kind].label}</span>
              </>
            ) : (
              'No active connection'
            )}
          </p>
        </div>
        {org && (
          <div role="group" aria-label="API" style={{ display: 'flex', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
            {[
              { on: !tool, label: 'Data', title: 'Records, like accounts and contacts' },
              { on: tool, label: 'Tooling API', title: 'Metadata, like Apex classes, flows and fields' },
            ].map((b, i) => (
              <button
                key={b.label}
                type="button"
                aria-pressed={b.on}
                title={b.title}
                onClick={() => onTooling(i === 1)}
                style={{ height: 28, padding: '0 12px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(b.on) }}
              >
                {b.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {children}
    </div>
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
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 10px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text, fontSize: 12.5 }}
      >
        <History size={14} strokeWidth={2} aria-hidden />
        Recent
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

function Results({
  result,
  running,
  error,
  org,
  onSignIn,
  signingIn,
  savedFile,
  onCopy,
  onSave,
}: {
  result: Result | null;
  running: boolean;
  error: string | null;
  org: Org;
  onSignIn: (() => void) | null;
  signingIn: boolean;
  savedFile: string | null;
  onCopy: () => void;
  onSave: () => void;
}) {
  const { act, native } = useStore();
  const { t, mac, tone } = useUi();
  const [errBg, errFg] = tone('red');
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null);
  useEffect(() => setSort(null), [result]);
  const rows = useMemo(() => (result && sort ? sortRows(result.rows, sort.col, sort.dir) : (result?.rows ?? [])), [result, sort]);
  const shown = rows.slice(0, SHOW_ROWS);
  const count = result ? (result.columns.length ? result.rows.length : result.totalSize) : 0;

  const status = running ? (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <Spinner size={12} />
      Running on {org.name}…
    </span>
  ) : result ? (
    <span>
      <strong style={{ color: t.text, fontWeight: 600 }}>{rowsText(count)}</strong> from {result.org} · {(result.ms / 1000).toFixed(1)} s
      {result.columns.length > 0 && result.rows.length > SHOW_ROWS && ` · showing the first ${SHOW_ROWS}. Copy or save to get all of them.`}
      {result.totalSize > result.fetched && result.fetched > 0 && ` · Salesforce found ${result.totalSize.toLocaleString()}; sf fetched the first ${result.fetched.toLocaleString()}.`}
    </span>
  ) : null;

  const th: CSSProperties = { position: 'sticky', top: 0, zIndex: 1, padding: 0, background: t.dlgFootSticky, borderBottom: `1px solid ${t.divider}`, textAlign: 'left', fontWeight: 500, whiteSpace: 'nowrap' };
  const td: CSSProperties = { maxWidth: 320, padding: '5px 12px', borderBottom: `1px solid ${t.divider}`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'top' };

  return (
    <section aria-label="Results" style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 18px 12px' }}>
      {running && (
        <div aria-hidden style={{ position: 'relative', height: 2, marginTop: -6, overflow: 'hidden', borderRadius: 2, background: t.codeBg }}>
          <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '40%', borderRadius: 2, background: t.accent, animation: 'od-indet 1.1s ease-in-out infinite' }} />
        </div>
      )}
      {(status || result) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px', minHeight: 28, fontSize: 12.5, color: t.text2 }}>
          <span role="status" style={{ flex: '1 1 240px', minWidth: 0 }}>
            {status}
          </span>
          {result && !running && result.columns.length > 0 && (
            <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {savedFile && native && (
                <button type="button" className="od-act" onClick={() => act.revealSaved()} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 10px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 500 }}>
                  <FolderOpen size={14} strokeWidth={2} aria-hidden />
                  {mac ? 'Show in Finder' : 'Show in folder'}
                </button>
              )}
              <SecondaryButton onClick={onCopy} style={{ height: 28, padding: '0 12px 0 10px', fontSize: 12.5 }}>
                <Copy size={13} strokeWidth={2} aria-hidden />
                Copy CSV
              </SecondaryButton>
              <SecondaryButton onClick={onSave} style={{ height: 28, padding: '0 12px 0 10px', fontSize: 12.5 }}>
                <Download size={13} strokeWidth={2} aria-hidden />
                Save CSV
              </SecondaryButton>
            </span>
          )}
        </div>
      )}
      {error && !running && (
        <div role="alert" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '9px 12px', borderRadius: t.bannerRadius, background: errBg, color: errFg, fontSize: 13, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
          <span aria-hidden style={{ display: 'inline-flex', marginTop: 2 }}>
            <TriangleAlert size={15} strokeWidth={2} />
          </span>
          <span style={{ flex: 1, userSelect: 'text' }}>{error}</span>
          {onSignIn && (
            <SecondaryButton onClick={onSignIn} disabled={signingIn} style={{ flex: '0 0 auto', height: 28, margin: '-4px -4px -4px 0', fontSize: 12.5, fontWeight: 600 }}>
              {signingIn && <Spinner size={12} />}
              {signingIn ? 'Waiting for the browser…' : `Sign in to ${org.name} again`}
            </SecondaryButton>
          )}
        </div>
      )}

      {(result || !error || running) && (
        <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
          {!result ? (
            <Placeholder>{running ? 'Waiting for Salesforce…' : 'Pick an object on the left, or type a query, then press Run.'}</Placeholder>
          ) : !result.columns.length ? (
            result.totalSize > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, height: '100%', minHeight: 120 }}>
                <strong style={{ fontSize: 28, fontWeight: 700 }}>{result.totalSize.toLocaleString()}</strong>
                <span style={{ fontSize: 12.5, color: t.text2 }}>matching rows</span>
              </div>
            ) : (
              <Placeholder>No rows match this query.</Placeholder>
            )
          ) : (
            <table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%', fontSize: 12.5, userSelect: 'text', WebkitUserSelect: 'text' }}>
              <thead>
                <tr>
                  <th scope="col" style={{ ...th, width: 1, padding: '6px 10px', color: t.text2, fontSize: 11.5 }}>
                    <span style={srOnly}>Row</span>
                  </th>
                  {result.columns.map((c, i) => {
                    const on = sort?.col === i;
                    const Arrow = on && sort.dir === 'desc' ? ArrowDown : ArrowUp;
                    return (
                      <th key={c} scope="col" style={th} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                        <button
                          type="button"
                          className="od-act od-sort"
                          data-on={on || undefined}
                          onClick={() => setSort(on ? (sort.dir === 'asc' ? { col: i, dir: 'desc' } : null) : { col: i, dir: 'asc' })}
                          title={on ? (sort.dir === 'asc' ? 'Sorted A to Z. Click for Z to A' : 'Sorted Z to A. Click to undo') : `Sort by ${c}`}
                          style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', height: 30, padding: '0 12px', border: 0, borderRadius: 0, background: 'transparent', color: on ? t.text : t.text2, fontSize: 12, fontWeight: on ? 600 : 500, whiteSpace: 'nowrap' }}
                        >
                          {c}
                          <Arrow className="od-sort-i" size={12} strokeWidth={2.4} aria-hidden />
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {shown.map((r, ri) => (
                  <tr key={ri}>
                    <td style={{ ...td, padding: '5px 10px', color: t.text2, fontSize: 11.5, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{ri + 1}</td>
                    {r.map((v, ci) => {
                      const text = cellText(v);
                      return (
                        <td key={ci} title={text.length > 30 ? text : undefined} style={{ ...td, color: v === null ? t.text2 : t.text, fontVariantNumeric: typeof v === 'number' ? 'tabular-nums' : undefined, textAlign: typeof v === 'number' ? 'right' : 'left' }}>
                          {v === null ? '' : text}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}

function Placeholder({ children }: { children: ReactNode }) {
  const { t } = useUi();
  return <div style={{ padding: '40px 16px', textAlign: 'center', fontSize: 13, color: t.text2 }}>{children}</div>;
}
