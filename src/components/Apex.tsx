// The Anonymous Apex page: scripts in tabs that can be pinned, run on the
// active connection with `sf apex run` (all of it, or just the selected
// lines), and the debug log of the last run, with a switch to show only
// System.debug lines.

import { CircleCheck, Copy, Download, Pin, PinOff, Plus, Search, SquareCode, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { completeApex, opensApexSuggestions } from '../lib/apex-complete';
import { formatApex } from '../lib/format';
import { afterClose, debugText, filterLog, isDebug, linesLabel, logName, nextTitle, offsetOf, orderTabs, parseLog, scriptLine, selectedPart, STARTER_APEX, unpadLog, type ApexPart, type ApexResult, type ApexTab, type LogEntry } from '../lib/apex';
import { isSfError, type ProductionOrg } from '../lib/types';
import { sameText, type Snippet } from '../lib/snippets';
import { useRequest, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { CodeEditor } from './CodeEditor';
import { SavedButton, type SavedHandle } from './Snippets';
import { useSchema } from './useSchema';
import { ErrorAlert, NoConnection, PageShell, Placeholder, RunButton, RunError, ShowSaved, ToolButton, Working, seconds, useCopy, useRemembered } from './Page';
import { PrimaryButton, SecondaryButton, Spinner, SwitchTrack, srOnly } from './ui';

/** Log entries drawn on the page. Copy and Save always include the whole log. */
const SHOW_ENTRIES = 5000;

interface Saved {
  tabs: ApexTab[];
  activeId: string;
  debugOnly: boolean;
}

interface Run {
  result: ApexResult | null;
  error: unknown;
  ms: number;
  org: string;
  /** "lines 4–9" when only the selection ran. */
  lines?: string | null;
}

/** Line breaks as the editor has them (\n), so selection offsets line up with the tab's code. */
const unixLines = (code: string) => code.replace(/\r\n?/g, '\n');

const newId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function loadSaved(v: unknown): Saved {
  const r = (v ?? {}) as Partial<Saved>;
  const tabs = Array.isArray(r.tabs)
    ? r.tabs
        .filter((x) => x && typeof x.id === 'string' && typeof x.code === 'string')
        .map((x) => ({ id: x.id, title: typeof x.title === 'string' && x.title.trim() ? x.title.slice(0, 60) : 'Script', code: unixLines(x.code), pinned: x.pinned === true }))
        .slice(0, 50)
    : [];
  if (!tabs.length) tabs.push({ id: newId(), title: 'Script 1', code: STARTER_APEX, pinned: false });
  const activeId = tabs.some((x) => x.id === r.activeId) ? (r.activeId as string) : tabs[0].id;
  return { tabs, activeId, debugOnly: r.debugOnly !== false };
}

/** "Acme Inc (Enterprise Edition, org ID 00D…)": how Salesforce names the org. */
function orgLabel(p: ProductionOrg): string {
  const details = [p.edition, p.orgId && `org ID ${p.orgId}`].filter(Boolean).join(', ');
  return `${p.orgName ?? 'this org'}${details ? ` (${details})` : ''}`;
}

export function ApexView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, tone, mac } = useUi();
  const copy = useCopy();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [saved, save] = useRemembered<Saved>('sfdesk.apex', loadSaved);
  const [runs, setRuns] = useState<Record<string, Run>>({});
  const [runningTab, setRunningTab] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  /** The production org the core asked about, until the person confirms or cancels. */
  const [askProd, setAskProd] = useState<ProductionOrg | null>(null);
  /** The selection that run was for (null: the whole script), so confirming runs that and nothing else. */
  const [askPart, setAskPart] = useState<ApexPart | null>(null);
  const [search, setSearch] = useState('');
  const [savedFile, setSavedFile] = useState<string | null>(null);
  /** Confirmations this session: username → the org the person confirmed. */
  const confirmed = useRef(new Map<string, string>());
  // Autocomplete knows the org's objects and their fields.
  const schema = useSchema(active, visible);
  const runId = useRef(0);
  const editor = useRef<HTMLTextAreaElement | null>(null);
  const strip = useRef<HTMLDivElement | null>(null);

  const tabs = useMemo(() => orderTabs(saved.tabs), [saved.tabs]);
  const tab = tabs.find((x) => x.id === saved.activeId) ?? tabs[0];
  const run = runs[tab.id] ?? null;
  /** The editor's selection. With code selected, Run runs just that. */
  const [sel, setSel] = useState<{ tab: string; from: number; to: number } | null>(null);
  const part = useMemo(() => (sel && sel.tab === tab.id ? selectedPart(tab.code, sel.from, sel.to) : null), [sel, tab.id, tab.code]);
  const entries = useMemo(() => (run?.result?.logs ? parseLog(run.result.logs) : []), [run]);
  const shown = useMemo(() => filterLog(entries, saved.debugOnly, search), [entries, saved.debugOnly, search]);
  const debugCount = useMemo(() => entries.filter(isDebug).length, [entries]);

  // The tab menu closes on Escape or a click elsewhere.
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    const onDown = (e: MouseEvent) => !(e.target as HTMLElement).closest('[role="menu"]') && setMenu(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [menu]);

  // A different connection needs its own production check.
  useEffect(() => setAskProd(null), [active?.username]);

  /** Which saved script each tab came from (tab id → saved id), and the Saved menu, for ⌘S. */
  const [origins, setOrigins] = useState<Record<string, string>>({});
  const savedMenu = useRef<SavedHandle | null>(null);

  /** Opens a saved script: in the tab that already has it, in this tab if it's empty, or in a new tab. */
  const loadSnippet = (sn: Snippet) => {
    const same = saved.tabs.find((x) => sameText(x.code, sn.text));
    const title = sn.name.slice(0, 60);
    let id: string;
    if (same) {
      id = same.id;
      save({ activeId: id });
    } else if (!tab.code.trim() && !runs[tab.id] && runningTab !== tab.id) {
      id = tab.id;
      save((p) => ({ tabs: p.tabs.map((x) => (x.id === id ? { ...x, title, code: unixLines(sn.text) } : x)) }));
    } else {
      id = newId();
      save((p) => ({ tabs: [...p.tabs, { id, title, code: unixLines(sn.text), pinned: false }], activeId: id }));
    }
    setOrigins((o) => ({ ...o, [id]: sn.id }));
    setSearch('');
    setSavedFile(null);
    setAskProd(null);
    setTimeout(() => editor.current?.focus(), 0);
  };
  // Saved scripts opened from the command palette.
  useRequest('apex', (r) => {
    if (r.what === 'snippet') loadSnippet(r.snippet);
  });

  if (!active) {
    return (
      <PageShell visible={visible} title="Anonymous Apex" org={null}>
        <NoConnection Icon={SquareCode} what="run Apex" />
      </PageShell>
    );
  }

  const setTabs = (fn: (tabs: ApexTab[]) => ApexTab[], activeId?: string) => save((p) => ({ tabs: fn(p.tabs), ...(activeId ? { activeId } : {}) }));
  const updateTab = (id: string, patch: Partial<ApexTab>) => setTabs((list) => list.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const select = (id: string) => {
    save({ activeId: id });
    setSearch('');
    setSavedFile(null);
    setAskProd(null);
  };
  const addTab = (code = '', title?: string) => {
    const id = newId();
    setTabs((list) => [...list, { id, title: title ?? nextTitle(list), code, pinned: false }], id);
    setSearch('');
    setSavedFile(null);
    setTimeout(() => editor.current?.focus(), 0);
  };
  const closeTab = (id: string) => {
    const x = saved.tabs.find((y) => y.id === id);
    if (!x || x.pinned) return;
    const next = afterClose(tabs, id, tab.id);
    if (next) setTabs((list) => list.filter((y) => y.id !== id), next);
    else setTabs(() => [{ id: newId(), title: 'Script 1', code: '', pinned: false }]);
    if (!next) save((p) => ({ activeId: p.tabs[0].id }));
    setRuns(({ [id]: _gone, ...rest }) => rest);
  };
  const closeOthers = (id: string) => {
    const keep = new Set(saved.tabs.filter((y) => y.pinned || y.id === id).map((y) => y.id));
    setTabs((list) => list.filter((y) => keep.has(y.id)), id);
    setRuns((r) => Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k))));
  };
  const finishRename = () => {
    if (renaming) {
      const title = renaming.draft.trim().slice(0, 60);
      if (title) updateTab(renaming.id, { title });
    }
    setRenaming(null);
  };

  /** Run and ⌘↵. With code selected, only the selection runs. It's read from the
   * editor itself, so ⌘↵ right after selecting runs what's selected. */
  const execute = () => {
    const el = editor.current;
    return runCode(el ? selectedPart(el.value, el.selectionStart, el.selectionEnd) : null);
  };

  const runCode = async (only: ApexPart | null) => {
    if (runningTab) return;
    if (!tab.code.trim()) {
      setRuns((r) => ({ ...r, [tab.id]: { result: null, error: { kind: 'invalid', message: 'Type some Apex first.', name: null }, ms: 0, org: active.name } }));
      return;
    }
    // Whether this is production is decided by the core, from the org itself, not
    // by the category shown here. It asks for a confirmation the first time.
    setAskProd(null);
    const id = ++runId.current;
    const tabId = tab.id;
    setRunningTab(tabId);
    setSavedFile(null);
    try {
      const r = await act.runApex(active, only?.code ?? tab.code, confirmed.current.get(active.username) ?? null);
      if (id !== runId.current) return;
      const ran = r.result as ApexResult | null;
      const result = only && ran?.logs ? { ...ran, logs: unpadLog(ran.logs, only) } : ran;
      setRuns((x) => ({ ...x, [tabId]: { result, error: null, ms: r.ms, org: active.name, lines: only ? linesLabel(only) : null } }));
    } catch (e) {
      if (id !== runId.current) return;
      if (isSfError(e) && e.kind === 'production' && e.production) {
        setAskProd(e.production);
        setAskPart(only);
      }
      else if (!(isSfError(e) && e.kind === 'cancelled')) setRuns((x) => ({ ...x, [tabId]: { result: null, error: e, ms: 0, org: active.name } }));
    } finally {
      if (id === runId.current) setRunningTab(null);
    }
  };

  const stop = () => {
    runId.current++;
    setRunningTab(null);
    act.cancelApex();
    act.toast('Stopped waiting. Salesforce may still finish running the script.');
  };

  const goTo = (line: number, column: number) => {
    const el = editor.current;
    if (!el) return;
    const at = offsetOf(tab.code, line, column);
    el.focus();
    el.setSelectionRange(at, at);
    // Bring the line into view.
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.scrollTop = Math.max(0, (line - 3) * lh);
  };

  const result = run?.result ?? null;
  const failedAt = result && !result.success ? (result.compiled ? scriptLine(result.exceptionStackTrace) : result.line && result.line > 0 ? { line: result.line, column: result.column ?? 1 } : null) : null;
  const busyElsewhere = runningTab !== null && runningTab !== tab.id;
  const [okBg, okFg] = tone('green');
  const [warnBg, warnFg] = tone('amber');

  const tabStyle = (on: boolean): CSSProperties => ({
    position: 'relative',
    flex: '0 0 auto',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    maxWidth: 200,
    height: 30,
    padding: '0 6px 0 10px',
    borderRadius: t.btnRadius,
    background: on ? t.contentBg : 'transparent',
    boxShadow: on ? `0 0 0 1px ${t.divider}, 0 1px 2px rgba(0,0,0,0.06)` : 'none',
    color: on ? t.text : t.text2,
    fontSize: 12.5,
    fontWeight: on ? 600 : 500,
    cursor: 'default',
    userSelect: 'none',
  });

  return (
    <PageShell visible={visible} title="Anonymous Apex" org={active}>
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', borderTop: `1px solid ${t.divider}` }}>
        <div ref={strip} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 4, padding: '8px 18px 0' }}>
          <div role="tablist" aria-label="Scripts" style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, overflowX: 'auto', padding: 2 }}>
            {tabs.map((x) => {
              const on = x.id === tab.id;
              return (
                <div
                  key={x.id}
                  role="tab"
                  aria-selected={on}
                  tabIndex={on ? 0 : -1}
                  className={`od-tab${on ? '' : ' od-act'}`}
                  title={x.pinned ? `${x.title} (pinned)` : x.title}
                  onClick={() => select(x.id)}
                  onDoubleClick={() => setRenaming({ id: x.id, draft: x.title })}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const box = strip.current?.getBoundingClientRect();
                    setMenu({ id: x.id, x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0) });
                  }}
                  onKeyDown={(e) => {
                    const i = tabs.findIndex((y) => y.id === x.id);
                    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                      e.preventDefault();
                      const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
                      select(n.id);
                      (e.currentTarget.parentElement?.querySelector(`[data-tab="${n.id}"]`) as HTMLElement | null)?.focus();
                    } else if (e.key === 'F2') setRenaming({ id: x.id, draft: x.title });
                    else if ((e.key === 'Delete' || e.key === 'Backspace') && !x.pinned) closeTab(x.id);
                  }}
                  data-tab={x.id}
                  style={tabStyle(on)}
                >
                  {x.pinned && <Pin size={12} strokeWidth={2.2} aria-hidden style={{ flex: '0 0 auto', color: t.accentText, transform: 'rotate(45deg)' }} />}
                  {runningTab === x.id && <Spinner size={10} />}
                  {renaming?.id === x.id ? (
                    <input
                      autoFocus
                      aria-label="Tab name"
                      value={renaming.draft}
                      onChange={(e) => setRenaming({ id: x.id, draft: e.target.value })}
                      onBlur={finishRename}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') finishRename();
                        if (e.key === 'Escape') setRenaming(null);
                      }}
                      onFocus={(e) => e.target.select()}
                      style={{ width: 110, height: 22, padding: '0 4px', border: 0, borderRadius: 4, outline: `2px solid ${t.accent}`, background: t.fieldBg, color: t.text, fontSize: 12.5 }}
                    />
                  ) : (
                    <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingRight: x.pinned ? 4 : 0 }}>{x.title}</span>
                  )}
                  {!x.pinned && (
                    <button
                      type="button"
                      className="od-tab-x od-act"
                      tabIndex={-1}
                      aria-label={`Close ${x.title}`}
                      title="Close tab"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(x.id);
                      }}
                      style={{ flex: '0 0 auto', width: 18, height: 18, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: 4, background: 'transparent', color: t.text2 }}
                    >
                      <X size={12} strokeWidth={2.4} aria-hidden />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <button type="button" className="od-act" onClick={() => addTab()} aria-label="New script tab" title="New tab" style={{ flex: '0 0 auto', width: 30, height: 30, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text2 }}>
            <Plus size={16} strokeWidth={2} aria-hidden />
          </button>

          {menu && (
            <TabMenu
              x={menu.x}
              y={menu.y}
              tab={saved.tabs.find((y) => y.id === menu.id) ?? tab}
              others={saved.tabs.some((y) => y.id !== menu.id && !y.pinned)}
              onClose={() => setMenu(null)}
              onPin={(on) => updateTab(menu.id, { pinned: on })}
              onRename={() => {
                const x = saved.tabs.find((y) => y.id === menu.id);
                if (x) setRenaming({ id: x.id, draft: x.title });
              }}
              onDuplicate={() => {
                const x = saved.tabs.find((y) => y.id === menu.id);
                if (x) addTab(x.code, `${x.title} copy`.slice(0, 60));
              }}
              onCloseTab={() => closeTab(menu.id)}
              onCloseOthers={() => closeOthers(menu.id)}
            />
          )}
        </div>

        <div role="tabpanel" aria-label={tab.title} style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '8px 18px 0' }}>
            <CodeEditor
              key={tab.id}
              id="apex"
              lang="apex"
              format={formatApex}
              copyWhat="script"
              label={`Apex script, ${tab.title}`}
              editorRef={editor}
              value={tab.code}
              onChange={(v) => updateTab(tab.id, { code: v })}
              onRun={execute}
              height={240}
              indent={4}
              lineNumbers
              noWrap
              markLine={failedAt?.line ?? null}
              complete={(text, caret) => completeApex(text, caret, { objects: schema.names, describe: schema.lookup })}
              onNeed={schema.need}
              opensOn={opensApexSuggestions}
              placeholder={"System.debug('Hello from sfDesk');"}
              onSave={() => savedMenu.current?.save()}
              onSelection={(from, to) => setSel((p) => (p && p.tab === tab.id && ((p.from === from && p.to === to) || (p.from === p.to && from === to)) ? p : { tab: tab.id, from, to }))}
              toolbar={
                <>
                  <RunButton
                    running={runningTab === tab.id}
                    onRun={execute}
                    onStop={stop}
                    disabled={busyElsewhere}
                    label={part ? 'Run selection' : 'Run'}
                    title={busyElsewhere ? 'Another tab is running a script' : part ? `Run ${linesLabel(part)} only (${mac ? '⌘↵' : 'Ctrl+Enter'})` : undefined}
                  />
                  <span className="od-bar-note od-bar-hide" style={{ fontSize: 12.5, color: t.text2 }}>
                    {part ? `Runs ${linesLabel(part)} as you` : 'Runs as you'}
                    {active.kind === 'prod' || active.detectedKind === 'prod' ? ', on production' : ''}. It can change records.
                  </span>
                  <span style={{ flex: 1 }} />
                  <SavedButton visible={visible} kind="apex" text={tab.code} title={tab.title} origin={origins[tab.id] ?? null} onOrigin={(id) => setOrigins((o) => ({ ...o, [tab.id]: id ?? '' }))} onLoad={loadSnippet} handle={savedMenu} />
                  <button
                    type="button"
                    className="od-act"
                    aria-pressed={tab.pinned}
                    aria-label={tab.pinned ? 'Unpin' : 'Pin'}
                    onClick={() => updateTab(tab.id, { pinned: !tab.pinned })}
                    title={tab.pinned ? 'Unpin this tab' : 'Pin this tab, so it stays first and can’t be closed by accident'}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 10px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: tab.pinned ? t.accentText : t.text, fontSize: 12.5, fontWeight: tab.pinned ? 600 : 400 }}
                  >
                    {tab.pinned ? <PinOff size={14} strokeWidth={2} aria-hidden /> : <Pin size={14} strokeWidth={2} aria-hidden />}
                    <span className="od-bar-label">{tab.pinned ? 'Unpin' : 'Pin'}</span>
                  </button>
                </>
              }
            />
          </div>

          <section aria-label="Result and debug log" style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 18px 12px' }}>
            {runningTab === tab.id && <Working />}
            {askProd && runningTab === null && (
              <div role="alert" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px', padding: '9px 12px', borderRadius: t.bannerRadius, background: warnBg, color: warnFg, fontSize: 13, lineHeight: 1.45 }}>
                <TriangleAlert size={15} strokeWidth={2} aria-hidden />
                <span style={{ flex: '1 1 260px' }}>
                  {askProd.orgId ? (
                    <>
                      <strong>{active.name} is a production org.</strong> Salesforce reports it as {orgLabel(askProd)}, signed in as {active.username}. Apex runs for real there and can change or delete records. sfDesk asks once per session.
                    </>
                  ) : (
                    <>
                      <strong>sfDesk couldn’t check what kind of org {active.name} is,</strong> so it treats it as production. You’re signed in as {active.username}. Apex can change or delete records there.
                    </>
                  )}
                </span>
                <span style={{ display: 'flex', gap: 6 }}>
                  <SecondaryButton onClick={() => setAskProd(null)} style={{ height: 28, fontSize: 12.5 }}>
                    Cancel
                  </SecondaryButton>
                  <PrimaryButton
                    danger
                    onClick={() => {
                      confirmed.current.set(active.username, askProd.confirm);
                      runCode(askPart);
                    }}
                    style={{ height: 28, fontSize: 12.5 }}
                  >
                    {askPart ? `Run ${linesLabel(askPart)} on production` : 'Run on production'}
                  </PrimaryButton>
                </span>
              </div>
            )}
            {runningTab === tab.id && (
              <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: t.text2 }}>
                <Spinner size={12} />
                Running on {active.name}…
              </span>
            )}
            {run && runningTab !== tab.id && run.error !== null && <RunError error={run.error} org={active} />}
            {result && runningTab !== tab.id && (
              <Outcome result={result} run={run as Run} failedAt={failedAt} onGoTo={goTo} okBg={okBg} okFg={okFg} />
            )}

            <LogPanel
              entries={entries}
              shown={shown}
              debugCount={debugCount}
              debugOnly={saved.debugOnly}
              onDebugOnly={(v) => save({ debugOnly: v })}
              search={search}
              setSearch={setSearch}
              hasRun={!!result}
              running={runningTab === tab.id}
              savedFile={savedFile}
              onGoTo={goTo}
              onCopy={() => copy(saved.debugOnly ? debugText(entries) : (result?.logs ?? ''), saved.debugOnly ? 'the debug lines' : 'the log')}
              onSave={async () => {
                const file = await act.saveFile(logName(tab.title, new Date()), 'log', saved.debugOnly ? debugText(entries) : (result?.logs ?? ''));
                if (file) setSavedFile(file);
              }}
            />
          </section>
        </div>
      </div>
    </PageShell>
  );
}

