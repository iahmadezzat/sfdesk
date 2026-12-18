// The Deploy & Retrieve page: pick components from the project or the org (or
// open a package.xml), compare them with the org file by file, then deploy or
// validate them, or retrieve them into the project. A third tab shows the
// org's deployments from any tool (DeployStatus.tsx).

import { ArrowLeftRight, CloudDownload, CloudUpload, Copy, Eraser, FileCode2, FolderOpen, PanelLeftClose, PanelLeftOpen, RefreshCw, Rocket, Square, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { folderName, type Project } from '../lib/analyzer';
import type { CompareInput, DeployInput, RetrieveInput } from '../lib/backend';
import { getBackend } from '../lib/backend';
import {
  NOT_LOOKED,
  PROFILE_NOTE,
  TEST_LEVELS,
  apiVersion,
  deployFinished,
  fromItems,
  keepFailures,
  lookForFailures,
  lookedForFailures,
  manifestXml,
  normalizeComparison,
  normalizeDeploy,
  normalizeInventory,
  normalizeMembers,
  normalizeRetrieve,
  normalizeSides,
  normalizeTestFailures,
  normalizeTypes,
  parseTests,
  pickedCount,
  pickedItems,
  quickDeployable,
  retrieveCounts,
  typeLabel,
  validTestName,
  withoutType,
  type Comparison,
  type DeployInfo,
  type Direction,
  type FileSides,
  type Item,
  type Member,
  type MetaType,
  type Picked,
  type RetrieveResult,
  type TestLevel,
} from '../lib/deploy';
import { errorText, isSfError, type Org, type ProductionOrg } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { cmd, useRequest, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { useWidth } from './AnalyzerResults';
import { tilde } from './Analyzer';
import { Footer, Modal, Note } from './Dialogs';
import { CompareSummary, DeployDetails, DeployHeadline, DiffView, FileList, Picker, ProjectError, RetrieveDetails, membersFrom, type TypeNode } from './DeployParts';
import { EDITABLE, EditPanel, asTyped, fileName, isDirty, type EditableKind, type OpenFile } from './DeployEdit';
import { DeployStatusView, QuickDeploy, useCancelDeploy } from './DeployStatus';
import { savedProject, useProject } from './Packages';
import { ErrorAlert, MenuButton, NoConnection, PageShell, Placeholder, RunError, useCopy, useRemembered } from './Page';
import { Tabs } from './Panels';
import { Toggle } from './OrgInfoParts';
import { CloseButton, CmdLine, IconButton, PrimaryButton, SecondaryButton, Spinner, Switch, fieldStyle } from './ui';

const POLL_MS = 3000;

type Tab = 'deploy' | 'retrieve' | 'status';
type Panel = 'picked' | 'compare' | 'result' | 'edit';

interface Prefs {
  tab: Tab;
  project: string | null;
  recent: string[];
  source: 'project' | 'org';
  testLevel: TestLevel;
  tests: string;
  ignoreWarnings: boolean;
  showSame: boolean;
}

function loadPrefs(raw: unknown): Prefs {
  const r = (raw ?? {}) as Partial<Prefs>;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    tab: r.tab === 'retrieve' || r.tab === 'status' ? r.tab : 'deploy',
    project: typeof r.project === 'string' ? r.project : null,
    recent: strs(r.recent).slice(0, 8),
    source: r.source === 'org' ? 'org' : 'project',
    testLevel: TEST_LEVELS.some((l) => l.value === r.testLevel) ? (r.testLevel as TestLevel) : 'default',
    tests: typeof r.tests === 'string' ? r.tests.slice(0, 4000) : '',
    ignoreWarnings: r.ignoreWarnings === true,
    showSame: r.showSame === true,
  };
}

/** The project of Packages or Code Analyzer, offered when this page has none yet. */
const otherProject = () => savedProject('sfdesk.packages') ?? savedProject('sfdesk.analyzer');

type Job =
  | { kind: 'deploy'; org: string; id: string; info: DeployInfo | null; details: boolean; error: unknown; startedAt: number }
  | { kind: 'retrieve'; org: string; running: boolean; result: RetrieveResult | null; error: unknown; startedAt: number; count: number };

interface Compared {
  key: string;
  dir: Direction;
  org: string;
  data: Comparison;
}

export function DeployView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const copy = useCopy();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const org = active?.username ?? null;
  const orgRef = useRef(org);
  orgRef.current = org;
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.deploy', loadPrefs);
  const { project, opening, error: projectError, open: openProject } = useProject(prefs, savePrefs, otherProject);
  const [pageRef, width] = useWidth();
  const tab = prefs.tab;
  const dir: Direction = tab === 'retrieve' ? 'retrieve' : 'deploy';

  const [picked, setPicked] = useState<Picked>({});
  const [panel, setPanel] = useState<Panel>('picked');
  const [pickerHidden, setPickerHidden] = useState(false);
  const [dialog, setDialog] = useState<'deploy' | 'retrieve' | 'save' | 'deployFile' | null>(null);
  // An Apex file open to edit, and what to do once unsaved edits may be dropped.
  const [editing, setEditing] = useState<OpenFile | null>(null);
  const [readingFile, setReadingFile] = useState<string | null>(null);
  const [askDiscard, setAskDiscard] = useState<(() => void) | null>(null);
  const [statusRefresh, setStatusRefresh] = useState(0);
  const [statusFocus, setStatusFocus] = useState<{ id: string; n: number } | null>(null);
  const [runningCount, setRunningCount] = useState(0);

  // What the project holds.
  const [inventory, setInventory] = useState<{ path: string; items: Item[]; dirs: string[] } | null>(null);
  const [inventoryError, setInventoryError] = useState<unknown>(null);
  const [loadingInventory, setLoadingInventory] = useState(false);
  const [manifests, setManifests] = useState<string[]>([]);
  // What the org holds: its types, and each type's members once opened.
  const [types, setTypes] = useState<{ org: string; list: MetaType[] } | null>(null);
  const [typesError, setTypesError] = useState<unknown>(null);
  const [loadingTypes, setLoadingTypes] = useState(false);
  const [members, setMembers] = useState<{ org: string; map: Record<string, { list: Member[] | null; loading: boolean; error: unknown }> }>({ org: '', map: {} });

  const [compared, setCompared] = useState<Compared | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<unknown>(null);
  const [current, setCurrent] = useState<number | null>(null);
  const [sides, setSides] = useState<{ id: number; index: number; data: FileSides | null; error: unknown } | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [now, setNow] = useState(Date.now());

  const projectPath = project?.path ?? null;
  const version = apiVersion(project?.sfdx?.sourceApiVersion);
  const items = useMemo(() => pickedItems(picked), [picked]);
  const count = pickedCount(picked);
  const compareKey = JSON.stringify([org, projectPath, dir, items, version]);
  const stale = !!compared && compared.key !== compareKey;

  // ---- loading what there is to pick -------------------------------------------------

  const loadInventory = useCallback(async () => {
    if (!projectPath) return;
    const path = projectPath;
    setLoadingInventory(true);
    setInventoryError(null);
    try {
      const b = await getBackend();
      const r = await act.track(cmd.deployInventory(path), () => b.deployInventory(path));
      const inv = normalizeInventory(r.result);
      setInventory({ path, items: inv.items, dirs: inv.packageDirs });
    } catch (e) {
      setInventoryError(e);
    } finally {
      setLoadingInventory(false);
    }
    getBackend()
      .then((b) => b.manifestList(path))
      .then(setManifests)
      .catch(() => setManifests([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath]);

  const loadTypes = useCallback(async () => {
    if (!active) return;
    const who = active.username;
    setLoadingTypes(true);
    setTypesError(null);
    try {
      const r = await act.tool(active, cmd.metadataTypes(active.target), (b, target) => b.metadataTypes(target));
      if (orgRef.current === who) setTypes({ org: who, list: normalizeTypes(r.result).types });
    } catch (e) {
      if (orgRef.current === who) setTypesError(e);
    } finally {
      setLoadingTypes(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.username]);

  const loadMembers = useCallback(
    async (type: string): Promise<Member[] | null> => {
      if (!active) return null;
      const who = active.username;
      setMembers((m) => ({ org: who, map: { ...(m.org === who ? m.map : {}), [type]: { list: null, loading: true, error: null } } }));
      try {
        const r = await act.tool(active, cmd.metadataMembers(active.target, type), (b, target) => b.metadataMembers(target, type), true);
        const list = normalizeMembers(r.result);
        setMembers((m) => (m.org === who ? { org: who, map: { ...m.map, [type]: { list, loading: false, error: null } } } : m));
        return list;
      } catch (e) {
        setMembers((m) => (m.org === who ? { org: who, map: { ...m.map, [type]: { list: null, loading: false, error: e } } } : m));
        return null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active?.username],
  );

  // ---- editing Apex ------------------------------------------------------------------

  /** Runs `then` now, or after asking when the open file has unsaved edits. */
  const leaveEdits = (then: () => void) => {
    if (editing && isDirty(editing)) setAskDiscard(() => then);
    else then();
  };

  const editFile = (kind: string, name: string) => {
    if (!projectPath || !EDITABLE.includes(kind)) return;
    if (editing && editing.kind === kind && editing.name.toLowerCase() === name.toLowerCase()) {
      setPanel('edit');
      return;
    }
    const path = projectPath;
    leaveEdits(async () => {
      setReadingFile(name);
      try {
        const b = await getBackend();
        const r = await b.deploySourceRead(path, kind, name);
        setEditing({ kind: kind as EditableKind, name, path: r.path, base: r.text, text: asTyped(r.text) });
        setPanel('edit');
      } catch (e) {
        act.toast(errorText(e), 'error');
      } finally {
        setReadingFile(null);
      }
    });
  };

  const closeFile = () =>
    leaveEdits(() => {
      setEditing(null);
      setPanel((p) => (p === 'edit' ? 'picked' : p));
    });

  // Another project: its files aren't this one's.
  useEffect(() => {
    if (editing && !isDirty(editing)) {
      setEditing(null);
      setPanel((p) => (p === 'edit' ? 'picked' : p));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath]);

  useEffect(() => {
    if (visible && tab !== 'status' && projectPath && inventory?.path !== projectPath && !loadingInventory) loadInventory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, tab, projectPath]);

  const source = prefs.source;
  useEffect(() => {
    if (visible && tab !== 'status' && source === 'org' && active && types?.org !== active.username && !loadingTypes) loadTypes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, tab, source, active?.username]);

  // Another connection: the org's lists and the comparison no longer apply.
  useEffect(() => {
    setCompared(null);
    setCurrent(null);
    setSides(null);
    setCompareError(null);
  }, [org]);

  useRequest('deploy', (r) => {
    if (r.what === 'deployStatus') savePrefs({ tab: 'status' });
  });

  // ---- comparing ---------------------------------------------------------------------

  const compare = async () => {
    if (!active || !projectPath || !items.length) return;
    const who = active.username;
    const key = compareKey;
    const input: CompareInput = { project: projectPath, target: who, items, version, direction: dir, tracks: active.tracksSource };
    setPanel('compare');
    setComparing(true);
    setCompareError(null);
    setCurrent(null);
    setSides(null);
    if (width < 1180) setPickerHidden(true);
    try {
      const r = await act.tool(active, cmd.deployCompare(active.target, projectPath), (b) => b.deployCompare(input));
      if (orgRef.current !== who) return;
      const data = normalizeComparison(r.result);
      setCompared({ key, dir: input.direction, org: who, data });
      const first = data.files.findIndex((f) => f.state !== 'same');
      if (first >= 0) openFile(data.id, first);
    } catch (e) {
      if (!(isSfError(e) && e.kind === 'cancelled')) setCompareError(e);
    } finally {
      setComparing(false);
    }
  };

  const openFile = async (id: number, index: number) => {
    setCurrent(index);
    setSides({ id, index, data: null, error: null });
    try {
      const b = await getBackend();
      const data = normalizeSides(await b.deployCompareFile(id, index));
      setSides((p) => (p && p.id === id && p.index === index ? { ...p, data } : p));
    } catch (e) {
      setSides((p) => (p && p.id === id && p.index === index ? { ...p, error: e } : p));
    }
  };

  // The org's copies go when the page closes the comparison.
  useEffect(
    () => () => {
      getBackend()
        .then((b) => b.deployCompareClose())
        .catch(() => {});
    },
    [],
  );

  // ---- deploys and retrieves ---------------------------------------------------------

  const following = job?.kind === 'deploy' && !job.details && job.error === null ? job.id : null;
  useEffect(() => {
    if (!following || !active || job?.org !== active.username) return;
    let stop = false;
    let timer = 0;
    const id = following;
    let look = NOT_LOOKED;
    let looking = false;
    const step = async () => {
      try {
        const r = await act.tool(active, cmd.deployStatus(active.target, id, false), (b, target) => b.deployStatus(target, id, false), true);
        if (stop) return;
        const info = normalizeDeploy(r.result);
        if (!deployFinished(info.status)) {
          setJob((j) => (j?.kind === 'deploy' && j.id === id ? { ...j, info: keepFailures(info, j.info) } : j));
          // A test failed since the last look: find which, so it shows while
          // the rest still run. The status checks go on meanwhile.
          if (!looking && info.started && lookForFailures(info, look)) {
            looking = true;
            const since = info.started;
            act
              .tool(active, cmd.deployTestFailures(active.target), (b, target) => b.deployTestFailures(target, since), true)
              .then((f) => normalizeTestFailures(f.result))
              .catch(() => null)
              .then((found) => {
                looking = false;
                look = lookedForFailures(info, found, look);
                if (stop || !found?.length) return;
                setJob((j) => (j?.kind === 'deploy' && j.id === id && j.info && !deployFinished(j.info.status) ? { ...j, info: { ...j.info, testFailures: found } } : j));
              });
          }
          timer = window.setTimeout(step, POLL_MS);
          return;
        }
        // Over: read what happened, component by component.
        const full = await act.tool(active, cmd.deployStatus(active.target, id, true), (b, target) => b.deployStatus(target, id, true), true).catch(() => r);
        if (stop) return;
        const done = normalizeDeploy(full.result);
        setJob((j) => (j?.kind === 'deploy' && j.id === id ? { ...j, info: done, details: true } : j));
        setStatusRefresh((n) => n + 1);
        if (done.status === 'Succeeded') {
          act.toast(done.checkOnly ? `Validated on ${active.name}${quickDeployable(done) ? '. You can quick deploy it now.' : ''}` : `Deployed to ${active.name}`);
          // What's in the org changed: an earlier comparison is out of date.
          if (!done.checkOnly) setCompared(null);
        } else if (done.status === 'Canceled') act.toast('The deploy was cancelled');
        else act.toast(done.checkOnly ? 'The validation failed' : 'The deploy failed', 'error');
      } catch {
        if (!stop) timer = window.setTimeout(step, POLL_MS);
      }
    };
    step();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stop = true;
      window.clearTimeout(timer);
      window.clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [following, active?.username]);

  const startedDeploy = (id: string, who: string) => {
    setJob({ kind: 'deploy', org: who, id, info: null, details: false, error: null, startedAt: Date.now() });
    setPanel('result');
    setStatusRefresh((n) => n + 1);
  };

  const retrieve = async (ignoreConflicts: boolean) => {
    if (!active || !projectPath || !items.length) return;
    const who = active.username;
    const input: RetrieveInput = { project: projectPath, target: who, items, version, ignoreConflicts };
    setDialog(null);
    setPanel('result');
    setJob({ kind: 'retrieve', org: who, running: true, result: null, error: null, startedAt: Date.now(), count });
    try {
      const r = await act.tool(active, cmd.retrieve(active.target, projectPath, ignoreConflicts), (b) => b.retrieveStart(input));
      const result = normalizeRetrieve(r.result);
      setJob((j) => (j?.kind === 'retrieve' && j.running ? { ...j, running: false, result } : j));
      const c = retrieveCounts(result.files);
      act.toast(c.failed ? `Retrieved with ${c.failed} ${c.failed === 1 ? 'problem' : 'problems'}` : `Retrieved into ${folderName(projectPath)}: ${c.created} new, ${c.changed} changed`, c.failed ? 'error' : 'ok');
      // The project changed.
      setCompared(null);
      loadInventory();
    } catch (e) {
      setJob((j) => (j?.kind === 'retrieve' && j.running ? { ...j, running: false, error: isSfError(e) && e.kind === 'cancelled' ? null : e } : j));
      if (isSfError(e) && e.kind === 'cancelled') act.toast('Retrieve stopped. Files already written stay in the project.');
    }
  };

  const { cancel: cancelDeploy, cancelling } = useCancelDeploy(active, (info) => {
    if (info) setJob((j) => (j?.kind === 'deploy' && j.id === info.id ? { ...j, info: { ...(j.info ?? info), status: info.status } } : j));
  });

  const openManifest = async (file: string) => {
    if (!projectPath) return;
    try {
      const b = await getBackend();
      const m = await b.manifestRead(projectPath, file);
      const next = fromItems(m.items);
      setPicked(next);
      setPanel('picked');
      act.toast(`Opened ${file}: ${pickedCount(next).toLocaleString()} ${pickedCount(next) === 1 ? 'item' : 'items'}`);
    } catch (e) {
      act.toast(`Couldn’t open ${file}: ${errorText(e)}`, 'error');
    }
  };

  // ---- the page ----------------------------------------------------------------------

  const tabs = (
    <Tabs<Tab>
      label="Deploy & Retrieve"
      value={tab}
      onChange={(v) => {
        savePrefs({ tab: v, source: v === 'retrieve' ? 'org' : v === 'deploy' ? 'project' : prefs.source });
      }}
      items={[
        { key: 'deploy', label: 'Deploy' },
        { key: 'retrieve', label: 'Retrieve' },
        { key: 'status', label: 'Deployment status', count: runningCount || undefined },
      ]}
    />
  );

  if (!active) {
    return (
      <PageShell visible={visible} title="Deploy & Retrieve" org={null}>
        <NoConnection Icon={CloudUpload} what="deploy to it or retrieve from it" />
      </PageShell>
    );
  }

  const nodes: TypeNode[] =
    source === 'project'
      ? (inventory && inventory.path === projectPath ? inventory.items : []).map((it) => ({ name: it.type, members: membersFrom(it.members) }))
      : (types && types.org === org ? types.list : []).map((ty) => {
          const m = members.org === org ? members.map[ty.name] : undefined;
          return { name: ty.name, members: m?.list ?? null, loading: m?.loading, error: m?.error, inFolder: ty.inFolder };
        });
  const busy = comparing || (job?.kind === 'retrieve' && job.running) || (job?.kind === 'deploy' && !!job.info === false && job.error === null) || (job?.kind === 'deploy' && !!job.info && !deployFinished(job.info.status));
  const wide = width >= 900;
  const showPicker = wide ? !pickerHidden : panel === 'picked' || !pickerHidden;

  const sourceTabs = (
    <Tabs<'project' | 'org'>
      label="Pick from"
      value={source}
      onChange={(v) => savePrefs({ source: v })}
      items={[
        { key: 'project', label: 'In the project' },
        { key: 'org', label: `In ${active.name}` },
      ]}
    />
  );

  let pickerBody: ReactNode;
  if (source === 'project' && inventoryError !== null)
    pickerBody = (
      <div style={{ padding: 10 }}>
        {projectPath ? <ProjectError error={inventoryError} org={active} project={projectPath} onIgnored={loadInventory} onRetry={loadInventory} /> : <RunError error={inventoryError} org={active} />}
      </div>
    );
  else if (source === 'org' && typesError !== null) pickerBody = <div style={{ padding: 10 }}><RunError error={typesError} org={active} /></div>;
  else if ((source === 'project' && (loadingInventory || !inventory)) || (source === 'org' && (loadingTypes || !types || types.org !== org)))
    pickerBody = (
      <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
        <Spinner size={12} />
        {source === 'project' ? `Listing the components in ${project?.name ?? 'the project'}…` : `Reading ${active.name}’s metadata types…`}
      </span>
    );
  else
    pickerBody = (
      <Picker
        nodes={nodes}
        picked={picked}
        onChange={(f) => setPicked((p) => f(p))}
        onOpen={loadMembers}
        org={active}
        sortCommon={source === 'org'}
        emptyText={source === 'project' ? 'The project’s package folders have no components yet.' : 'The org listed no metadata types.'}
        onEdit={source === 'project' ? editFile : undefined}
        editing={readingFile}
      />
    );

  const pickerPane = (
    <div style={{ flex: wide ? '0 1 340px' : '1 1 auto', minWidth: wide ? 280 : 0, minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
        {sourceTabs}
        <span style={{ flex: 1 }} />
        <IconButton label={source === 'project' ? 'List the project’s components again' : 'Read the org’s types again'} {...refreshProps(mac, source === 'project' ? 'List the project’s components again' : 'Read the org’s types again')} onClick={() => (source === 'project' ? loadInventory() : (setMembers({ org: '', map: {} }), loadTypes()))} disabled={source === 'project' ? loadingInventory : loadingTypes} style={{ width: 28, height: 28 }}>
          {(source === 'project' ? loadingInventory : loadingTypes) ? <Spinner size={14} /> : <RefreshCw size={14} strokeWidth={2} />}
        </IconButton>
      </div>
      {pickerBody}
    </div>
  );

  const panelTabs = (
    <Tabs<Panel>
      label="Show"
      value={panel}
      onChange={setPanel}
      items={[
        { key: 'picked', label: 'Picked', count },
        { key: 'compare', label: 'Compare' },
        ...(job ? [{ key: 'result' as const, label: job.kind === 'deploy' ? (job.info?.checkOnly ? 'Validation' : 'Deploy') : 'Retrieve' }] : []),
        ...(editing ? [{ key: 'edit' as const, label: `${fileName(editing)}${isDirty(editing) ? ' •' : ''}` }] : []),
      ]}
    />
  );

  let panelBody: ReactNode;
  if (panel === 'edit' && editing && projectPath)
    panelBody = (
      <EditPanel
        org={active}
        project={projectPath}
        file={editing}
        onChange={(text) => setEditing((f) => (f ? { ...f, text } : f))}
        onRead={(disk, keep) => setEditing((f) => (f ? { ...f, base: disk, text: keep ? f.text : asTyped(disk) } : f))}
        onDeploy={() => setDialog('deployFile')}
        onClose={closeFile}
        canDeploy={busy ? 'Wait for the compare, deploy or retrieve that’s running' : null}
      />
    );
  else if (panel === 'picked') panelBody = <PickedPanel picked={picked} onChange={setPicked} version={version} dir={dir} />;
  else if (panel === 'compare') {
    if (comparing)
      panelBody = (
        <Centered>
          <Spinner size={22} width={3} />
          <strong style={{ fontSize: 14 }}>Getting {active.name}’s copies of {count.toLocaleString()} {count === 1 ? 'item' : 'items'}…</strong>
          <span style={{ maxWidth: 420, fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>sfDesk retrieves them into a temporary folder, not your project, and lines them up with your files. Big selections take a few minutes.</span>
          <SecondaryButton onClick={() => getBackend().then((b) => b.deployCompareCancel())} style={{ height: 28, fontSize: 12.5 }}>
            <Square size={11} strokeWidth={2.4} fill="currentColor" aria-hidden />
            Stop
          </SecondaryButton>
        </Centered>
      );
    else if (compareError !== null)
      panelBody = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14 }}>
          {projectPath ? <ProjectError error={compareError} org={active} project={projectPath} onIgnored={loadInventory} /> : <RunError error={compareError} org={active} />}
          <div>
            <PrimaryButton onClick={compare} disabled={!count} style={{ height: 28, fontSize: 12.5 }}>
              Compare again
            </PrimaryButton>
          </div>
        </div>
      );
    else if (!compared || compared.org !== org)
      panelBody = (
        <Centered>
          <ArrowLeftRight size={28} strokeWidth={1.6} color={t.text2} aria-hidden />
          <strong style={{ fontSize: 14 }}>{dir === 'deploy' ? `See what the deploy changes in ${active.name}` : `See what the retrieve changes in your project`}</strong>
          <span style={{ maxWidth: 440, fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>Compare gets the org’s copy of each picked item and shows every file that differs, line by line. Nothing changes in the org or in your project.</span>
          <PrimaryButton onClick={compare} disabled={!count || !projectPath} title={!count ? 'Pick something first' : undefined} style={{ height: 30 }}>
            <ArrowLeftRight size={14} strokeWidth={2.2} aria-hidden />
            Compare {count ? `${count.toLocaleString()} ${count === 1 ? 'item' : 'items'}` : ''}
          </PrimaryButton>
        </Centered>
      );
    else {
      const c = compared.data;
      const cur = current !== null ? c.files[current] : null;
      const unexplained = c.missing.filter((m) => !c.files.some((f) => f.type === m.type && f.name === m.name));
      panelBody = (
        <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: `1px solid ${t.divider}` }}>
            <CompareSummary files={c.files} dir={compared.dir} />
            <span style={{ flex: 1 }} />
            <Toggle on={prefs.showSame} onClick={() => savePrefs({ showSame: !prefs.showSame })}>
              Show unchanged
            </Toggle>
            <SecondaryButton onClick={compare} disabled={!count} style={{ height: 26, fontSize: 12 }}>
              Compare again
            </SecondaryButton>
          </div>
          {(stale || compared.dir !== dir || unexplained.length > 0 || c.conflicts.length > 0 || c.notes.length > 0) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 12px', borderBottom: `1px solid ${t.divider}` }}>
              {(stale || compared.dir !== dir) && <Note>{compared.dir !== dir ? `This comparison was made for a ${compared.dir}. Compare again to see it the other way round.` : 'What’s picked changed since this comparison. Compare again to include it.'}</Note>}
              {c.conflicts.length > 0 && <Note>Changed both here and in {active.name} since they were last in step: {c.conflicts.map((x) => x.name).join(', ')}. A deploy stops on these unless it ignores conflicts.</Note>}
              {unexplained.length > 0 && <span style={{ fontSize: 12.5, color: t.text2 }}>Not in {active.name}: {unexplained.slice(0, 20).map((m) => `${m.name} (${m.type})`).join(', ')}{unexplained.length > 20 ? ` and ${unexplained.length - 20} more` : ''}.</span>}
              {c.notes.slice(0, 5).map((n, i) => (
                <span key={i} style={{ fontSize: 12.5, color: t.text2 }}>
                  {n}
                </span>
              ))}
            </div>
          )}
          <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
            <div style={{ flex: '0 0 260px', minWidth: 0, overflow: 'auto', borderRight: `1px solid ${t.divider}` }}>
              <FileList files={c.files} dir={compared.dir} current={current} onPick={(i) => openFile(c.id, i)} showSame={prefs.showSame} />
            </div>
            {cur ? (
              <DiffView file={cur} sides={sides && sides.id === c.id && sides.index === current ? sides.data : null} loading={!sides || sides.index !== current || (!sides.data && sides.error === null)} error={sides && sides.index === current ? sides.error : null} dir={compared.dir} org={active} />
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Placeholder>{c.files.length ? 'Pick a file to see what changes.' : 'Nothing to compare: the org has none of the picked items, and the project has no files for them.'}</Placeholder>
              </div>
            )}
          </div>
        </div>
      );
    }
  } else panelBody = job ? <JobPanel job={job} org={active} now={now} cancelling={cancelling} onCancel={cancelDeploy} onQuick={(id) => startedDeploy(id, active.username)} onShowStatus={(id) => { savePrefs({ tab: 'status' }); setStatusFocus({ id, n: Date.now() }); }} onStopRetrieve={() => getBackend().then((b) => b.retrieveCancel())} project={projectPath} onIgnored={loadInventory} /> : null;

  const rightPane = (
    <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
        <IconButton label={showPicker ? 'Hide the components list' : 'Show the components list'} onClick={() => setPickerHidden((h) => (wide ? !h : !showPicker ? false : true))} style={{ width: 28, height: 28 }}>
          {showPicker ? <PanelLeftClose size={15} strokeWidth={2} /> : <PanelLeftOpen size={15} strokeWidth={2} />}
        </IconButton>
        {panelTabs}
      </div>
      {panelBody}
    </div>
  );

  const actionsBar = (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '0 18px 10px' }}>
      <ProjectChip project={project} opening={opening} error={projectError} recent={prefs.recent} onOpen={openProject} />
      <MenuButton
        Icon={FileCode2}
        label="package.xml"
        groups={[
          ...(manifests.length ? [{ label: 'Open from the project', items: manifests.map((f) => ({ label: f, onPick: () => openManifest(f) })) }] : []),
          {
            label: count ? 'What’s picked' : '',
            items: [
              { label: 'Copy as package.xml', onPick: () => copy(manifestXml(items, version), 'the package.xml'), disabled: !count },
              { label: 'Save as package.xml…', onPick: () => setDialog('save'), disabled: !count || !projectPath },
            ],
          },
        ]}
      />
      <span style={{ flex: 1 }} />
      {count > 0 && (
        <SecondaryButton onClick={() => setPicked({})} title="Unpick everything" style={{ height: 30, fontSize: 12.5 }}>
          <Eraser size={13} strokeWidth={2} aria-hidden />
          Clear
        </SecondaryButton>
      )}
      <SecondaryButton onClick={compare} disabled={!count || !projectPath || comparing} title={!count ? 'Pick something first' : `Compare with ${active.name}`} style={{ height: 30 }}>
        <ArrowLeftRight size={14} strokeWidth={2.2} aria-hidden />
        Compare
      </SecondaryButton>
      {dir === 'deploy' ? (
        <PrimaryButton onClick={() => setDialog('deploy')} disabled={!count || !projectPath || !!busy} title={!count ? 'Pick something first' : undefined} style={{ height: 30 }}>
          <CloudUpload size={14} strokeWidth={2.2} aria-hidden />
          Deploy…
        </PrimaryButton>
      ) : (
        <PrimaryButton onClick={() => setDialog('retrieve')} disabled={!count || !projectPath || !!busy} title={!count ? 'Pick something first' : undefined} style={{ height: 30 }}>
          <CloudDownload size={14} strokeWidth={2.2} aria-hidden />
          Retrieve…
        </PrimaryButton>
      )}
    </div>
  );

  let body: ReactNode;
  if (tab === 'status') body = null;
  else if (!project && !opening)
    body = (
      <Centered>
        <FolderOpen size={30} strokeWidth={1.6} color={t.text2} aria-hidden />
        <strong style={{ fontSize: 15 }}>Choose your project folder</strong>
        <span style={{ maxWidth: 440, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>Deploys send components from your Salesforce DX project to {active.name}, and retrieves bring them back into it. Pick the folder with sfdx-project.json.</span>
        <ProjectChip project={null} opening={opening} error={projectError} recent={prefs.recent} onOpen={openProject} />
      </Centered>
    );
  else
    body = (
      <>
        {actionsBar}
        <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 12, padding: '0 18px 14px' }}>
          {showPicker && pickerPane}
          {(wide || !showPicker || panel !== 'picked') && rightPane}
        </div>
      </>
    );

  return (
    <PageShell visible={visible} title="Deploy & Retrieve" org={active} right={tabs}>
      <div ref={pageRef} style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {body}
        <DeployStatusView org={active} visible={visible && tab === 'status'} refreshKey={statusRefresh} focus={statusFocus} onRunning={setRunningCount} />
      </div>
      {dialog === 'deploy' && projectPath && (
        <DeployDialog
          org={active}
          project={projectPath}
          items={items}
          count={count}
          version={version}
          prefs={prefs}
          savePrefs={savePrefs}
          compared={!!compared && !stale && compared.dir === 'deploy'}
          onClose={() => setDialog(null)}
          onStarted={(id) => {
            setDialog(null);
            startedDeploy(id, active.username);
          }}
        />
      )}
      {dialog === 'deployFile' && projectPath && editing && (
        <DeployDialog
          org={active}
          project={projectPath}
          items={[{ type: editing.kind, members: [editing.name] }]}
          count={1}
          version={version}
          prefs={prefs}
          savePrefs={savePrefs}
          compared
          onClose={() => setDialog(null)}
          onStarted={(id) => {
            setDialog(null);
            startedDeploy(id, active.username);
          }}
        />
      )}
      {askDiscard && editing && (
        <Modal onClose={() => setAskDiscard(null)} labelledBy="od-discard" width={420}>
          <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h2 id="od-discard" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              Discard your edits to {fileName(editing)}?
            </h2>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>They aren’t saved to the file yet.</p>
          </div>
          <Footer>
            <SecondaryButton onClick={() => setAskDiscard(null)} style={{ flex: t.dlgBtnFlex }}>
              Keep editing
            </SecondaryButton>
            <PrimaryButton
              danger
              onClick={() => {
                const then = askDiscard;
                setAskDiscard(null);
                setEditing(null);
                then();
              }}
              style={{ flex: t.dlgBtnFlex }}
            >
              Discard edits
            </PrimaryButton>
          </Footer>
        </Modal>
      )}
      {dialog === 'retrieve' && projectPath && <RetrieveDialog org={active} project={projectPath} items={items} count={count} compared={!!compared && !stale && compared.dir === 'retrieve'} onClose={() => setDialog(null)} onRetrieve={retrieve} />}
      {dialog === 'save' && projectPath && (
        <SaveDialog
          project={projectPath}
          items={items}
          version={version}
          onClose={() => setDialog(null)}
          onSaved={(file) => {
            setDialog(null);
            setManifests((m) => (m.includes(file) ? m : [...m, file].sort()));
          }}
        />
      )}
    </PageShell>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: '28px 18px', textAlign: 'center' }}>{children}</div>;
}

function ProjectChip({ project, opening, error, recent, onOpen }: { project: Project | null; opening: boolean; error: string | null; recent: string[]; onOpen: (p: string) => void }) {
  const { t } = useUi();
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => {
    getBackend()
      .then((b) => b.homeDir())
      .then(setHome)
      .catch(() => {});
  }, []);
  const choose = async () => {
    const b = await getBackend();
    const p = await b.pickFolder('Choose the project folder', project?.path ?? home).catch(() => null);
    if (p) onOpen(p);
  };
  const others = recent.filter((r) => r !== project?.path);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 30, padding: '0 4px 0 10px', borderRadius: t.fieldRadius, border: t.fieldBorder, background: t.fieldBg, minWidth: 0, maxWidth: 420 }}>
        {opening ? <Spinner size={13} /> : <FolderOpen size={15} strokeWidth={1.8} aria-hidden style={{ color: t.accentText, flex: '0 0 auto' }} />}
        <span title={project?.path} style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 6, whiteSpace: 'nowrap', overflow: 'hidden' }}>
          <strong style={{ fontSize: 13, fontWeight: 600 }}>{project ? project.name : 'No project'}</strong>
          {project && <span style={{ fontSize: 12, color: t.text2, overflow: 'hidden', textOverflow: 'ellipsis' }}>{tilde(project.path, home)}</span>}
        </span>
        {others.length > 0 && <MenuButton iconOnly Icon={FolderOpen} label="Recent projects" items={others.map((r) => ({ label: `${folderName(r)}  ·  ${tilde(r, home)}`, onPick: () => onOpen(r) }))} />}
        <SecondaryButton onClick={choose} style={{ height: 24, padding: '0 9px', fontSize: 12 }}>
          {project ? 'Change…' : 'Choose…'}
        </SecondaryButton>
      </div>
      {error && <span style={{ fontSize: 12, color: t.danger }}>{error}</span>}
    </div>
  );
}

