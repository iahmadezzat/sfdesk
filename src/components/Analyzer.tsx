// The Code Analyzer page: scans a Salesforce DX project on this computer with Code
// Analyzer's engines (PMD, ESLint, RetireJS, Regex, Flow Scanner, Copy/Paste
// Detector, Graph Engine, ApexGuru and UI Bundle). People choose the engines, the
// rules, the files and the report files, change each engine's options, and read
// the violations with the code around them.

import { AlertTriangle, FileCode2, FolderOpen, FolderSearch, History, Plug, SlidersHorizontal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  CATEGORIES,
  ENGINES,
  REPORTS,
  SEVERITIES,
  changedOptions,
  cleanFolder,
  configInput,
  countsText,
  customSelectors,
  enginesOn,
  folderName,
  loadAnalyzerPrefs,
  missingNeed,
  needLabel,
  normalizeResults,
  normalizeRules,
  rememberProject,
  ruleChanges,
  runLine,
  selectedRules,
  selectors,
  targetProblem,
  validSelector,
  type AnalyzerPrefs,
  type EngineInfo,
  type EngineKey,
  type Project,
  type ReportKind,
  type Results,
  type RuleInfo,
  type Selection,
  type Severity,
} from '../lib/analyzer';
import { getBackend, type AnalyzerRunInput, type AnalyzerTools } from '../lib/backend';
import { errorText, isSfError } from '../lib/types';
import { useLinkedProject, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { EngineOptionsDialog, RulesDialog } from './AnalyzerDialogs';
import { EmptyIcon, ResultsPanel, useWidth, type Finished, type LeftOut } from './AnalyzerResults';
import { ErrorAlert, RunButton, useCopy, useHeaderPad, useRemembered } from './Page';
import { Badge, Tabs } from './Panels';
import { IconButton, PrimaryButton, SecondaryButton, Spinner, Switch, fieldStyle } from './ui';

const PLUGIN = '@salesforce/plugin-code-analyzer';
const JAVA_URL = 'https://adoptium.net/temurin/releases/';
const PYTHON_URL = 'https://www.python.org/downloads/';

export type RunState =
  | { state: 'idle' }
  | { state: 'running'; started: number; engines: EngineKey[]; project: string; prev: Finished | null }
  | { state: 'done'; done: Finished }
  | { state: 'error'; error: unknown; prev: Finished | null };

/** "~/Projects/dreamhouse" for a folder in the home folder. */
export function tilde(path: string, home: string | null): string {
  if (!home) return path;
  const h = home.replace(/[\\/]+$/, '');
  return path === h ? '~' : path.startsWith(`${h}/`) || path.startsWith(`${h}\\`) ? `~${path.slice(h.length)}` : path;
}

export function AnalyzerView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const [prefs, savePrefs] = useRemembered<AnalyzerPrefs>('sfdesk.analyzer', loadAnalyzerPrefs);
  const [tools, setTools] = useState<AnalyzerTools | null>(null);
  const [toolsError, setToolsError] = useState<unknown>(null);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<unknown>(null);
  const [home, setHome] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [run, setRun] = useState<RunState>({ state: 'idle' });
  const [tab, setTab] = useState<'setup' | 'results'>('setup');
  const [optionsFor, setOptionsFor] = useState<EngineKey | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rules, setRules] = useState<{ key: string; list: RuleInfo[] } | null>(null);
  const [pageRef, width] = useWidth();
  const pad = useHeaderPad(12);
  const started = useRef(false);
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const running = run.state === 'running';

  const checkTools = useCallback(async () => {
    setToolsError(null);
    try {
      const b = await getBackend();
      setTools(await b.analyzerTools());
    } catch (e) {
      setToolsError(e);
    }
  }, []);

  /** Reads a project folder. Remembers it once it's there. */
  const open = useCallback(
    async (raw: string) => {
      const path = cleanFolder(raw, home);
      if (!path) return;
      setOpening(path);
      setOpenError(null);
      try {
        const b = await getBackend();
        const p = await b.projectInspect(path);
        setProject(p);
        setChoosing(false);
        setRules(null);
        savePrefs((prev) => ({ project: p.path, recent: rememberProject(prev.recent, p.path) }));
        setRun((r) => (r.state === 'running' ? r : { state: 'idle' }));
        setTab('setup');
      } catch (e) {
        setOpenError(errorText(e));
      } finally {
        setOpening(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [home],
  );

  // The first visit checks the plugin, Java and Python, and opens the last project.
  useEffect(() => {
    if (!visible || started.current) return;
    started.current = true;
    checkTools();
    getBackend()
      .then((b) => b.homeDir())
      .then((h) => setHome(h))
      .catch(() => {});
  }, [visible, checkTools]);
  // The active connection's folder comes first; see its details on Connections.
  const linked = useLinkedProject();
  const reopened = useRef(false);
  useEffect(() => {
    const start = linked ?? prefs.project;
    if (!visible || reopened.current || !tools?.plugin || !start) return;
    reopened.current = true;
    open(start);
  }, [visible, tools, prefs.project, linked, open]);
  // Another connection with a folder became active after that.
  useEffect(() => {
    if (!reopened.current || !linked || running || linked === project?.path) return;
    open(linked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked]);

  // A folder dropped on the window, while this page shows and nothing runs.
  useEffect(() => {
    if (!visible || !tools?.plugin) return;
    let stop: (() => void) | null = null;
    let gone = false;
    getBackend()
      .then((b) =>
        b.onFileDrop((e) => {
          if (running || document.querySelector('[aria-modal="true"]')) return;
          if (e.type === 'over') setDragging(true);
          else if (e.type === 'leave') setDragging(false);
          else {
            setDragging(false);
            if (e.paths[0]) open(e.paths[0]);
          }
        }),
      )
      .then((un) => {
        if (gone) un();
        else stop = un;
      })
      .catch(() => {});
    return () => {
      gone = true;
      stop?.();
      setDragging(false);
    };
  }, [visible, tools?.plugin, running, open]);

  const useYml = !!project?.configFile && !prefs.skipYml.includes(project.path);
  const selection: Selection = { engines: prefs.engines, ruleSet: prefs.ruleSet, categories: prefs.categories, severities: prefs.severities, picked: prefs.picked, custom: prefs.custom };
  const sels = selectors(selection);
  const engines = enginesOn(selection);
  const files = (project && prefs.files[project.path]) || { only: false, targets: '' };
  const targets = files.only ? files.targets.split('\n').map((x) => x.trim()).filter(Boolean) : [];
  const config = useMemo(() => (useYml ? null : configInput(prefs.options, prefs.ignores.split('\n'), prefs.overrides)), [useYml, prefs.options, prefs.ignores, prefs.overrides]);
  // The rule list doesn't depend on rule changes, so it isn't read again for each one.
  const rulesConfig = useMemo(() => (useYml ? null : configInput(prefs.options, prefs.ignores.split('\n'), {})), [useYml, prefs.options, prefs.ignores]);
  const rulesKey = project ? `${project.path}|${JSON.stringify(rulesConfig)}` : '';
  const ruleList = rules && rules.key === rulesKey ? rules.list : null;
  const willRun = ruleList ? selectedRules(ruleList, selection, useYml ? {} : prefs.overrides) : null;

  const input: AnalyzerRunInput | null = project
    ? {
        workspace: project.path,
        selectors: sels,
        targets,
        targetOrg: engines.includes('apexguru') ? (active?.username ?? null) : null,
        includeFixes: prefs.fixes,
        includeSuggestions: prefs.suggestions,
        noSuppressions: prefs.noSuppressions,
        reports: prefs.reports,
        config,
      }
    : null;

  const problem = (() => {
    if (!project) return null;
    if (!sels.length) return 'Turn on at least one engine, or add rules.';
    const badSel = customSelectors(prefs.custom).find((x) => !validSelector(x));
    if (badSel) return `“${badSel}” isn’t a rule selector. Check it under Rules.`;
    if (files.only && !targets.length) return 'Add the files or folders to scan, or scan the whole project.';
    for (const x of targets) {
      const p = targetProblem(x);
      if (p) return `${x}: ${p}`;
    }
    if (engines.includes('apexguru') && !active) return 'ApexGuru needs an active connection. Choose one, or turn ApexGuru off.';
    return null;
  })();

  const start = async () => {
    if (!input || running || problem) return;
    const prev = run.state === 'done' ? run.done : run.state === 'error' ? run.prev : null;
    const name = project?.name ?? folderName(input.workspace);
    setRun({ state: 'running', started: Date.now(), engines, project: name, prev });
    setTab('results');
    try {
      const r = await act.track(runLine(input), (b) => b.analyzerRun(input));
      const out = (r.result ?? {}) as { results?: unknown; reports?: unknown; workspace?: unknown; skipped?: unknown };
      const results: Results = normalizeResults(out.results);
      const reports = Array.isArray(out.reports) ? out.reports.filter((x): x is string => typeof x === 'string') : [];
      const skipped = (Array.isArray(out.skipped) ? out.skipped : []).filter((x): x is LeftOut => !!x && typeof x.path === 'string' && typeof x.why === 'string');
      setRun({ state: 'done', done: { results, reports, skipped, ms: r.ms, at: Date.now(), workspace: typeof out.workspace === 'string' ? out.workspace : input.workspace, project: name, engines } });
    } catch (e) {
      if (isSfError(e) && e.kind === 'cancelled') {
        setRun(prev ? { state: 'done', done: prev } : { state: 'idle' });
        act.toast('Stopped the scan');
      } else setRun({ state: 'error', error: e, prev });
    }
  };
  const stop = () => {
    getBackend()
      .then((b) => b.analyzerCancel())
      .catch(() => {});
  };

  // Command-Return (Ctrl+Enter) runs, from anywhere on the page.
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(mac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      startRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, mac]);

  const install = async () => {
    setInstalling(true);
    setInstallError(null);
    try {
      await act.track(`sf plugins install ${PLUGIN}`, (b) => b.analyzerInstall());
      await checkTools();
      act.toast('Code Analyzer is installed');
    } catch (e) {
      setInstallError(e);
    } finally {
      setInstalling(false);
    }
  };

  const loadRules = useCallback(async () => {
    if (!project) return;
    const key = rulesKey;
    const ws = project.path;
    const line = `cd ${ws} && sf code-analyzer rules --workspace . --rule-selector all${rulesConfig ? ' --config-file code-analyzer.json' : ''}`;
    const r = await act.track(line, (b) => b.analyzerRules(ws, rulesConfig));
    const list = ((r.result ?? {}) as { rules?: unknown }).rules;
    setRules({ key, list: normalizeRules({ rules: list }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.path, rulesKey]);

  // ---------------------------------------------------------------------------

  const header = (
    <div data-tauri-drag-region style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: pad }}>
      <div data-tauri-drag-region style={{ flex: '1 1 260px', minWidth: 0 }}>
        <h1 style={{ margin: 0, fontSize: t.h1, lineHeight: 1.2, fontWeight: Number(t.h1w), letterSpacing: '-0.01em' }}>Code Analyzer</h1>
        <p style={{ margin: '3px 0 0', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: t.text2, minWidth: 0 }}>
          {project && !choosing ? (
            <>
              <span>Scans</span>
              <FolderOpen size={14} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', color: t.accentText }} />
              <strong style={{ fontWeight: 600, color: t.text, whiteSpace: 'nowrap' }}>{project.name}</strong>
              <span title={project.path} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                · {tilde(project.path, home)}
              </span>
            </>
          ) : (
            'Security, performance and quality checks for the code in a Salesforce project'
          )}
        </p>
      </div>
      {project && !choosing && tools?.plugin && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <RunButton running={running} onRun={start} onStop={stop} disabled={!!problem} label="Scan" title={problem ?? undefined} />
        </div>
      )}
    </div>
  );

  let body: ReactNode;
  if (!tools) {
    body = toolsError ? (
      <Centered>
        <ErrorAlert action={<SecondaryButton onClick={checkTools} style={{ height: 28, margin: '-4px -4px -4px 0', fontSize: 12.5 }}>Try again</SecondaryButton>}>Couldn’t check for Code Analyzer: {errorText(toolsError)}</ErrorAlert>
      </Centered>
    ) : (
      <Centered>
        <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: t.text2 }}>
          <Spinner size={13} />
          Checking for Code Analyzer…
        </span>
      </Centered>
    );
  } else if (!tools.plugin) {
    body = <InstallCard installing={installing} error={installError} onInstall={install} fromStore={s.fromStore} onRecheck={checkTools} />;
  } else if (!project || choosing) {
    body = (
      <ProjectPicker
        recent={prefs.recent}
        home={home}
        opening={opening}
        error={openError}
        onOpen={open}
        onForget={(p) => savePrefs((prev) => ({ recent: prev.recent.filter((x) => x !== p), project: prev.project === p ? null : prev.project }))}
        onCancel={project ? () => { setChoosing(false); setOpenError(null); } : null}
      />
    );
  } else {
    const wide = width >= 940;
    const setup = (
      <SetupPanel
        prefs={prefs}
        savePrefs={savePrefs}
        project={project}
        home={home}
        tools={tools}
        useYml={useYml}
        activeName={active?.name ?? null}
        willRun={willRun?.length ?? null}
        onChange={() => {
          setChoosing(true);
          setOpenError(null);
        }}
        onRefresh={() => open(project.path)}
        onOptions={setOptionsFor}
        onRules={() => setRulesOpen(true)}
        onGetJava={() => act.openUrl(JAVA_URL)}
        onGetPython={() => act.openUrl(PYTHON_URL)}
      />
    );
    const results = (
      <ResultsPanel
        run={run}
        project={project}
        input={input}
        problem={problem}
        showCommand={s.settings.showCommands}
        group={prefs.group}
        onGroup={(group) => savePrefs({ group })}
        onRun={start}
        onStop={stop}
        onOptions={setOptionsFor}
        engines={engines}
        ruleSet={prefs.ruleSet}
      />
    );
    const doneCount = run.state === 'done' ? run.done.results.total : undefined;
    body = wide ? (
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'grid', gridTemplateColumns: `${width >= 1280 ? 380 : 340}px minmax(0, 1fr)`, gap: 12, padding: '0 18px 14px' }}>
        {setup}
        {results}
      </div>
    ) : (
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10, padding: '0 18px 14px' }}>
        <Tabs
          label="Code Analyzer"
          value={tab}
          onChange={setTab}
          items={[
            { key: 'setup', label: 'Setup' },
            { key: 'results', label: running ? 'Scanning…' : 'Results', count: doneCount, tone: doneCount ? 'red' : undefined },
          ]}
          style={{ alignSelf: 'flex-start' }}
        />
        {tab === 'setup' ? setup : results}
      </div>
    );
  }

  return (
    <div ref={pageRef} style={{ position: 'relative', flex: '1 1 auto', minHeight: 0, display: visible ? 'flex' : 'none', flexDirection: 'column' }}>
      {header}
      {body}
      {dragging && <DropOverlay />}
      {optionsFor && (
        <EngineOptionsDialog
          engine={optionsFor}
          options={prefs.options}
          useYml={useYml}
          configFile={project?.configFile ?? null}
          onSave={(options) => {
            savePrefs({ options });
            setOptionsFor(null);
          }}
          onClose={() => setOptionsFor(null)}
        />
      )}
      {rulesOpen && project && (
        <RulesDialog
          rules={ruleList}
          onLoad={loadRules}
          selection={selection}
          overrides={prefs.overrides}
          useYml={useYml}
          configFile={project.configFile}
          onPicked={(picked) => savePrefs({ picked })}
          onOverrides={(overrides) => savePrefs({ overrides })}
          onCustom={(custom) => savePrefs({ custom })}
          onReset={() => savePrefs({ picked: [], overrides: {}, custom: '' })}
          onClose={() => setRulesOpen(false)}
        />
      )}
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px 18px', borderTop: '1px solid transparent' }}>{children}</div>;
}