function Outcome({ result, run, failedAt, onGoTo, okBg, okFg }: { result: ApexResult; run: Run; failedAt: { line: number; column: number } | null; onGoTo: (l: number, c: number) => void; okBg: string; okFg: string }) {
  const { t } = useUi();
  const goButton = failedAt && (
    <SecondaryButton onClick={() => onGoTo(failedAt.line, failedAt.column)} style={{ flex: '0 0 auto', height: 28, margin: '-4px -4px -4px 0', fontSize: 12.5, fontWeight: 600 }}>
      Go to line {failedAt.line}
    </SecondaryButton>
  );
  if (result.success) {
    return (
      <div role="status" style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderRadius: t.bannerRadius, background: okBg, color: okFg, fontSize: 13 }}>
        <CircleCheck size={15} strokeWidth={2} aria-hidden />
        <span>
          <strong>Ran</strong> {run.lines ? `${run.lines} ` : ''}on {run.org} · {seconds(run.ms)}
        </span>
      </div>
    );
  }
  if (!result.compiled) {
    return (
      <ErrorAlert action={goButton}>
        <strong>Didn’t compile.</strong> {failedAt ? `Line ${failedAt.line}, column ${failedAt.column}: ` : ''}
        {result.compileProblem || 'Salesforce gave no reason.'}
      </ErrorAlert>
    );
  }
  return (
    <ErrorAlert action={goButton}>
      <strong>{result.exceptionMessage || 'The script stopped with an exception.'}</strong>
      {result.exceptionStackTrace && <span style={{ display: 'block', marginTop: 2, fontFamily: t.mono, fontSize: 12, whiteSpace: 'pre-wrap' }}>{result.exceptionStackTrace}</span>}
    </ErrorAlert>
  );
}