function PickedPanel({ picked, onChange, version, dir }: { picked: Picked; onChange: (p: Picked) => void; version: string | null; dir: Direction }) {
  const { t } = useUi();
  const [showXml, setShowXml] = useState(false);
  const items = pickedItems(picked);
  if (!items.length) {
    return (
      <Centered>
        <FileCode2 size={28} strokeWidth={1.6} color={t.text2} aria-hidden />
        <strong style={{ fontSize: 14 }}>{dir === 'deploy' ? 'Pick what to deploy' : 'Pick what to retrieve'}</strong>
        <ol style={{ maxWidth: 440, margin: 0, paddingLeft: 20, textAlign: 'left', fontSize: 12.5, lineHeight: 1.6, color: t.text2 }}>
          <li>Tick components on the left, from the project or the org, or open a package.xml.</li>
          <li>Compare to see each file that changes, line by line.</li>
          <li>{dir === 'deploy' ? 'Deploy, or validate first to run the tests without saving.' : 'Retrieve to write the org’s versions into your project.'}</li>
        </ol>
      </Centered>
    );
  }
  const hasProfile = !!picked.Profile?.length;
  const folderStar = items.filter((i) => ['Report', 'Dashboard', 'Document', 'EmailTemplate'].includes(i.type) && i.members.includes('*'));
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12, padding: 14 }}>
      {hasProfile && dir === 'retrieve' && <Note>{PROFILE_NOTE}</Note>}
      {folderStar.length > 0 && <Note>{folderStar.map((i) => typeLabel(i.type)).join(', ')} can’t be picked with “all” (*): Salesforce needs each folder and item by name.</Note>}
      {items.map((it) => (
        <div key={it.type} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>{typeLabel(it.type)}</strong>
            <span style={{ fontSize: 11.5, color: t.text2 }}>
              {it.type} · {it.members.includes('*') ? 'all' : it.members.length.toLocaleString()}
            </span>
            <span style={{ flex: 1 }} />
            <button type="button" className="od-act" onClick={() => onChange(withoutType(picked, it.type))} style={{ height: 22, padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12, fontWeight: 600 }}>
              Remove
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {it.members.slice(0, 200).map((m) => (
              <span key={m} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 24, padding: '0 4px 0 8px', borderRadius: 6, background: t.chipBg, fontSize: 12, maxWidth: '100%' }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m === '*' ? 'All (*)' : m}</span>
                <button
                  type="button"
                  aria-label={`Unpick ${m}`}
                  onClick={() => {
                    const rest = (picked[it.type] ?? []).filter((x) => x !== m);
                    onChange(rest.length ? { ...picked, [it.type]: rest } : withoutType(picked, it.type));
                  }}
                  style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, padding: 0, border: 0, borderRadius: 4, background: 'transparent', color: t.text2 }}
                >
                  <X size={12} strokeWidth={2.2} />
                </button>
              </span>
            ))}
            {it.members.length > 200 && <span style={{ fontSize: 12, color: t.text2, alignSelf: 'center' }}>and {(it.members.length - 200).toLocaleString()} more</span>}
          </div>
        </div>
      ))}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
        <button type="button" className="od-act" onClick={() => setShowXml((v) => !v)} style={{ alignSelf: 'flex-start', height: 24, padding: '0 6px', margin: '0 -6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}>
          {showXml ? 'Hide the package.xml' : 'Show as package.xml'}
        </button>
        {showXml && <pre style={{ margin: 0, padding: '10px 12px', borderRadius: 8, background: t.codeBg, fontFamily: t.mono, fontSize: 12, lineHeight: 1.5, overflow: 'auto', userSelect: 'text', WebkitUserSelect: 'text' }}>{manifestXml(items, version)}</pre>}
      </div>
    </div>
  );
}