function DropOverlay() {
  const { t } = useUi();
  return (
    <div aria-hidden style={{ position: 'absolute', inset: 10, zIndex: 8, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: t.cardRadius, border: `2px dashed ${t.accent}`, background: t.glassBgStrong, backdropFilter: t.glassBlur, WebkitBackdropFilter: t.glassBlur, color: t.accentText, pointerEvents: 'none' }}>
      <FolderSearch size={36} strokeWidth={1.6} />
      <strong style={{ fontSize: 15 }}>Drop to scan this folder</strong>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Before a project: installing the plugin, choosing the project
// ---------------------------------------------------------------------------

function InstallCard({ installing, error, onInstall, fromStore, onRecheck }: { installing: boolean; error: unknown; onInstall: () => void; fromStore: boolean; onRecheck: () => void }) {
  const { t } = useUi();
  const copy = useCopy();
  const line = `sf plugins install ${PLUGIN}`;
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '40px 18px', textAlign: 'center', borderTop: `1px solid ${t.divider}` }}>
      <EmptyIcon>
        <Plug size={28} strokeWidth={1.7} />
      </EmptyIcon>
      <strong style={{ fontSize: 16 }}>Install Code Analyzer</strong>
      <span style={{ maxWidth: 460, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
        Code Analyzer is Salesforce’s plugin for the sf CLI that checks your code with PMD, ESLint, RetireJS, Flow Scanner and more.{' '}
        {fromStore ? 'Install it once from a terminal, and sfDesk uses it from then on.' : 'sfDesk installs it for you, and uses it from then on.'}
      </span>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, maxWidth: 460 }}>
        {ENGINES.map((e) => (
          <Badge key={e.key} tone="slate">
            {e.label}
          </Badge>
        ))}
      </div>
      {fromStore ? (
        // The Store copy's own writes to AppData stay inside the package, so a plugin it
        // installed would be missing in the terminal. Installed there, both see it.
        <>
          <code style={{ maxWidth: '100%', padding: '6px 10px', borderRadius: 6, background: t.codeBg, fontFamily: t.mono, fontSize: 12, overflowWrap: 'anywhere' }}>{line}</code>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
            <PrimaryButton onClick={() => copy(line, 'the install command')}>Copy command</PrimaryButton>
            <SecondaryButton onClick={onRecheck}>I've installed it</SecondaryButton>
          </div>
        </>
      ) : (
        <PrimaryButton onClick={onInstall} disabled={installing} style={{ marginTop: 4 }}>
          {installing && <Spinner size={13} color="#ffffff" />}
          {installing ? 'Installing… this takes a minute or two' : 'Install Code Analyzer'}
        </PrimaryButton>
      )}
      {error !== null && (
        <div style={{ width: 'min(520px, 100%)', textAlign: 'left' }}>
          <ErrorAlert>{errorText(error)}</ErrorAlert>
        </div>
      )}
    </div>
  );
}