function TabMenu({ x, y, tab, others, onClose, onPin, onRename, onDuplicate, onCloseTab, onCloseOthers }: { x: number; y: number; tab: ApexTab; others: boolean; onClose: () => void; onPin: (on: boolean) => void; onRename: () => void; onDuplicate: () => void; onCloseTab: () => void; onCloseOthers: () => void }) {
  const { t } = useUi();
  const first = useRef<HTMLButtonElement | null>(null);
  useEffect(() => first.current?.focus(), []);
  const item = (label: string, act: () => void, disabled = false, ref?: typeof first) => (
    <button
      ref={ref}
      type="button"
      role="menuitem"
      className="od-act"
      disabled={disabled}
      onClick={() => {
        onClose();
        act();
      }}
      style={{ display: 'block', width: '100%', height: 28, padding: '0 10px', border: 0, borderRadius: 6, background: 'transparent', color: t.text, fontSize: 13, textAlign: 'left' }}
    >
      {label}
    </button>
  );
  return (
    <div
      role="menu"
      aria-label={`${tab.title} options`}
      onKeyDown={(e) => {
        const list = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowDown') list[(i + 1) % list.length]?.focus();
        if (e.key === 'ArrowUp') list[(i - 1 + list.length) % list.length]?.focus();
      }}
      style={{ position: 'absolute', zIndex: 9, left: x, top: y, width: 200, padding: 4, borderRadius: t.fieldRadius, background: t.glassBgStrong, border: t.glassBorder, boxShadow: t.glassShadow, backdropFilter: t.glassBlur, WebkitBackdropFilter: t.glassBlur }}
    >
      {item(tab.pinned ? 'Unpin tab' : 'Pin tab', () => onPin(!tab.pinned), false, first)}
      {item('Rename…', onRename)}
      {item('Duplicate', onDuplicate)}
      <div role="separator" style={{ height: 1, margin: '4px 6px', background: t.divider }} />
      {item(tab.pinned ? 'Close (unpin first)' : 'Close tab', onCloseTab, tab.pinned)}
      {item('Close other tabs', onCloseOthers, !others)}
    </div>
  );
}