function JobPanel({
  job,
  org,
  now,
  cancelling,
  onCancel,
  onQuick,
  onShowStatus,
  onStopRetrieve,
  project,
  onIgnored,
}: {
  job: Job;
  org: Org;
  now: number;
  cancelling: string | null;
  onCancel: (id: string) => void;
  onQuick: (id: string) => void;
  onShowStatus: (id: string) => void;
  onStopRetrieve: () => void;
  project: string | null;
  onIgnored: () => void;
}) {
  const { t } = useUi();
  const failure = (error: unknown) => (project ? <ProjectError error={error} org={org} project={project} onIgnored={onIgnored} /> : <RunError error={error} org={org} />);
  if (job.org !== org.username) return <Placeholder>This ran on another connection.</Placeholder>;
  if (job.kind === 'retrieve') {
    return (
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16, padding: 16 }}>
        {job.running ? (
          <Centered>
            <Spinner size={22} width={3} />
            <strong style={{ fontSize: 14 }}>Retrieving {job.count.toLocaleString()} {job.count === 1 ? 'item' : 'items'} from {org.name}…</strong>
            <span style={{ fontSize: 12.5, color: t.text2 }}>sfDesk writes them into your project as they arrive.</span>
            <SecondaryButton onClick={onStopRetrieve} style={{ height: 28, fontSize: 12.5 }}>
              <Square size={11} strokeWidth={2.4} fill="currentColor" aria-hidden />
              Stop
            </SecondaryButton>
          </Centered>
        ) : job.error !== null ? (
          failure(job.error)
        ) : job.result ? (
          <>
            <RetrieveHeadline result={job.result} />
            <RetrieveDetails result={job.result} />
          </>
        ) : (
          <Placeholder>The retrieve stopped.</Placeholder>
        )}
      </div>
    );
  }
  const info = job.info;
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16, padding: 16 }}>
      {job.error !== null ? (
        failure(job.error)
      ) : !info ? (
        <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: t.text2 }}>
          <Spinner size={13} />
          Sent to {org.name}. Waiting for Salesforce to start…
        </span>
      ) : (
        <>
          <DeployHeadline
            info={info}
            now={now}
            actions={
              <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
                {!deployFinished(info.status) && info.status !== 'Canceling' && (
                  <SecondaryButton onClick={() => onCancel(job.id)} disabled={cancelling === job.id} style={{ height: 28, fontSize: 12.5 }}>
                    {cancelling === job.id ? <Spinner size={11} /> : <Square size={11} strokeWidth={2.4} fill="currentColor" aria-hidden />}
                    Cancel deploy
                  </SecondaryButton>
                )}
                {quickDeployable(info, now) && <QuickDeploy compact org={org} id={job.id} onStarted={onQuick} />}
                <SecondaryButton onClick={() => onShowStatus(job.id)} style={{ height: 28, fontSize: 12.5 }}>
                  <Rocket size={13} strokeWidth={2} aria-hidden />
                  Deployment status
                </SecondaryButton>
              </span>
            }
          />
          {!deployFinished(info.status) && <span style={{ fontSize: 12.5, color: t.text2 }}>Salesforce deploys in the background. You can keep working, or close sfDesk: Deployment status shows it later.</span>}
          <DeployDetails info={info} detailsLoading={deployFinished(info.status) && !job.details} />
        </>
      )}
    </div>
  );
}