function ProjectPicker({ recent, home, opening, error, onOpen, onForget, onCancel }: { recent: string[]; home: string | null; opening: string | null; error: string | null; onOpen: (path: string) => void; onForget: (path: string) => void; onCancel: (() => void) | null }) {
  const { t, mac } = useUi();
  const [path, setPath] = useState('');
  const [picking, setPicking] = useState(false);
  const choose = async () => {
    setPicking(true);
    try {
      const b = await getBackend();
      const p = await b.pickFolder('Choose a Salesforce project folder', recent[0] ? recent[0].replace(/[\\/][^\\/]*$/, '') : home);
      if (p) onOpen(p);
    } catch {
      /* the person can still paste a path */
    } finally {
      setPicking(false);
    }
  };
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', borderTop: `1px solid ${t.divider}` }}>
      <div style={{ maxWidth: 560, margin: '0 auto', padding: '36px 18px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center' }}>
          {onCancel && (
            <div style={{ alignSelf: 'stretch', display: 'flex' }}>
              <SecondaryButton onClick={onCancel} style={{ height: 28, padding: '0 12px', fontSize: 12.5 }}>
                Cancel
              </SecondaryButton>
            </div>
          )}
          <EmptyIcon>
            <FolderSearch size={28} strokeWidth={1.7} />
          </EmptyIcon>
          <strong style={{ fontSize: 16 }}>Choose a project to scan</strong>
          <span style={{ maxWidth: 440, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>Code Analyzer reads a Salesforce DX project on this computer: Apex, triggers, Lightning web components, Aura, Visualforce, flows and JavaScript.</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '22px 16px', borderRadius: t.cardRadius, border: `1.5px dashed ${t.divider}`, background: t.fieldBg }}>
          <PrimaryButton onClick={choose} disabled={picking || !!opening}>
            {picking || opening ? <Spinner size={13} color="#ffffff" /> : <FolderOpen size={15} strokeWidth={2} aria-hidden />}
            {opening ? 'Opening…' : 'Choose folder…'}
          </PrimaryButton>
          <span style={{ fontSize: 12.5, color: t.text2 }}>or drop the project folder here</span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (path.trim()) onOpen(path);
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
        >
          <label htmlFor="od-an-path" style={{ fontSize: 12.5, fontWeight: 600 }}>
            Or paste its path
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input id="od-an-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder={mac ? '/Users/you/Projects/my-app' : 'C:\\Users\\you\\Projects\\my-app'} spellCheck={false} autoComplete="off" style={{ ...fieldStyle(t), flex: 1, fontFamily: t.mono, fontSize: 12.5 }} />
            <SecondaryButton type="submit" disabled={!path.trim() || !!opening}>
              Open
            </SecondaryButton>
          </div>
        </form>

        {error && <ErrorAlert>{error}</ErrorAlert>}

        {recent.length > 0 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, color: t.text2 }}>
              <History size={13} strokeWidth={2} aria-hidden />
              Recent projects
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
              {recent.map((p, i) => (
                <div key={p} style={{ display: 'flex', alignItems: 'center', borderTop: i ? `1px solid ${t.divider}` : undefined }}>
                  <button type="button" className="od-row" onClick={() => onOpen(p)} disabled={!!opening} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', border: 0, background: 'transparent', color: t.text, textAlign: 'left' }}>
                    {opening === p ? <Spinner size={14} /> : <FolderOpen size={16} strokeWidth={1.8} aria-hidden style={{ flex: '0 0 auto', color: t.accentText }} />}
                    <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <strong style={{ fontSize: 13, fontWeight: 600 }}>{folderName(p)}</strong>
                      <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tilde(p, home)}</span>
                    </span>
                  </button>
                  <IconButton label={`Forget ${folderName(p)}`} title="Remove from this list" onClick={() => onForget(p)} style={{ width: 28, height: 28, marginRight: 8 }}>
                    <X size={13} strokeWidth={2.2} />
                  </IconButton>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The setup column
// ---------------------------------------------------------------------------

function SetupSection({ title, aside, action, children, first }: { title: string; aside?: ReactNode; action?: ReactNode; children: ReactNode; first?: boolean }) {
  const { t } = useUi();
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 14px 16px', borderTop: first ? undefined : `1px solid ${t.divider}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 20 }}>
        <h2 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>{title}</h2>
        {aside && <span style={{ fontSize: 12, color: t.text2 }}>{aside}</span>}
        <span style={{ flex: 1 }} />
        {action}
      </div>
      {children}
    </section>
  );
}

/** A small label above a group of controls. */
function Label({ children, id }: { children: ReactNode; id?: string }) {
  const { t } = useUi();
  return (
    <span id={id} style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
      {children}
    </span>
  );
}

/** A toggle shaped like a chip, for categories, severities and report files. */
function ChipToggle({ on, onClick, children, title, dot }: { on: boolean; onClick: () => void; children: ReactNode; title?: string; dot?: string }) {
  const { t, selBg } = useUi();
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={title}
      style={{
        height: 26,
        padding: '0 10px',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        borderRadius: 999,
        border: `1px solid ${on ? t.accent : t.divider}`,
        background: on ? selBg : t.fieldBg,
        color: on ? t.accentText : t.text,
        fontSize: 12.5,
        fontWeight: on ? 600 : 500,
        whiteSpace: 'nowrap',
      }}
    >
      {dot && <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: dot }} />}
      {children}
    </button>
  );
}