function LogPanel({
  entries,
  shown,
  debugCount,
  debugOnly,
  onDebugOnly,
  search,
  setSearch,
  hasRun,
  running,
  savedFile,
  onGoTo,
  onCopy,
  onSave,
}: {
  entries: LogEntry[];
  shown: LogEntry[];
  debugCount: number;
  debugOnly: boolean;
  onDebugOnly: (v: boolean) => void;
  search: string;
  setSearch: (v: string) => void;
  hasRun: boolean;
  running: boolean;
  savedFile: string | null;
  onGoTo: (l: number, c: number) => void;
  onCopy: () => void;
  onSave: () => void;
}) {
  const { t, switchStyle } = useUi();
  const sw = switchStyle(debugOnly);
  const total = debugOnly ? debugCount : entries.length;
  const q = search.trim();
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
      <div style={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px', padding: '6px 8px 6px 12px', borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
        <strong style={{ fontSize: 12.5 }}>Debug log</strong>
        {hasRun && (
          <span style={{ fontSize: 12, color: t.text2 }}>
            {q ? `${shown.length.toLocaleString()} of ` : ''}
            {total.toLocaleString()} {debugOnly ? (total === 1 ? 'debug line' : 'debug lines') : total === 1 ? 'line' : 'lines'}
          </span>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={debugOnly}
          onClick={() => onDebugOnly(!debugOnly)}
          title="Show only System.debug lines"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 8, height: 28, padding: '0 4px', border: 0, background: 'transparent', color: t.text, fontSize: 12.5 }}
        >
          <SwitchTrack on={debugOnly} sw={sw} />
          Debug only
        </button>
        <span style={{ flex: 1 }} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, width: 190, height: 28, padding: '0 8px', boxSizing: 'border-box', borderRadius: t.searchRadius, background: t.fieldBg, border: t.fieldBorder, color: t.text2 }}>
          <Search size={13} strokeWidth={2} aria-hidden />
          <span style={srOnly}>Search the log</span>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search the log" spellCheck={false} disabled={!hasRun} style={{ flex: 1, minWidth: 0, height: 24, padding: 0, border: 0, background: 'transparent', color: t.text, fontSize: 12.5, outline: 'none' }} />
        </label>
        {savedFile && <ShowSaved />}
        <ToolButton Icon={Copy} onClick={onCopy} disabled={!hasRun || !total}>
          Copy
        </ToolButton>
        <ToolButton Icon={Download} onClick={onSave} disabled={!hasRun || !total}>
          Save
        </ToolButton>
      </div>
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        {!hasRun ? (
          <Placeholder>{running ? 'Waiting for Salesforce…' : 'Press Run to see the debug log here. Debug only shows just your System.debug lines.'}</Placeholder>
        ) : !shown.length ? (
          <Placeholder>{q ? `Nothing in the log matches “${q}”.` : debugOnly ? 'No System.debug lines in this run. Turn off Debug only to see the whole log.' : 'The log is empty.'}</Placeholder>
        ) : debugOnly ? (
          <DebugLines entries={shown.slice(0, SHOW_ENTRIES)} onGoTo={onGoTo} />
        ) : (
          <FullLog entries={shown.slice(0, SHOW_ENTRIES)} />
        )}
        {shown.length > SHOW_ENTRIES && <Placeholder>Showing the first {SHOW_ENTRIES.toLocaleString()} lines. Search, copy or save to see the rest.</Placeholder>}
      </div>
    </div>
  );
}

