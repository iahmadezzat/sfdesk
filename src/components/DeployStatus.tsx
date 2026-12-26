// The Deployment status tab of Deploy & Retrieve: the org's deployments of the
// last 30 days from any tool (sfDesk, sf, change sets, IDEs), the ones running
// now followed live, each one's errors and test failures, cancelling a running
// one, and quick deploying a validation that passed.

import { ArrowLeft, Copy, ExternalLink, RefreshCw, Rocket, Square } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  NOT_LOOKED,
  deployDuration,
  deployFinished,
  deployKind,
  deployRunning,
  deployStage,
  deployStatusText,
  deploysAhead,
  deployTone,
  durationText,
  filterHistory,
  keepFailures,
  lookForFailures,
  lookedForFailures,
  normalizeDeploy,
  normalizeHistory,
  normalizeTestFailures,
  orderHistory,
  quickDeployable,
  testsRun,
  type DeployInfo,
  type DeployRow,
  type DeployStage,
  type HistoryFilter,
} from '../lib/deploy';
import { errorText, isSfError, type Org, type ProductionOrg } from '../lib/types';
import { onWindowReturn, refreshProps } from '../lib/refresh';
import { cmd, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { useWidth } from './AnalyzerResults';
import { Footer, Modal } from './Dialogs';
import { DeployDetails, DeployHeadline, StatusIcon } from './DeployParts';
import { Placeholder, RunError, useCopy } from './Page';
import { Badge, SearchField, Tabs, ago, stamp } from './Panels';
import { CloseButton, IconButton, PrimaryButton, SecondaryButton, Spinner } from './ui';

/** How often the list is read again while a deployment runs or waits its turn. */
const LIST_POLL_MS = 5000;
/** And while none does, so one started from sf, an IDE or a change set shows up. */
const LIST_IDLE_MS = 15_000;
/** Switching tabs, or coming back to the window, reads the list again when it's older than this. */
const FRESH_MS = 5000;
const DETAIL_POLL_MS = 3000;
const RETRY_MAX_MS = 30_000;

/**
 * How the list is read: 'asked' when it's opened or refreshed (its command and
 * its error show), 'back' when someone returns to it (the Refresh button spins
 * over the list from before, and a click still starts over), 'quiet' while following it.
 */
type ReadHow = 'asked' | 'back' | 'quiet';

/** A history row as a deploy's info, until its full details are read. */
export function rowInfo(r: DeployRow): DeployInfo {
  return {
    id: r.id,
    status: r.status,
    done: deployFinished(r.status),
    success: r.status === 'Succeeded',
    checkOnly: r.checkOnly,
    stateDetail: r.stateDetail,
    errorMessage: r.errorMessage,
    created: r.created,
    started: r.started,
    completed: r.completed,
    createdBy: r.createdBy,
    runTests: r.runTests,
    components: r.components,
    tests: r.tests,
    failures: [],
    successes: [],
    testFailures: [],
    coverageWarnings: [],
    validatedId: null,
  };
}

/** Quick deploy, with the production check: it asks before it deploys to production. */
export function QuickDeploy({ org, id, onStarted, compact }: { org: Org; id: string; onStarted: (newId: string) => void; compact?: boolean }) {
  const { act } = useStore();
  const { t, tone } = useUi();
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<ProductionOrg | null>(null);
  const go = async (confirmed: string | null) => {
    setBusy(true);
    try {
      const r = await act.tool(org, cmd.deployQuick(org.target, id), (b, target) => b.deployQuick(target, id, confirmed));
      setAsk(null);
      const next = (r.result as { id?: unknown } | null)?.id;
      if (typeof next === 'string' && next) {
        act.toast('Quick deploy started');
        onStarted(next);
      } else act.toast('Salesforce didn’t start the quick deploy.', 'error');
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) setAsk(e.production);
      else act.toast(`Couldn’t quick deploy: ${errorText(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const [warnBg, warnFg] = tone('amber');
  return (
    <>
      <PrimaryButton onClick={() => go(null)} disabled={busy} title="Deploys this validation without running its tests again. Salesforce keeps a passed validation ready for 10 days, until another deploy changes the org." style={{ height: compact ? 28 : 30, fontSize: compact ? 12.5 : undefined }}>
        {busy ? <Spinner size={12} color="#ffffff" /> : <Rocket size={14} strokeWidth={2.2} aria-hidden />}
        Quick deploy
      </PrimaryButton>
      {ask && (
        <Modal onClose={() => setAsk(null)} labelledBy="od-quick-title" width={480}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 24px 10px' }}>
            <h2 id="od-quick-title" style={{ flex: 1, margin: 0, fontSize: 17, fontWeight: 700 }}>
              Quick deploy to production?
            </h2>
            <CloseButton onClick={() => setAsk(null)} />
          </div>
          <div style={{ padding: '0 24px', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: 1.5 }}>
            <div role="alert" style={{ padding: '9px 12px', borderRadius: t.bannerRadius, background: warnBg, color: warnFg }}>
              <strong>{ask.orgId ? `${org.name} is a production org.` : `sfDesk couldn’t check what kind of org ${org.name} is,`}</strong> {ask.orgId ? `Salesforce reports it as ${ask.orgName ?? 'this org'}${ask.edition ? ` (${ask.edition})` : ''}.` : 'so it treats it as production.'} The deploy changes it for everyone who uses it.
            </div>
            <span style={{ color: t.text2 }}>The validation’s tests already passed, so they don’t run again.</span>
          </div>
          <Footer>
            <SecondaryButton onClick={() => setAsk(null)}>Cancel</SecondaryButton>
            <PrimaryButton danger onClick={() => go(ask.confirm)} disabled={busy}>
              {busy ? <Spinner size={13} color="#ffffff" /> : <Rocket size={14} strokeWidth={2.2} aria-hidden />}
              Deploy to production
            </PrimaryButton>
          </Footer>
        </Modal>
      )}
    </>
  );
}

/** Stops a running deploy. Nothing it did is kept. */
export function useCancelDeploy(org: Org | null, onDone: (info: DeployInfo | null) => void) {
  const { act } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const cancel = async (id: string) => {
    if (!org) return;
    setBusy(id);
    try {
      const r = await act.tool(org, cmd.deployCancel(org.target, id), (b, target) => b.deployCancel(target, id));
      act.toast('Cancelling the deploy. Salesforce stops at the next step and keeps none of it.');
      onDone(r.result ? normalizeDeploy(r.result) : null);
    } catch (e) {
      act.toast(`Couldn’t cancel: ${errorText(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  return { cancel, cancelling: busy };
}

export function DeployStatusView({ org, visible, refreshKey, focus, onRunning }: { org: Org; visible: boolean; refreshKey: number; focus: { id: string; n: number } | null; onRunning: (n: number) => void }) {
  const { act } = useStore();
  const { t, mac } = useUi();
  const copy = useCopy();
  const [rows, setRows] = useState<{ org: string; list: DeployRow[]; at: number } | null>(null);
  const [loading, setLoading] = useState<'asked' | 'back' | null>(null);
  const [error, setError] = useState<unknown>(null);
  // A quiet read that failed while following the list; the next one tries again.
  const [missed, setMissed] = useState<unknown>(null);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  // `retrying` holds the last error while a running deploy is followed again after a failed read.
  const [detail, setDetail] = useState<{ id: string; info: DeployInfo | null; details: boolean; loading: boolean; error: unknown; retrying?: unknown } | null>(null);
  const [detailOnly, setDetailOnly] = useState(false);
  const [askCancel, setAskCancel] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [pageRef, width] = useWidth();
  const who = org.username;
  const whoRef = useRef(who);
  whoRef.current = who;
  const wide = width >= 860;

  // Reads can overlap: a slow one, a click on Refresh while the list is being
  // followed. One that comes back after a newer one has landed is dropped, so it
  // can't put older progress back.
  const reads = useRef(0);
  const landed = useRef(0);
  // The read the Refresh button spins for, until it or a newer one is back.
  const spinning = useRef(0);
  const load = useCallback(
    async (how: ReadHow): Promise<DeployRow[] | null> => {
      const at = who;
      const n = ++reads.current;
      const quiet = how !== 'asked';
      const settle = () => {
        if (!spinning.current || spinning.current > n) return;
        spinning.current = 0;
        setLoading(null);
      };
      if (how !== 'quiet') {
        spinning.current = n;
        setLoading(how);
      }
      if (!quiet) setError(null);
      try {
        const r = await act.tool(org, cmd.deployHistory(org.target), (b, target) => b.deployHistory(target), quiet);
        const list = normalizeHistory(r.result);
        if (whoRef.current === at && n > landed.current) {
          landed.current = n;
          setRows({ org: at, list, at: Date.now() });
          setError(null);
          setMissed(null);
          settle();
        }
        return list;
      } catch (e) {
        if (whoRef.current === at && reads.current === n) {
          if (!quiet) setError(e);
          else setMissed(e);
        }
        return null;
      } finally {
        if (spinning.current === n) settle();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [who],
  );

  // A different connection starts fresh.
  useEffect(() => {
    setRows(null);
    setPicked(null);
    setDetail(null);
    setError(null);
    setMissed(null);
  }, [who]);
  // Opening the tab, or coming back to it from another tab or page, reads the
  // list right away. The one from before stays until the new one is in.
  useEffect(() => {
    if (visible) load(rows?.org === who ? 'back' : 'asked');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, who, refreshKey]);

  // So does coming back to sfDesk from another app: while its window is hidden
  // the list is read less, or not at all.
  const readAt = useRef(0);
  readAt.current = rows?.org === who ? rows.at : 0;
  useEffect(() => {
    if (!visible) return;
    return onWindowReturn(() => {
      setNow(Date.now());
      if (!spinning.current && Date.now() - readAt.current >= FRESH_MS) load('back');
    });
  }, [visible, load]);

  const list = rows && rows.org === who ? rows.list : null;
  const running = list ? list.filter((r) => deployRunning(r.status)).length : 0;
  useEffect(() => onRunning(running), [running, onRunning]);

  // While the tab shows, the list follows the org: every 5 seconds while a
  // deployment runs or waits, and every 15 otherwise, so one started from sf, an
  // IDE or a change set shows up without a click. Each read waits for the one
  // before it; one that fails is tried again a little later each time. With
  // nothing running and the window hidden, it doesn't read.
  const busy = running > 0;
  useEffect(() => {
    if (!visible) return;
    const every = busy ? LIST_POLL_MS : LIST_IDLE_MS;
    let stop = false;
    let timer = 0;
    let misses = 0;
    const step = async () => {
      if (!busy && document.visibilityState === 'hidden') {
        timer = window.setTimeout(step, every);
        return;
      }
      const began = Date.now();
      const list = await load('quiet');
      if (stop) return;
      misses = list ? 0 : misses + 1;
      const wait = list ? every - (Date.now() - began) : Math.min(every * 2 ** misses, RETRY_MAX_MS);
      timer = window.setTimeout(step, Math.max(1000, wait));
    };
    timer = window.setTimeout(step, every);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [visible, busy, load]);

  // Times and "updated … ago" keep up: by the second while something runs, and
  // at once when the tab shows again.
  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), busy ? 1000 : 15_000);
    return () => window.clearInterval(tick);
  }, [visible, busy]);

  // A deploy asked for from elsewhere on the page opens.
  useEffect(() => {
    if (!focus) return;
    setPicked(focus.id);
    setDetailOnly(true);
  }, [focus]);

  const readDetail = useCallback(
    async (id: string, details: boolean, quiet: boolean) => {
      const at = who;
      if (!quiet) setDetail((d) => ({ id, info: d?.id === id ? d.info : null, details: false, loading: true, error: null }));
      try {
        const r = await act.tool(org, cmd.deployStatus(org.target, id, details), (b, target) => b.deployStatus(target, id, details), true);
        if (whoRef.current !== at) return;
        const info = normalizeDeploy(r.result);
        // A check without details keeps the failures an earlier one listed.
        setDetail((d) => (d && d.id !== id ? d : { id, info: details ? info : keepFailures(info, d?.info), details, loading: false, error: null }));
        setRows((p) => (p && p.org === at ? { ...p, list: p.list.map((x) => (x.id === id ? { ...x, status: info.status, components: info.components, tests: info.tests, completed: info.completed, stateDetail: info.stateDetail } : x)) } : p));
        return info;
      } catch (e) {
        if (whoRef.current !== at) return null;
        // A check while following a deploy that failed (often the connection
        // dropping for a moment) keeps what's shown; the next check tries again.
        setDetail((d) => (d && d.id !== id ? d : quiet && d?.info ? { ...d, loading: false, retrying: e } : { id, info: d?.info ?? null, details: false, loading: false, error: e }));
        return null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [who],
  );

  // The tests a running deploy has failed so far: they join what's shown while it still runs.
  const readFailures = useCallback(
    async (id: string, since: string) => {
      const at = who;
      try {
        const r = await act.tool(org, cmd.deployTestFailures(org.target), (b, target) => b.deployTestFailures(target, since), true);
        if (whoRef.current !== at) return null;
        const found = normalizeTestFailures(r.result);
        if (found.length) setDetail((d) => (d && d.id === id && d.info && !deployFinished(d.info.status) ? { ...d, info: { ...d.info, testFailures: found } } : d));
        return found;
      } catch {
        return null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [who],
  );

  // The picked deploy: its details when it's over; followed while it runs.
  const pickedRow = list?.find((r) => r.id === picked) ?? null;
  const pickedDone = detail?.id === picked && detail.info ? deployFinished(detail.info.status) : pickedRow ? deployFinished(pickedRow.status) : true;
  useEffect(() => {
    if (!visible || !picked) return;
    let stop = false;
    let timer = 0;
    let misses = 0;
    let look = NOT_LOOKED;
    let looking = false;
    // When a running one finishes, `pickedDone` changes and this reads its details.
    const step = async (first: boolean) => {
      const info = await readDetail(picked, pickedDone, !first);
      if (stop) return;
      if (info) {
        misses = 0;
        if (deployFinished(info.status)) return;
        // A test failed since the last look: find which, so it shows while
        // the rest still run. The status checks go on meanwhile.
        if (!looking && info.started && lookForFailures(info, look)) {
          looking = true;
          readFailures(picked, info.started).then((found) => {
            looking = false;
            look = lookedForFailures(info, found, look);
          });
        }
        timer = window.setTimeout(() => step(false), DETAIL_POLL_MS);
      } else if (!pickedDone) {
        // It's still running: keep following it, waiting a little longer after each failed check.
        misses += 1;
        timer = window.setTimeout(() => step(false), Math.min(DETAIL_POLL_MS * 2 ** misses, RETRY_MAX_MS));
      }
    };
    step(true);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, picked, pickedDone, who]);

  const { cancel, cancelling } = useCancelDeploy(org, (info) => {
    if (info) setDetail((d) => (d && d.id === info.id ? { ...d, info: { ...(d.info ?? info), status: info.status } } : d));
    load('quiet');
  });

  const shown = useMemo(() => (list ? inTab(list, filter, search) : []), [list, filter, search]);

  // Another tab shows the list as it is now: it's read again unless it was just
  // read. The open deployment closes when the new tab doesn't list it, and stays
  // open when it does.
  const pickFilter = (next: HistoryFilter) => {
    if (next === filter) return;
    setFilter(next);
    if (picked && list && !inTab(list, next, search).some((r) => r.id === picked)) {
      setPicked(null);
      setDetailOnly(false);
    }
    if (rows && rows.org === who && Date.now() - rows.at >= FRESH_MS && !loading) load('back');
  };

  // While something runs or waits, the list is in groups: running, waiting, finished.
  const groups = useMemo(() => {
    if (shown.every((r) => deployFinished(r.status))) return null;
    return STAGES.map((stage) => ({ stage, rows: shown.filter((r) => deployStage(r.status) === stage) })).filter((g) => g.rows.length);
  }, [shown]);

  const counts = useMemo(
    () => ({
      running: list ? filterHistory(list, 'running').length : 0,
      failed: list ? filterHistory(list, 'failed').length : 0,
    }),
    [list],
  );

  const freshness = !rows || rows.org !== who ? '' : loading ? 'Checking for new deployments' : missed !== null ? 'Couldn’t reach Salesforce just now. Trying again' : running ? 'Updating every 5 seconds' : `Updated ${ago(new Date(rows.at).toISOString(), Math.max(now, rows.at))}`;
  const toolbar = (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '0 18px 10px' }}>
      <Tabs<HistoryFilter>
        label="Show"
        value={filter}
        onChange={pickFilter}
        items={[
          { key: 'all', label: 'All', count: list?.length },
          { key: 'running', label: 'In progress', count: counts.running },
          { key: 'failed', label: 'Failed', count: counts.failed, tone: 'red' },
          { key: 'succeeded', label: 'Succeeded' },
          { key: 'validations', label: 'Validations' },
        ]}
      />
      <SearchField value={search} onChange={setSearch} placeholder="Find by name, person or ID" width={220} />
      <span style={{ flex: 1 }} />
      {freshness && width >= 1060 && (
        <span role="status" title={!loading && missed !== null ? errorText(missed) : undefined} style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap' }}>
          {freshness}
          {loading || missed !== null ? '…' : ''}
        </span>
      )}
      <IconButton label="Refresh" {...refreshProps(mac, 'Refresh', { what: 'Refresh the deployments', note: freshness || undefined })} onClick={() => load('asked')} disabled={loading === 'asked'} style={{ width: 30, height: 30, border: t.btnBorder, background: t.btnBg }}>
        {loading ? <Spinner size={14} /> : <RefreshCw size={14} strokeWidth={2} />}
      </IconButton>
      {width >= 760 ? (
        <SecondaryButton onClick={() => act.openOrg(org, 'deploys')} title={`Open Deployment Status in ${org.name}’s Setup`} style={{ height: 30, fontSize: 12.5, whiteSpace: 'nowrap' }}>
          <ExternalLink size={13} strokeWidth={2} aria-hidden />
          Open in Setup
        </SecondaryButton>
      ) : (
        <IconButton label={`Open Deployment Status in ${org.name}’s Setup`} onClick={() => act.openOrg(org, 'deploys')} style={{ width: 30, height: 30, border: t.btnBorder, background: t.btnBg }}>
          <ExternalLink size={14} strokeWidth={2} />
        </IconButton>
      )}
    </div>
  );

  const row = (r: DeployRow) => <HistoryRow key={r.id} r={r} on={r.id === picked} now={now} onClick={() => { setPicked(r.id); if (!wide) setDetailOnly(true); }} />;
  const listPane = (
    <div style={{ flex: wide ? '0 1 440px' : '1 1 auto', minWidth: wide ? 340 : 0, minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
      <div role="listbox" aria-label="Deployments" style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        {error !== null ? (
          <div style={{ padding: 10 }}>
            <RunError error={error} org={org} />
          </div>
        ) : !list ? (
          <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
            <Spinner size={12} />
            Reading {org.name}’s deployments…
          </span>
        ) : !list.length ? (
          <Placeholder>No deployments in {org.name} in the last 30 days. Deploys from sfDesk, sf, change sets and other tools all show here.</Placeholder>
        ) : !shown.length ? (
          <Placeholder>No deployments match.</Placeholder>
        ) : groups ? (
          groups.map((g) => (
            <div key={g.stage} role="group" aria-label={STAGE_LABEL[g.stage]}>
              <div style={{ position: 'sticky', top: 0, zIndex: 1, display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: t.dlgFootSticky, borderBottom: `1px solid ${t.divider}`, fontSize: 11.5, fontWeight: 700, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em' }} title={STAGE_HINT[g.stage]}>
                {STAGE_LABEL[g.stage]}
                <span style={{ fontWeight: 400 }}>{g.rows.length}</span>
              </div>
              {g.rows.map(row)}
            </div>
          ))
        ) : (
          shown.map(row)
        )}
      </div>
    </div>
  );

  const info = detail?.id === picked && detail.info ? detail.info : pickedRow ? rowInfo(pickedRow) : null;
  const detailPane = (
    <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
      {!picked || !info ? (
        <Placeholder>{list?.length ? 'Pick a deployment to see what it did, its errors and its test failures.' : ''}</Placeholder>
      ) : (
        <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16, padding: 16 }}>
          {!wide && (
            <div>
              <SecondaryButton onClick={() => setDetailOnly(false)} style={{ height: 28, fontSize: 12.5 }}>
                <ArrowLeft size={13} strokeWidth={2} aria-hidden />
                All deployments
              </SecondaryButton>
            </div>
          )}
          <DeployHeadline
            info={info}
            now={now}
            ahead={list ? deploysAhead(list, info.id) : undefined}
            actions={
              <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
                {deployRunning(info.status) && info.status !== 'Canceling' && (
                  <SecondaryButton onClick={() => setAskCancel(info.id)} disabled={cancelling === info.id} style={{ height: 28, fontSize: 12.5 }}>
                    {cancelling === info.id ? <Spinner size={11} /> : <Square size={11} strokeWidth={2.4} fill="currentColor" aria-hidden />}
                    Cancel deploy
                  </SecondaryButton>
                )}
                {quickDeployable(info, now) && <QuickDeploy compact org={org} id={info.id} onStarted={(id) => { load('quiet').then(() => setPicked(id)); }} />}
              </span>
            }
          />
          {detail?.id === picked && detail.retrying !== undefined && detail.retrying !== null && !deployFinished(info.status) && (
            <span role="status" title={errorText(detail.retrying)} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: -6, fontSize: 12.5, color: t.text2 }}>
              <Spinner size={11} />
              Couldn’t reach Salesforce just now, so this may be behind. Trying again…
            </span>
          )}
          <Facts
            items={[
              ['What', pickedRow ? deployKind(pickedRow) : info.checkOnly ? 'Validation' : 'Deploy'],
              ['By', info.createdBy ?? pickedRow?.createdBy ?? ''],
              ['Started', info.started ? `${stamp(info.started)} · ${ago(info.started, now)}` : info.created ? `Queued ${ago(info.created, now)}` : ''],
              ['Tests', pickedRow?.testLevel ? testLevelText(pickedRow.testLevel) : info.runTests ? 'Ran tests' : 'No tests'],
              ['Cancelled by', pickedRow?.canceledBy ?? ''],
              [
                'ID',
                <span key="id" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <code style={{ fontFamily: t.mono, fontSize: 12, userSelect: 'text', WebkitUserSelect: 'text' }}>{info.id}</code>
                  <IconButton label="Copy the deploy ID" onClick={() => copy(info.id, 'the deploy ID')} style={{ width: 22, height: 22 }}>
                    <Copy size={12} strokeWidth={2} />
                  </IconButton>
                </span>,
              ],
            ]}
          />
          {detail?.id === picked && detail.error !== null ? <RunError error={detail.error} org={org} /> : <DeployDetails info={info} detailsLoading={!!detail?.loading || (deployFinished(info.status) && !(detail?.id === picked && detail.details))} />}
          {deployFinished(info.status) && detail?.id === picked && detail.details && !info.failures.length && !info.testFailures.length && !info.successes.length && !info.errorMessage && (
            <span style={{ fontSize: 12.5, color: t.text2 }}>Salesforce kept no component or test details for this deployment.</span>
          )}
        </div>
      )}
    </div>
  );

  const cancelRow = askCancel ? list?.find((r) => r.id === askCancel) ?? null : null;
  return (
    <div ref={pageRef} style={{ flex: '1 1 auto', minHeight: 0, display: visible ? 'flex' : 'none', flexDirection: 'column' }}>
      {askCancel && (
        <Modal onClose={() => setAskCancel(null)} labelledBy="od-cancel-title" width={460}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 24px 10px' }}>
            <h2 id="od-cancel-title" style={{ flex: 1, margin: 0, fontSize: 17, fontWeight: 700 }}>
              Cancel this {cancelRow?.checkOnly ? 'validation' : 'deploy'}?
            </h2>
            <CloseButton onClick={() => setAskCancel(null)} />
          </div>
          <div style={{ padding: '0 24px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13, lineHeight: 1.5 }}>
            <span>
              {cancelRow ? `${deployKind(cancelRow)}${cancelRow.createdBy ? `, started by ${cancelRow.createdBy}` : ''}. ` : ''}Salesforce stops it at the next step and keeps none of it.
            </span>
            <span style={{ color: t.text2 }}>It can’t be resumed. To finish it, it has to be deployed again.</span>
          </div>
          <Footer>
            <SecondaryButton onClick={() => setAskCancel(null)}>Keep it running</SecondaryButton>
            <PrimaryButton
              danger
              onClick={() => {
                const id = askCancel;
                setAskCancel(null);
                cancel(id);
              }}
            >
              Cancel {cancelRow?.checkOnly ? 'validation' : 'deploy'}
            </PrimaryButton>
          </Footer>
        </Modal>
      )}
      {toolbar}
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 12, padding: '0 18px 14px' }}>
        {(wide || !detailOnly || !picked) && listPane}
        {(wide || (detailOnly && picked)) && detailPane}
      </div>
    </div>
  );
}

/** The deployments a tab lists, in order, that match the search. */
function inTab(list: DeployRow[], filter: HistoryFilter, search: string): DeployRow[] {
  const base = filterHistory(orderHistory(list), filter);
  const q = search.trim().toLowerCase();
  return q ? base.filter((r) => `${deployKind(r)} ${r.createdBy ?? ''} ${r.id} ${deployStatusText(r.status, r.checkOnly)}`.toLowerCase().includes(q)) : base;
}

const STAGES: DeployStage[] = ['running', 'waiting', 'finished'];
const STAGE_LABEL: Record<DeployStage, string> = { running: 'Running', waiting: 'Waiting to start', finished: 'Finished' };
const STAGE_HINT: Record<DeployStage, string> = {
  running: 'Running now',
  waiting: 'Salesforce runs one deployment at a time in an org. These wait their turn, oldest first.',
  finished: 'Newest first',
};

const testLevelText = (l: string) => ({ NoTestRun: 'No tests', RunSpecifiedTests: 'Named tests', RunLocalTests: 'Local tests', RunAllTestsInOrg: 'All tests', RunRelevantTests: 'Relevant tests' })[l] ?? l;

function Facts({ items }: { items: [string, ReactNode][] }) {
  const { t } = useUi();
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 16, rowGap: 6, margin: 0, fontSize: 12.5 }}>
      {items
        .filter(([, v]) => v !== '' && v !== null)
        .map(([k, v]) => (
          <div key={k} style={{ display: 'contents' }}>
            <dt style={{ color: t.text2 }}>{k}</dt>
            <dd style={{ margin: 0, minWidth: 0, overflowWrap: 'anywhere' }}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

function HistoryRow({ r, on, now, onClick }: { r: DeployRow; on: boolean; now: number; onClick: () => void }) {
  const { t, selBg } = useUi();
  const took = deployDuration(r, now);
  const when = r.started ?? r.created;
  const c = r.components;
  const tt = r.tests;
  return (
    <button type="button" role="option" aria-selected={on} className="od-row" data-state={on ? 'on' : undefined} onClick={onClick} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, width: '100%', padding: '9px 12px', border: 0, borderBottom: `1px solid ${t.divider}`, background: on ? selBg : 'transparent', color: t.text, textAlign: 'left' }}>
      <span style={{ marginTop: 1 }}>
        <StatusIcon status={r.status} />
      </span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <strong style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{deployKind(r)}</strong>
          <Badge tone={deployTone(r.status)}>{deployStatusText(r.status, r.checkOnly)}</Badge>
        </span>
        <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={when ? stamp(when) : undefined}>
          {[r.createdBy, when ? ago(when, now) : '', took !== null ? durationText(took) : ''].filter(Boolean).join(' · ')}
        </span>
        {(c.total > 0 || tt.total > 0) && (
          <span style={{ fontSize: 12, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
            {c.total > 0 && `${(c.deployed + c.errors).toLocaleString()}/${c.total.toLocaleString()} components`}
            {c.errors > 0 && <span style={{ color: t.danger }}>{` · ${c.errors} ${c.errors === 1 ? 'error' : 'errors'}`}</span>}
            {tt.total > 0 && ` · ${testsRun(tt).toLocaleString()}/${tt.total.toLocaleString()} tests`}
            {tt.errors > 0 && <span style={{ color: t.danger }}>{` · ${tt.errors} failed`}</span>}
          </span>
        )}
      </span>
    </button>
  );
}