const textArea = (t: ReturnType<typeof useUi>['t']): CSSProperties => ({ ...fieldStyle(t), height: 'auto', minHeight: 64, padding: '7px 10px', fontFamily: t.mono, fontSize: 12, lineHeight: 1.5, resize: 'vertical' });

function SetupPanel({
  prefs,
  savePrefs,
  project,
  home,
  tools,
  useYml,
  activeName,
  willRun,
  onChange,
  onRefresh,
  onOptions,
  onRules,
  onGetJava,
  onGetPython,
}: {
  prefs: AnalyzerPrefs;
  savePrefs: (p: Partial<AnalyzerPrefs> | ((prev: AnalyzerPrefs) => Partial<AnalyzerPrefs>)) => void;
  project: Project;
  home: string | null;
  tools: AnalyzerTools;
  useYml: boolean;
  activeName: string | null;
  willRun: number | null;
  onChange: () => void;
  onRefresh: () => void;
  onOptions: (e: EngineKey) => void;
  onRules: () => void;
  onGetJava: () => void;
  onGetPython: () => void;
}) {
  const { t, tone } = useUi();
  const on = ENGINES.filter((e) => prefs.engines[e.key]).length;
  const changed = changedOptions(prefs.options);
  const changes = ruleChanges(prefs);
  const files = prefs.files[project.path] ?? { only: false, targets: '' };
  const setFiles = (patch: Partial<typeof files>) => savePrefs((p) => ({ files: { ...p.files, [project.path]: { ...(p.files[project.path] ?? { only: false, targets: '' }), ...patch } } }));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const sfdx = project.sfdx;
  const changeText = [changes.added && `${changes.added} added`, changes.off && `${changes.off} turned off`, changes.severity && `${changes.severity} with a new severity`, changes.custom && `${changes.custom} selector${changes.custom === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
  const targetLines = files.targets.split('\n').map((x) => x.trim()).filter(Boolean);
  const badTargets = targetLines.map((x) => ({ x, p: targetProblem(x) })).filter((x) => x.p);

  return (
    <div style={{ minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
      {/* The project */}
      <SetupSection
        first
        title="Project"
        action={
          <SecondaryButton onClick={onChange} style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}>
            Change…
          </SecondaryButton>
        }
      >
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <span aria-hidden style={{ flex: '0 0 auto', width: 36, height: 36, borderRadius: 9, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
            <FileCode2 size={19} strokeWidth={1.8} />
          </span>
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{project.name}</strong>
            <span title={project.path} style={{ fontSize: 12, color: t.text2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {tilde(project.path, home)}
            </span>
            <span style={{ fontSize: 12, lineHeight: 1.45, color: t.text }}>
              {countsText(project.counts)}
              {project.partial && <span style={{ color: t.text2 }}> (a big project: counted the first files)</span>}
            </span>
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {sfdx ? (
            <>
              {sfdx.sourceApiVersion && <Badge tone="slate">API {sfdx.sourceApiVersion}</Badge>}
              {sfdx.namespace && <Badge tone="slate">Namespace {sfdx.namespace}</Badge>}
              <Badge tone="slate">
                {sfdx.packageDirectories.length} package folder{sfdx.packageDirectories.length === 1 ? '' : 's'}
              </Badge>
            </>
          ) : (
            <Badge tone="amber" title="Code Analyzer still scans it, as plain files.">
              No sfdx-project.json
            </Badge>
          )}
          {project.eslintConfig && <Badge tone="slate">{project.eslintConfig}</Badge>}
          <button type="button" className="od-act" onClick={onRefresh} style={{ height: 20, padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12 }}>
            Read again
          </button>
        </div>
        {project.configFile && (
          <div style={{ marginTop: -4 }}>
            <Switch
              on={useYml}
              onClick={() => savePrefs((p) => ({ skipYml: useYml ? [...p.skipYml, project.path] : p.skipYml.filter((x) => x !== project.path) }))}
              title={`Use ${project.configFile}`}
              hint={useYml ? 'The project’s own settings. Engine options and rule changes made here are set aside.' : 'Off: sfDesk’s engine options and rule changes are used instead.'}
            />
          </div>
        )}
      </SetupSection>

      {/* Engines */}
      <SetupSection title="Engines" aside={`${on} of ${ENGINES.length} on`}>
        <div role="group" aria-label="Engines" style={{ display: 'flex', flexDirection: 'column', gap: 2, margin: '0 -6px' }}>
          {ENGINES.map((e) => (
            <EngineRow
              key={e.key}
              e={e}
              on={prefs.engines[e.key]}
              onToggle={() => savePrefs((p) => ({ engines: { ...p.engines, [e.key]: !p.engines[e.key] } }))}
              missing={missingNeed(e, tools, !!activeName)}
              versionText={e.needs === 'java' ? (tools.java ? `Java ${tools.java}` : null) : e.needs === 'python' ? (tools.python ? `Python ${tools.python}` : null) : e.needs === 'org' ? activeName : null}
              changed={useYml ? 0 : (changed[e.key] ?? 0)}
              onOptions={hasOptions(e.key) ? () => onOptions(e.key) : null}
              onGet={e.needs === 'java' ? onGetJava : e.needs === 'python' ? onGetPython : null}
            />
          ))}
        </div>
      </SetupSection>

      {/* Rules */}
      <SetupSection title="Rules" aside={willRun !== null ? `${willRun.toLocaleString()} will run` : undefined}>
        <Tabs
          label="Rule set"
          value={prefs.ruleSet}
          onChange={(ruleSet) => savePrefs({ ruleSet })}
          items={[
            { key: 'recommended', label: 'Recommended' },
            { key: 'all', label: 'All rules' },
          ]}
          style={{ alignSelf: 'flex-start' }}
        />
        <span style={{ marginTop: -4, fontSize: 12, lineHeight: 1.45, color: t.text2 }}>{prefs.ruleSet === 'recommended' ? 'The rules Salesforce recommends for every project.' : 'Every rule of the engines that are on. Expect many more violations.'}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Label id="od-an-cats">Categories{prefs.categories.length ? '' : ': all'}</Label>
          <div role="group" aria-labelledby="od-an-cats" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {CATEGORIES.map((c) => (
              <ChipToggle key={c.tag} on={prefs.categories.includes(c.tag)} title={c.hint} onClick={() => savePrefs((p) => ({ categories: toggle(p.categories, c.tag) }))}>
                {c.label}
              </ChipToggle>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Label id="od-an-sev">Severity{prefs.severities.length ? '' : ': all'}</Label>
          <div role="group" aria-labelledby="od-an-sev" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {SEVERITIES.map((x) => (
              <ChipToggle key={x.n} on={prefs.severities.includes(x.n)} dot={tone(x.tone)[2]} onClick={() => savePrefs((p) => ({ severities: toggle(p.severities, x.n as Severity).sort() }))}>
                {x.label}
              </ChipToggle>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <SecondaryButton onClick={onRules} style={{ height: 28, padding: '0 12px 0 10px', fontSize: 12.5 }}>
            <SlidersHorizontal size={13} strokeWidth={2} aria-hidden />
            Choose rules…
          </SecondaryButton>
          <span style={{ fontSize: 12, color: t.text2 }}>{changeText || 'Add, turn off or re-rate single rules'}</span>
        </div>
      </SetupSection>

      {/* Files */}
      <SetupSection title="Files">
        <Tabs
          label="Files to scan"
          value={files.only ? 'some' : 'all'}
          onChange={(v) => setFiles({ only: v === 'some' })}
          items={[
            { key: 'all', label: 'Whole project' },
            { key: 'some', label: 'Only some' },
          ]}
          style={{ alignSelf: 'flex-start' }}
        />
        {files.only && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="od-an-targets">
              <Label>Files, folders or patterns, one per line</Label>
            </label>
            <textarea id="od-an-targets" value={files.targets} onChange={(e) => setFiles({ targets: e.target.value })} placeholder={'force-app/main/default/classes\n**/*Controller.cls'} spellCheck={false} rows={3} style={textArea(t)} />
            {badTargets.length > 0 ? (
              <span role="alert" style={{ fontSize: 12, color: tone('red')[1] }}>
                {badTargets[0].x}: {badTargets[0].p}
              </span>
            ) : (
              <span style={{ fontSize: 12, color: t.text2 }}>Paths start at the project folder.</span>
            )}
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="od-an-ignores">
            <Label>Skip these, one pattern per line</Label>
          </label>
          <textarea id="od-an-ignores" value={prefs.ignores} onChange={(e) => savePrefs({ ignores: e.target.value })} disabled={useYml} placeholder="**/staticresources/**" spellCheck={false} rows={3} style={{ ...textArea(t), opacity: useYml ? 0.55 : 1 }} />
          {useYml && <span style={{ fontSize: 12, color: t.text2 }}>Set aside while the project’s {project.configFile} is in use.</span>}
        </div>
      </SetupSection>

      {/* What results include */}
      <SetupSection title="Results include">
        <div style={{ display: 'flex', flexDirection: 'column', marginTop: -6 }}>
          <Switch on={prefs.fixes} onClick={() => savePrefs({ fixes: !prefs.fixes })} title="Fixes" hint="The code change that fixes a violation, where a rule has one" />
          <Switch on={prefs.suggestions} onClick={() => savePrefs({ suggestions: !prefs.suggestions })} title="Suggestions" hint="Advice on how to fix it" />
          <Switch on={prefs.noSuppressions} onClick={() => savePrefs({ noSuppressions: !prefs.noSuppressions })} title="Suppressed violations" hint="Also report code marked NOPMD, @SuppressWarnings or code-analyzer-suppress" />
        </div>
      </SetupSection>

      {/* Report files */}
      <SetupSection title="Report files" aside={prefs.reports.length ? 'saved to Downloads' : 'none'}>
        <div role="group" aria-label="Report files" style={{ display: 'flex', flexDirection: 'column', gap: 2, margin: '-4px -6px 0' }}>
          {REPORTS.map((r) => (
            <ReportRow key={r.kind} kind={r.kind} label={r.label} hint={r.hint} on={prefs.reports.includes(r.kind)} onToggle={() => savePrefs((p) => ({ reports: REPORTS.map((x) => x.kind).filter((k) => (k === r.kind ? !p.reports.includes(k) : p.reports.includes(k))) }))} />
          ))}
        </div>
      </SetupSection>
    </div>
  );
}

const hasOptions = (k: EngineKey) => k !== 'retire-js' && k !== 'uibundle';

function EngineRow({ e, on, onToggle, missing, versionText, changed, onOptions, onGet }: { e: EngineInfo; on: boolean; onToggle: () => void; missing: string | null; versionText: string | null; changed: number; onOptions: (() => void) | null; onGet: (() => void) | null }) {
  const { t, tone } = useUi();
  const id = `od-an-eng-${e.key}`;
  const [, warnFg] = tone('amber');
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4, padding: '7px 6px', borderRadius: 8 }}>
      <input id={id} type="checkbox" checked={on} onChange={onToggle} style={{ flex: '0 0 auto', margin: '2px 8px 0 2px', width: 15, height: 15, accentColor: t.accent }} />
      <label htmlFor={id} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2, cursor: 'default' }}>
        <span style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <strong style={{ fontSize: 13, fontWeight: 600 }}>{e.label}</strong>
          {e.slow && (
            <Badge tone="gray" title="Follows every path through your code, so it takes much longer than the others.">
              Slow
            </Badge>
          )}
          {e.needs && !missing && versionText && (
            <span title={e.needs === 'org' ? 'Runs in the active connection' : undefined} style={{ fontSize: 11.5, color: t.text2 }}>
              {e.needs === 'org' ? `Uses ${versionText}` : versionText}
            </span>
          )}
        </span>
        <span title={`Reads ${e.reads}`} style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>
          {e.about}
        </span>
        {missing && on && (
          <span style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 12, color: warnFg }}>
            <AlertTriangle size={12} strokeWidth={2.2} aria-hidden />
            {missing}
            {onGet && (
              <button type="button" onClick={onGet} style={{ padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12, textDecoration: 'underline' }}>
                Get {needLabel(e.needs!).replace('+', '')}
              </button>
            )}
          </span>
        )}
      </label>
      {onOptions && (
        <IconButton label={`${e.label} options`} title={changed ? `${e.label} options: ${changed} changed` : `${e.label} options`} onClick={onOptions} style={{ position: 'relative', flex: '0 0 auto', width: 26, height: 26 }}>
          <SlidersHorizontal size={14} strokeWidth={2} />
          {changed > 0 && <span aria-hidden style={{ position: 'absolute', top: 3, right: 3, width: 6, height: 6, borderRadius: '50%', background: t.accent }} />}
        </IconButton>
      )}
    </div>
  );
}

function ReportRow({ kind, label, hint, on, onToggle }: { kind: ReportKind; label: string; hint: string; on: boolean; onToggle: () => void }) {
  const { t } = useUi();
  const id = `od-an-rep-${kind}`;
  return (
    <label htmlFor={id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', borderRadius: 8 }}>
      <input id={id} type="checkbox" checked={on} onChange={onToggle} style={{ flex: '0 0 auto', margin: 0, width: 15, height: 15, accentColor: t.accent }} />
      <span style={{ flex: '0 0 44px', fontSize: 12.5, fontWeight: 600 }}>{label}</span>
      <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: t.text2 }}>{hint}</span>
    </label>
  );
}