const LEVEL_TONE: Record<string, 'red' | 'amber' | 'slate' | 'gray' | 'green'> = { ERROR: 'red', WARN: 'amber', INFO: 'slate', DEBUG: 'gray', FINE: 'gray', FINER: 'gray', FINEST: 'gray' };

/** System.debug lines: time, line, level and message. With `onGoTo`, the line is a button that goes there in the script. */
export function DebugLines({ entries, onGoTo }: { entries: LogEntry[]; onGoTo?: (l: number, c: number) => void }) {
  const { t, tone } = useUi();
  return (
    <ol style={{ listStyle: 'none', margin: 0, padding: '4px 0', fontSize: 12.5, userSelect: 'text', WebkitUserSelect: 'text' }}>
      {entries.map((e) => {
        const [bg, fg] = tone(LEVEL_TONE[e.level ?? 'DEBUG'] ?? 'gray');
        return (
          <li key={e.n} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '4px 12px', borderBottom: `1px solid ${t.divider}` }}>
            <span style={{ flex: '0 0 auto', width: 74, fontFamily: t.mono, fontSize: 11.5, lineHeight: '20px', color: t.text2 }}>{e.time}</span>
            {e.line !== null && !onGoTo ? (
              <span style={{ flex: '0 0 auto', width: 52, fontSize: 11.5, lineHeight: '20px', color: t.text2 }}>Line {e.line}</span>
            ) : e.line !== null && onGoTo ? (
              <button type="button" className="od-act" onClick={() => onGoTo(e.line ?? 1, 1)} title={`Go to line ${e.line}`} style={{ flex: '0 0 auto', width: 52, height: 20, padding: '0 4px', border: 0, borderRadius: 4, background: 'transparent', color: t.accentText, fontSize: 11.5, fontWeight: 600, textAlign: 'left' }}>
                Line {e.line}
              </button>
            ) : (
              <span style={{ flex: '0 0 auto', width: 52 }} />
            )}
            <span style={{ flex: '0 0 auto', minWidth: 50, height: 18, marginTop: 1, padding: '0 6px', boxSizing: 'border-box', borderRadius: 4, background: bg, color: fg, fontSize: 10.5, fontWeight: 700, lineHeight: '18px', textAlign: 'center', letterSpacing: '0.02em' }}>{e.level}</span>
            <span style={{ flex: '1 1 auto', minWidth: 0, fontFamily: t.mono, fontSize: 12.5, lineHeight: '20px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: t.text }}>{e.text}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The whole log, colored by event. `focus` scrolls to that entry and marks it. */
export function FullLog({ entries, focus }: { entries: LogEntry[]; focus?: number | null }) {
  const { t, dark } = useUi();
  const box = useRef<HTMLPreElement | null>(null);
  useEffect(() => {
    if (focus === null || focus === undefined) return;
    box.current?.querySelector(`[data-n="${focus}"]`)?.scrollIntoView({ block: 'center' });
  }, [focus, entries]);
  const color = (event: string | null) => {
    if (!event) return t.text2;
    if (event === 'USER_DEBUG') return t.accentText;
    if (event === 'EXCEPTION_THROWN' || event === 'FATAL_ERROR') return t.danger;
    if (event.startsWith('SOQL') || event.startsWith('SOSL')) return dark ? '#ffb27a' : '#a63a06';
    if (event.startsWith('DML')) return dark ? '#c4a7ff' : '#7a3fd6';
    if (event.startsWith('CALLOUT')) return dark ? '#80e3a2' : '#17663a';
    return t.text2;
  };
  return (
    <pre ref={box} style={{ margin: 0, padding: '8px 12px', fontFamily: t.mono, fontSize: 12, lineHeight: 1.55, color: t.text, userSelect: 'text', WebkitUserSelect: 'text', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {entries.map((e) => (
        <div key={e.n} data-n={e.n} style={{ background: e.n === focus ? t.selBg : e.event === 'FATAL_ERROR' || e.event === 'EXCEPTION_THROWN' ? (dark ? 'rgba(255,69,58,0.12)' : 'rgba(224,68,58,0.07)') : undefined, borderRadius: e.n === focus ? 4 : undefined }}>
          {e.time && <span style={{ color: t.text2 }}>{e.time} </span>}
          {e.event && <span style={{ color: color(e.event), fontWeight: e.event === 'USER_DEBUG' || e.event === 'FATAL_ERROR' ? 700 : 500 }}>{e.event}</span>}
          {e.event ? (e.text ? ` ${e.event === 'USER_DEBUG' ? `[${e.line ?? ''}] ${e.level} ${e.text}` : e.text}` : '') : <span style={{ color: t.text2 }}>{e.text}</span>}
        </div>
      ))}
    </pre>
  );
}