function RetrieveHeadline({ result }: { result: RetrieveResult }) {
  const { tone } = useUi();
  const c = retrieveCounts(result.files);
  const ok = result.success && !c.failed;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <CloudDownload size={20} strokeWidth={2} color={tone(ok ? 'green' : 'amber')[2]} aria-hidden />
      <strong style={{ fontSize: 15 }}>{ok ? 'Retrieved' : 'Retrieved with problems'}</strong>
      <span style={{ fontSize: 12.5 }}>
        {c.created.toLocaleString()} new · {c.changed.toLocaleString()} changed · {c.unchanged.toLocaleString()} already the same
        {c.failed ? ` · ${c.failed} failed` : ''}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function DialogHead({ id, title, sub, onClose }: { id: string; title: string; sub?: ReactNode; onClose: () => void }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 24px 14px' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 id={id} style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
          {title}
        </h2>
        {sub && <div style={{ marginTop: 4, fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>{sub}</div>}
      </div>
      <CloseButton onClick={onClose} />
    </div>
  );
}

function DeployDialog({ org, project, items, count, version, prefs, savePrefs, compared, onClose, onStarted }: { org: Org; project: string; items: Item[]; count: number; version: string | null; prefs: Prefs; savePrefs: (p: Partial<Prefs>) => void; compared: boolean; onClose: () => void; onStarted: (id: string) => void }) {
  const { s, act } = useStore();
  const { t, tone } = useUi();
  const [checkOnly, setCheckOnly] = useState(false);
  const [ignoreConflicts, setIgnoreConflicts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [askProd, setAskProd] = useState<ProductionOrg | null>(null);
  const [nothing, setNothing] = useState(false);
  const level = prefs.testLevel;
  const tests = parseTests(prefs.tests);
  const badTest = tests.find((n) => !validTestName(n));
  const testClasses = (items.find((i) => i.type === 'ApexClass')?.members ?? []).filter((m) => /test/i.test(m) && m !== '*');
  const problem = level === 'RunSpecifiedTests' && !tests.length ? 'Name at least one test class.' : badTest ? `“${badTest}” isn’t a test class name.` : tests.length > 150 ? 'Name up to 150 test classes.' : null;
  const flags = [level !== 'default' && ` --test-level ${level}`, level === 'RunSpecifiedTests' && tests.map((x) => ` --tests ${x}`).join(''), checkOnly && ' --dry-run', prefs.ignoreWarnings && ' --ignore-warnings', ignoreConflicts && ' --ignore-conflicts'].filter(Boolean).join('');
  const line = cmd.deployStart(org.target, project, flags);

  const go = async (confirmed: string | null) => {
    setBusy(true);
    setError(null);
    setNothing(false);
    try {
      const input: DeployInput = { project, target: org.username, items, version, testLevel: level === 'default' ? null : level, tests: level === 'RunSpecifiedTests' ? tests : [], checkOnly, ignoreWarnings: prefs.ignoreWarnings, ignoreConflicts, confirmed };
      const r = await act.tool(org, line, (b) => b.deployStart(input));
      const res = (r.result ?? {}) as { id?: unknown; status?: unknown };
      if (typeof res.id === 'string' && res.id) onStarted(res.id);
      else setNothing(true);
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) setAskProd(e.production);
      else setError(e);
    } finally {
      setBusy(false);
    }
  };
  const [warnBg, warnFg] = tone('amber');
  const levelInfo = TEST_LEVELS.find((l) => l.value === level) ?? TEST_LEVELS[0];
  return (
    <Modal onClose={onClose} labelledBy="od-deploy-title" width={580}>
      <DialogHead id="od-deploy-title" title={`${checkOnly ? 'Validate' : 'Deploy'} ${count.toLocaleString()} ${count === 1 ? 'item' : 'items'} to ${org.name}`} sub={<>From {folderName(project)}. Salesforce {checkOnly ? 'checks it all and saves nothing' : 'saves all of it, or none of it if anything fails'}.</>} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px' }}>
        {!compared && <Note>You haven’t compared these with {org.name}. Compare shows each file the deploy changes before anything happens.</Note>}
        <Switch on={checkOnly} onClick={() => setCheckOnly((v) => !v)} title="Validate only" hint="Runs the deploy and its tests, then rolls it all back. If it passes with tests, you can quick deploy it within 10 days without running them again." />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="od-d-level" style={{ fontSize: 12.5, fontWeight: 600 }}>
            Apex tests
          </label>
          <select id="od-d-level" value={level} onChange={(e) => savePrefs({ testLevel: e.target.value as TestLevel })} style={{ ...fieldStyle(t), height: 32 }}>
            {TEST_LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
          <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>{levelInfo.hint}</span>
        </div>
        {level === 'RunSpecifiedTests' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="od-d-tests" style={{ fontSize: 12.5, fontWeight: 600 }}>
              Test classes to run
            </label>
            <textarea id="od-d-tests" value={prefs.tests} onChange={(e) => savePrefs({ tests: e.target.value })} rows={3} placeholder="AccountServiceTest, OpportunityTriggerTest" spellCheck={false} style={{ ...fieldStyle(t), height: 'auto', minHeight: 64, padding: '7px 10px', fontFamily: t.mono, fontSize: 12.5, resize: 'vertical' }} />
            <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12, color: t.text2 }}>
              Commas, spaces or one per line. A method too: Class.method.
              {testClasses.length > 0 && (
                <button type="button" className="od-act" onClick={() => savePrefs({ tests: [...new Set([...tests, ...testClasses])].join(', ') })} style={{ height: 22, padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12, fontWeight: 600 }}>
                  Add the {testClasses.length} test {testClasses.length === 1 ? 'class' : 'classes'} picked
                </button>
              )}
            </span>
          </div>
        )}
        <Switch on={prefs.ignoreWarnings} onClick={() => savePrefs({ ignoreWarnings: !prefs.ignoreWarnings })} title="Deploy even with warnings" hint="Warnings don’t stop the deploy. Errors still do." />
        {org.tracksSource && <Switch on={ignoreConflicts} onClick={() => setIgnoreConflicts((v) => !v)} title="Ignore conflicts" hint={`Deploys even files that changed in ${org.name} since you last retrieved them, replacing those changes.`} />}
        {s.settings.showCommands && <CmdLine>{line}</CmdLine>}
        {askProd && (
          <div role="alert" style={{ padding: '9px 12px', borderRadius: t.bannerRadius, background: warnBg, color: warnFg, fontSize: 13, lineHeight: 1.45 }}>
            <strong>{askProd.orgId ? `${org.name} is a production org.` : `sfDesk couldn’t check what kind of org ${org.name} is,`}</strong> {askProd.orgId ? `Salesforce reports it as ${askProd.orgName ?? 'this org'}${askProd.edition ? ` (${askProd.edition})` : ''}.` : 'so it treats it as production.'} The deploy changes it for everyone who uses it. Validate only doesn’t need this.
          </div>
        )}
        {nothing && <Note>Nothing to deploy: the project has no files for what’s picked.</Note>}
        {error !== null && <ProjectError error={error} org={org} project={project} onIgnored={() => setError(null)} />}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton danger={!!askProd && !checkOnly} onClick={() => go(checkOnly ? null : (askProd?.confirm ?? null))} disabled={busy || !!problem} title={problem ?? undefined}>
          {busy ? <Spinner size={13} color="#ffffff" /> : <CloudUpload size={14} strokeWidth={2.2} aria-hidden />}
          {busy ? 'Starting…' : checkOnly ? 'Validate' : askProd ? 'Deploy to production' : 'Deploy'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function RetrieveDialog({ org, project, items, count, compared, onClose, onRetrieve }: { org: Org; project: string; items: Item[]; count: number; compared: boolean; onClose: () => void; onRetrieve: (ignoreConflicts: boolean) => void }) {
  const { s } = useStore();
  const [ignoreConflicts, setIgnoreConflicts] = useState(false);
  const hasProfile = items.some((i) => i.type === 'Profile');
  return (
    <Modal onClose={onClose} labelledBy="od-retrieve-title" width={540}>
      <DialogHead id="od-retrieve-title" title={`Retrieve ${count.toLocaleString()} ${count === 1 ? 'item' : 'items'} from ${org.name}`} sub={<>Into {folderName(project)}. Your files for these items are replaced with the org’s versions; nothing is deleted.</>} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px' }}>
        {!compared && <Note>You haven’t compared these with {org.name}. Compare shows each file the retrieve changes before anything is written.</Note>}
        {hasProfile && <Note>{PROFILE_NOTE}</Note>}
        {org.tracksSource && <Switch on={ignoreConflicts} onClick={() => setIgnoreConflicts((v) => !v)} title="Ignore conflicts" hint="Retrieves even files you changed since you last deployed them, replacing your changes." />}
        {s.settings.showCommands && <CmdLine>{cmd.retrieve(org.target, project, ignoreConflicts)}</CmdLine>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton onClick={() => onRetrieve(ignoreConflicts)}>
          <CloudDownload size={14} strokeWidth={2.2} aria-hidden />
          Retrieve
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function SaveDialog({ project, items, version, onClose, onSaved }: { project: string; items: Item[]; version: string | null; onClose: () => void; onSaved: (file: string) => void }) {
  const { act } = useStore();
  const { t } = useUi();
  const [file, setFile] = useState('manifest/package.xml');
  const [busy, setBusy] = useState(false);
  const [exists, setExists] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const clean = file.trim().replace(/\\/g, '/');
  const problem = !/^[A-Za-z0-9_. -][A-Za-z0-9_./ -]*\.xml$/.test(clean) || clean.split('/').some((p) => p === '..' || p === '' || p === '.') ? 'A file inside the project, ending in .xml, like manifest/package.xml.' : null;
  const save = async (replace: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const b = await getBackend();
      const r = await b.manifestSave(project, clean, items, version, replace);
      if (r.exists && !r.saved) setExists(clean);
      else {
        act.toast(`Saved ${r.path ?? clean}`);
        onSaved(r.path ?? clean);
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} labelledBy="od-save-title" width={480}>
      <DialogHead id="od-save-title" title="Save as package.xml" sub={<>In {folderName(project)}. sf and other tools can deploy or retrieve with it.</>} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '0 24px' }}>
        <label htmlFor="od-save-file" style={{ fontSize: 12.5, fontWeight: 600 }}>
          File
        </label>
        <input
          id="od-save-file"
          value={file}
          onChange={(e) => {
            setFile(e.target.value);
            setExists(null);
          }}
          spellCheck={false}
          autoComplete="off"
          style={{ ...fieldStyle(t), fontFamily: t.mono, fontSize: 12.5 }}
        />
        {problem ? <span style={{ fontSize: 12, color: t.danger }}>{problem}</span> : <span style={{ fontSize: 12, color: t.text2 }}>Inside the project folder.</span>}
        {exists && <Note>{exists} already exists. Replace it?</Note>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton danger={!!exists} onClick={() => save(!!exists)} disabled={busy || !!problem}>
          {busy ? <Spinner size={13} color="#ffffff" /> : <Copy size={14} strokeWidth={2.2} aria-hidden />}
          {exists ? 'Replace' : 'Save'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}
