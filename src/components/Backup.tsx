// The Backup page: copies the active connection's records, and if asked its files
// and metadata, into a folder on this computer, now or on a schedule. The Back up
// tab sets up the connection's plan (folder, objects, files, metadata, schedule,
// changes only, how many backups to keep) and follows a running backup; History
// lists the backups in the folder, with what each copied, compares two full
// ones, and restores records from one (Restore.tsx). The core does the work
// (src-tauri/src/backup.rs, backup_plan.rs, restore.rs).

import { CalendarClock, DatabaseBackup, FileArchive, FolderOpen, History as HistoryIcon, MoreHorizontal, RefreshCw, Square, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getBackend } from '../lib/backend';
import {
  backupsText,
  changeText,
  chunks,
  compareBackups,
  componentsText,
  COUNT_BATCH,
  COUNTING_AT_ONCE,
  DAYS,
  DEFAULT_PLAN,
  filesAtMost,
  filesText,
  filterRows,
  groupCounts,
  isPicked,
  KEEP_CHOICES,
  keepText,
  lockedByFiles,
  loadBackupPrefs,
  manifestObjects,
  nextRun,
  normalizeCounts,
  normalizeHistory,
  normalizeObjects,
  normalizePlan,
  notBackedUp,
  objectProgress,
  objectsText,
  overallProgress,
  pastState,
  phaseText,
  pickedTotals,
  recordsText,
  rowGroup,
  running,
  scheduleText,
  setPicked,
  startPicks,
  summaryText,
  summaryTone,
  timeChoices,
  tookText,
  whenText,
  type BackupPlan,
  type BackupPrefs,
  type BackupRow,
  type BackupStatus,
  type ManifestObject,
  type PastBackup,
  type RowGroup,
} from '../lib/backup';
import { formatBytes } from '../lib/logs';
import { restoreBusy, restoreLine } from '../lib/restore';
import { errorText, type Org } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { cmd, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { DialogTitle, Fold, Problem } from './BackupParts';
import { Hint, Note, Step, Steps } from './DataIO';
import { Footer, Modal } from './Dialogs';
import { useTick } from './Overlays';
import { ErrorAlert, MenuButton, NoConnection, PageShell, Placeholder, RunError, SignInAgain, useRemembered, needsSignIn } from './Page';
import { ago, Badge, Meter, SearchField, Select, StatCard, Tabs } from './Panels';
import { RestorePanel, useRestoreStatus } from './Restore';
import { PrimaryButton, SecondaryButton, Spinner, Switch } from './ui';

export function BackupView({ visible }: { visible: boolean }) {
  const { s } = useStore();
  const { t } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [prefs, savePrefs] = useRemembered('sfdesk.backup', loadBackupPrefs);
  const [status, refreshStatus] = useBackupStatus(visible);
  const tabs = (
    <Tabs
      items={[
        { key: 'backup', label: 'Back up' },
        { key: 'history', label: 'History' },
      ]}
      value={prefs.tab}
      onChange={(tab) => savePrefs({ tab })}
      label="Back up or see past backups"
    />
  );
  return (
    <PageShell visible={visible} title="Backup" org={active} right={tabs}>
      {active ? (
        <OrgBackup key={active.username} visible={visible} org={active} prefs={prefs} savePrefs={savePrefs} status={status} refreshStatus={refreshStatus} />
      ) : (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', borderTop: `1px solid ${t.divider}` }}>
          <NoConnection Icon={DatabaseBackup} what="back up an org" />
        </div>
      )}
    </PageShell>
  );
}

/** The running backup, or the last one, from the core: every second while one runs and the page shows, less often otherwise. */
function useBackupStatus(visible: boolean): [BackupStatus | null, (next?: BackupStatus) => void] {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [kick, setKick] = useState(0);
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const b = await getBackend();
      const next = await b.backupStatus().catch(() => null);
      if (gone) return;
      setStatus(next);
      const busy = running(next);
      timer = setTimeout(poll, busy ? (visible ? 1000 : 5000) : visible ? 10_000 : 30_000);
    };
    poll();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [visible, kick]);
  const refresh = useCallback((next?: BackupStatus) => {
    if (next) setStatus(next);
    setKick((k) => k + 1);
  }, []);
  return [status, refresh];
}

/** The connection's plan, saved in the core as it changes. */
function usePlan(org: Org) {
  const { act } = useStore();
  const [plan, setPlan] = useState<BackupPlan | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef<BackupPlan | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    let gone = false;
    getBackend()
      .then((b) => b.backupPlanGet(org.username))
      .then((p) => {
        if (gone) return;
        const next = normalizePlan(p);
        latest.current = next;
        setPlan(next);
      })
      .catch((e) => !gone && setError(e));
    return () => {
      gone = true;
    };
  }, [org.username]);
  const update = (patch: Partial<BackupPlan>) => {
    const base = latest.current ?? DEFAULT_PLAN;
    const next: BackupPlan = { ...base, ...patch, name: org.name, orgId: org.orgId || null };
    latest.current = next;
    setPlan(next);
    const my = ++seq.current;
    getBackend()
      .then((b) => b.backupPlanSet(org.username, next))
      .then((saved) => {
        // Keeps the time the schedule was turned on; a later change wins over this answer.
        if (my !== seq.current) return;
        const clean = normalizePlan(saved);
        latest.current = clean;
        setPlan(clean);
      })
      .catch((e) => act.toast(`Couldn’t save the backup settings: ${errorText(e)}`, 'error'));
  };
  return { plan, error, update };
}

/** Object lists and counts, by connection, so coming back to the page doesn't count again. */
const counted = new Map<string, BackupRow[]>();

/** The org's objects and their records, counted 25 to a request, three requests at a time. */
function useObjects(org: Org, visible: boolean) {
  const { act } = useStore();
  const [rows, setRows] = useState<BackupRow[] | null>(() => counted.get(org.username) ?? null);
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  const token = useRef(0);
  useEffect(() => {
    if (!visible || error) return;
    // What this connection has so far: listed, and maybe partly counted on an earlier visit.
    const have = counted.get(org.username) ?? null;
    if (have && !have.some((r) => r.count === undefined)) return;
    const my = ++token.current;
    let list: BackupRow[] = have ?? [];
    const put = (next: BackupRow[]) => {
      list = next;
      counted.set(org.username, next);
      if (my === token.current) setRows(next);
    };
    (async () => {
      if (!have) {
        try {
          const r = await act.tool(org, cmd.backupObjects(org.target), (b, target) => b.backupObjects(target));
          if (my !== token.current) return;
          put(normalizeObjects(r.result).map((o) => ({ ...o, count: undefined, problem: null })));
        } catch (e) {
          if (my === token.current) setError(e);
          return;
        }
      }
      const batches = chunks(
        list.filter((r) => r.count === undefined).map((r) => r.name),
        COUNT_BATCH,
      );
      let next = 0;
      const worker = async () => {
        while (next < batches.length && my === token.current) {
          const names = batches[next++];
          let found: ReturnType<typeof normalizeCounts>;
          try {
            const r = await act.tool(org, cmd.backupCount(org.target), (b, target) => b.backupCount(target, names), true);
            found = normalizeCounts(r.result);
          } catch (e) {
            if (needsSignIn(e)) {
              if (my === token.current) setError(e);
              token.current++;
              return;
            }
            found = names.map((name) => ({ name, count: null, problem: errorText(e) }));
          }
          if (my !== token.current) return;
          const by = new Map(found.map((c) => [c.name, c]));
          put(list.map((row) => (by.has(row.name) ? { ...row, count: by.get(row.name)?.count ?? null, problem: by.get(row.name)?.problem ?? null } : row)));
        }
      };
      await Promise.all(Array.from({ length: COUNTING_AT_ONCE }, worker));
    })();
    return () => {
      // Leaving the page keeps what was counted; another visit carries on.
      if (my === token.current) token.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, round, error]);
  const recount = () => {
    counted.delete(org.username);
    setError(null);
    setRows(null);
    setRound((n) => n + 1);
  };
  const waiting = rows ? rows.filter((r) => r.count === undefined).length : 0;
  return { rows, error, recount, waiting };
}

function OrgBackup({ visible, org, prefs, savePrefs, status, refreshStatus }: { visible: boolean; org: Org; prefs: BackupPrefs; savePrefs: (p: Partial<BackupPrefs>) => void; status: BackupStatus | null; refreshStatus: (next?: BackupStatus) => void }) {
  const { t } = useUi();
  const { plan, error: planError, update } = usePlan(org);
  const objects = useObjects(org, visible && prefs.tab === 'backup');
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', borderTop: `1px solid ${t.divider}` }}>
      {planError !== null && (
        <div style={{ padding: '16px 18px 0' }}>
          <ErrorAlert>Couldn’t read the backup settings: {errorText(planError)}</ErrorAlert>
        </div>
      )}
      {plan && (
        <>
          <BackupPanel visible={visible && prefs.tab === 'backup'} org={org} plan={plan} update={update} objects={objects} group={prefs.group} setGroup={(group) => savePrefs({ group })} status={status} refreshStatus={refreshStatus} showHistory={() => savePrefs({ tab: 'history' })} />
          <HistoryPanel visible={visible && prefs.tab === 'history'} org={org} plan={plan} status={status} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Back up
// ---------------------------------------------------------------------------

function BackupPanel({
  visible,
  org,
  plan,
  update,
  objects,
  group,
  setGroup,
  status,
  refreshStatus,
  showHistory,
}: {
  visible: boolean;
  org: Org;
  plan: BackupPlan;
  update: (p: Partial<BackupPlan>) => void;
  objects: ReturnType<typeof useObjects>;
  group: RowGroup;
  setGroup: (g: RowGroup) => void;
  status: BackupStatus | null;
  refreshStatus: (next?: BackupStatus) => void;
  showHistory: () => void;
}) {
  const { act } = useStore();
  const { mac } = useUi();
  const rows = useMemo(() => objects.rows ?? [], [objects.rows]);
  const totals = pickedTotals(rows, plan);
  const busy = running(status);
  const mine = status?.username === org.username;
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  // The finished backup stays until the person starts another or puts it away.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const shownRun = status && (busy || (mine && dismissed !== status.id)) ? status : null;

  const pickFolder = async () => {
    const b = await getBackend();
    const home = await b.homeDir().catch(() => null);
    const folder = await b.pickFolder('Choose where backups go', plan.folder ?? home).catch(() => null);
    if (folder) update({ folder });
  };

  const counting = objects.waiting > 0 || !objects.rows;
  const nothing = !counting && totals.objects === 0 && !plan.files && !plan.metadata;
  const canStart = !!plan.folder && !busy && !starting && !nothing && !objects.error;

  const start = async () => {
    if (!canStart) return;
    setStarting(true);
    setStartError(null);
    try {
      // Still counting: the core counts again itself, with the same choices.
      const picks = counting ? null : startPicks(rows, plan);
      const r = await act.tool(org, cmd.backupStart(org.target), (b, target) => b.backupStart(target, plan, picks));
      refreshStatus(r.result as BackupStatus);
    } catch (e) {
      setStartError(e);
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    const b = await getBackend();
    await b.backupStop().catch((e) => act.toast(`Couldn’t stop the backup: ${errorText(e)}`, 'error'));
    refreshStatus();
  };

  const reveal = async (path: string) => {
    const b = await getBackend();
    await b.backupReveal(path).catch((e) => act.toast(errorText(e), 'error'));
  };

  const extras = [plan.files ? 'files' : null, plan.metadata ? 'metadata' : null].filter(Boolean).join(' and ');

  return (
    <Steps visible={visible}>
      <Step n={1} title="Where backups go" done={!!plan.folder} off={busy}>
        {plan.folder ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <FolderBox path={plan.folder} />
            <SecondaryButton onClick={pickFolder} style={{ height: 30 }}>
              Change…
            </SecondaryButton>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <PrimaryButton onClick={pickFolder}>
              <FolderOpen size={14} strokeWidth={2} aria-hidden />
              Choose folder…
            </PrimaryButton>
          </div>
        )}
        <Hint>Each backup gets a folder of its own in it, named after the connection and the time. An external drive, or a folder your cloud drive or {mac ? 'Time Machine' : 'File History'} also keeps, is a good place.</Hint>
        <div style={{ maxWidth: 620 }}>
          <Switch on={plan.zip} onClick={() => update({ zip: !plan.zip })} title="Zip each backup" hint="Packs each finished backup into one .zip file instead of a folder. Records take far less space zipped; attachments and files barely shrink. sfDesk still lists, compares and cleans up zipped backups." />
        </div>
      </Step>

      <Step n={2} title="What to back up" done={!counting && !nothing} off={busy}>
        <ObjectList org={org} rows={rows} plan={plan} update={update} objects={objects} group={group} setGroup={setGroup} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 620 }}>
          <Switch
            on={plan.files}
            onClick={() => update({ files: !plan.files })}
            title="Files: attachments, documents and Salesforce Files"
            hint={
              <>
                Downloads every file{rows.length && !counting ? `, up to ${filesText(filesAtMost(rows))}` : ''}, with a list of where each belongs. Only the latest version of a Salesforce File. This can take hours and a lot of disk space, so it’s off unless you turn it on.
              </>
            }
          />
          <Switch on={plan.metadata} onClick={() => update({ metadata: !plan.metadata })} title="Metadata: the org’s setup and code" hint="Objects, fields, flows, Apex, layouts, profiles and the rest, from the Metadata API, in a format you can deploy back." />
        </div>
      </Step>

      <Step n={3} title="Schedule" done={plan.schedule.every !== 'off'} off={busy}>
        <ScheduleControls plan={plan} update={update} />
      </Step>

      <Step n={4} title="Back up" off={!plan.folder && !shownRun}>
        {shownRun ? (
          running(shownRun) ? (
            <RunPanel run={shownRun} org={org} onStop={stop} />
          ) : (
            <Finished
              run={shownRun}
              org={org}
              onReveal={() => reveal(shownRun.folder)}
              onAgain={() => setDismissed(shownRun.id)}
              onHistory={showHistory}
            />
          )
        ) : (
          <>
            {startError !== null && <RunError error={startError} org={org} />}
            {objects.error !== null && <RunError error={objects.error} org={org} />}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <PrimaryButton disabled={!canStart} onClick={start}>
                {starting ? <Spinner size={12} color="#fff" /> : <DatabaseBackup size={14} strokeWidth={2} aria-hidden />}
                {starting ? 'Starting…' : 'Back up now'}
              </PrimaryButton>
              <Hint>
                {!plan.folder
                  ? 'Choose a folder first.'
                  : nothing
                    ? 'Pick at least one object, or turn on files or metadata.'
                    : counting
                      ? `Copies every object with records${extras ? `, plus ${extras}` : ''}. sfDesk is still counting, so the backup counts them itself first.`
                      : `Copies ${recordsText(totals.records)} from ${objectsText(totals.objects)}${extras ? `, plus ${extras}` : ''}. It only reads from ${org.name}.`}
              </Hint>
            </div>
          </>
        )}
      </Step>
    </Steps>
  );
}

/** A folder's path, in full, that can be selected and copied. */
function FolderBox({ path }: { path: string }) {
  const { t } = useUi();
  return (
    <span title={path} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, maxWidth: '100%', height: 30, padding: '0 10px', boxSizing: 'border-box', borderRadius: t.fieldRadius, border: t.fieldBorder, background: t.fieldBg, fontFamily: t.mono, fontSize: 12.5, userSelect: 'text', WebkitUserSelect: 'text' }}>
      <FolderOpen size={14} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', color: t.text2 }} />
      <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', direction: 'rtl', textAlign: 'left' }}>{`\u200e${path}\u200e`}</span>
    </span>
  );
}

const GROUP_HINT: Record<RowGroup, string> = {
  records: 'Everything with records is backed up unless you leave it out here, objects added to the org later too. Scheduled backups go by the same choices.',
  empty: 'Nothing to copy yet. Once they have records, backups take them.',
  problem: 'Salesforce won’t count these, usually because they can only be read with a filter. Tick one to try it anyway: if Salesforce refuses it, the backup lists why.',
};

function ObjectList({ org, rows, plan, update, objects, group, setGroup }: { org: Org; rows: BackupRow[]; plan: BackupPlan; update: (p: Partial<BackupPlan>) => void; objects: ReturnType<typeof useObjects>; group: RowGroup; setGroup: (g: RowGroup) => void }) {
  const { t, mac } = useUi();
  const [search, setSearch] = useState('');
  const counts = groupCounts(rows);
  const shown = useMemo(() => filterRows(rows, group, search).sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.label.localeCompare(b.label)), [rows, group, search]);
  const totals = pickedTotals(rows, plan);
  const done = rows.length - objects.waiting;
  const pickable = group !== 'empty';

  if (objects.error !== null && !rows.length) return <RunError error={objects.error} org={org} />;
  if (!objects.rows) {
    return (
      <Hint>
        <Spinner size={10} /> Listing {org.name}’s objects…
      </Hint>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 12px', borderBottom: `1px solid ${t.divider}` }}>
        {objects.waiting > 0 ? (
          <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 13, color: t.text2 }}>
              <Spinner size={10} /> Counting records… {done.toLocaleString()} of {objectsText(rows.length)}
            </span>
            <Meter value={rows.length ? done / rows.length : 0} tone="accent" label="Objects counted" />
          </div>
        ) : (
          <span style={{ flex: '1 1 260px', fontSize: 13 }}>
            <strong>{objectsText(totals.objects)}</strong> with <strong>{recordsText(totals.records)}</strong> picked
          </span>
        )}
        <SecondaryButton onClick={objects.recount} disabled={objects.waiting > 0} {...refreshProps(mac, 'Count every object’s records again', { what: 'Count the records again' })} style={{ height: 28, fontSize: 12.5 }}>
          <RefreshCw size={13} strokeWidth={2} aria-hidden />
          Count again
        </SecondaryButton>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', borderBottom: `1px solid ${t.divider}` }}>
        <Tabs
          items={[
            { key: 'records', label: 'With records', count: counts.records },
            { key: 'empty', label: 'Empty', count: counts.empty },
            { key: 'problem', label: 'Can’t count', count: counts.problem, tone: 'amber' },
          ]}
          value={group}
          onChange={setGroup}
          label="Objects"
        />
        <SearchField value={search} onChange={setSearch} placeholder="Search objects" width={200} />
        <span style={{ flex: 1 }} />
        {pickable && (
          <>
            <SecondaryButton onClick={() => update(setPicked(plan, shown, true))} disabled={!shown.length} style={{ height: 28, fontSize: 12.5 }}>
              {search.trim() ? 'Pick these' : 'Pick all'}
            </SecondaryButton>
            <SecondaryButton onClick={() => update(setPicked(plan, shown, false))} disabled={!shown.length} style={{ height: 28, fontSize: 12.5 }}>
              {search.trim() ? 'Leave these out' : 'Pick none'}
            </SecondaryButton>
          </>
        )}
      </div>
      <div role="group" aria-label="Objects to back up" style={{ maxHeight: 300, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gridAutoRows: 40, alignContent: 'start', gap: 2, padding: 6 }}>
        {!shown.length && <span style={{ gridColumn: '1 / -1', padding: '8px 6px', fontSize: 12.5, color: t.text2 }}>{search.trim() ? `No objects match “${search.trim()}”.` : objects.waiting ? 'Still counting…' : 'None.'}</span>}
        {shown.map((r) => {
          const locked = lockedByFiles(r, plan);
          const on = isPicked(r, plan);
          const tip = r.problem ? `${r.name}: ${r.problem}` : locked ? `${r.name}: backed up with the files, since its records list them` : r.name;
          const body = (
            <>
              <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.label}</span>
                <span style={{ fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</span>
              </span>
              <span style={{ flex: '0 0 auto', fontSize: 12, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{rowGroup(r) === 'problem' ? '?' : (r.count ?? 0).toLocaleString()}</span>
            </>
          );
          return pickable ? (
            <label key={r.name} title={tip} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, padding: '4px 8px 4px 6px', borderRadius: t.fieldRadius, fontSize: 13, cursor: locked ? 'default' : 'pointer', opacity: on ? 1 : 0.72 }}>
              <input type="checkbox" checked={on} disabled={locked} onChange={() => update(setPicked(plan, [r], !on))} style={{ flex: '0 0 auto', width: 14, height: 14, margin: 0, accentColor: t.accent }} />
              {body}
            </label>
          ) : (
            <div key={r.name} title={tip} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, padding: '4px 8px', fontSize: 13, color: t.text2 }}>
              {body}
            </div>
          );
        })}
      </div>
      <div style={{ padding: '8px 12px', borderTop: `1px solid ${t.divider}` }}>
        <Hint>{GROUP_HINT[group]}</Hint>
      </div>
    </div>
  );
}

function ScheduleControls({ plan, update }: { plan: BackupPlan; update: (p: Partial<BackupPlan>) => void }) {
  const { t } = useUi();
  useTick(60_000);
  const s = plan.schedule;
  const next = nextRun(s, new Date());
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 620 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Tabs
          items={[
            { key: 'off', label: 'Off' },
            { key: 'day', label: 'Every day' },
            { key: 'week', label: 'Every week' },
          ]}
          value={s.every}
          onChange={(every) => update({ schedule: { ...s, every } })}
          label="How often"
        />
        {s.every === 'week' && <Select label="Day" value={String(s.day)} options={DAYS.map((d, i) => ({ value: String(i), label: d }))} onChange={(v) => update({ schedule: { ...s, day: Number(v) } })} plain width={130} />}
        {s.every !== 'off' && (
          <>
            <span style={{ fontSize: 13, color: t.text2 }}>at</span>
            <Select label="Time" value={s.at} options={timeChoices(s.at).map((v) => ({ value: v, label: v }))} onChange={(at) => update({ schedule: { ...s, at } })} plain width={96} />
          </>
        )}
      </div>
      {s.every !== 'off' && (
        <Hint>
          {next ? (
            <>
              <CalendarClock size={12} strokeWidth={2} aria-hidden style={{ verticalAlign: '-2px', marginRight: 4 }} />
              Next backup {whenText(next, new Date())}.{' '}
            </>
          ) : null}
          sfDesk needs to be open for it, even in the background. A backup missed while it was closed runs when it opens.
        </Hint>
      )}
      <Switch on={plan.changes} onClick={() => update({ changes: !plan.changes })} title="Copy only what changed" hint="After a full backup, the next ones copy just the records created, changed or deleted since, which is much faster. A full backup is made again once a week, and objects without a change date are always copied whole." />
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Select label="How many backups to keep" value={String(plan.keep)} options={KEEP_CHOICES.map((k) => ({ value: String(k), label: keepText(k) }))} onChange={(v) => update({ keep: Number(v) })} plain width={190} />
        <Hint>{plan.keep ? `After a backup finishes, older ones of ${plan.name || 'this connection'} in the folder are deleted. The newest full backup and the ones after it always stay.` : 'Backups stay in the folder until you delete them.'}</Hint>
      </div>
    </div>
  );
}

function RunPanel({ run, org, onStop }: { run: BackupStatus; org: Org; onStop: () => void }) {
  const { t } = useUi();
  useTick(1000);
  const p = objectProgress(run);
  const share = overallProgress(run);
  const other = run.username !== org.username;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Spinner size={14} />
        <span style={{ flex: '1 1 240px', display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
          <strong style={{ fontSize: 14 }}>
            Backing up {run.orgName}
            {run.trigger === 'schedule' ? ' (scheduled)' : ''}
          </strong>
          <span style={{ fontSize: 12.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{phaseText(run)}</span>
        </span>
        <span style={{ fontSize: 13, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{Math.floor(share * 100)}%</span>
        <SecondaryButton onClick={onStop} disabled={run.state === 'stopping'} style={{ height: 28, fontSize: 12.5 }}>
          <Square size={11} strokeWidth={2.4} fill="currentColor" aria-hidden />
          {run.state === 'stopping' ? 'Stopping…' : 'Stop'}
        </SecondaryButton>
      </div>
      <Meter value={share} tone="accent" height={8} label="Backup progress" />
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <StatCard label="Records" value={p.records.toLocaleString()} sub={run.kind === 'changes' ? 'changed since the last backup' : 'copied so far'} />
        <StatCard label="Objects" value={`${(p.done + p.unchanged + p.failed).toLocaleString()} / ${p.total.toLocaleString()}`} sub={p.failed ? `${p.failed.toLocaleString()} failed` : p.unchanged ? `${p.unchanged.toLocaleString()} unchanged` : 'done'} tone={p.failed ? 'amber' : undefined} />
        <StatCard label="Size" value={formatBytes(p.bytes + run.files.bytes)} sub={run.filesWanted && run.files.total ? `${(run.files.done + run.files.failed).toLocaleString()} of ${filesText(run.files.total)}` : 'on disk'} />
        <StatCard label="Time" value={tookText(run.started, null)} sub={`Started ${new Date(run.started).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`} />
      </div>
      {run.phase === 'records' && p.exporting.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>Exporting now</span>
          {p.exporting.map((o) => (
            <div key={o.name} style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 220px) minmax(0, 1fr) auto', alignItems: 'center', gap: 10, fontSize: 12.5 }}>
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.name}</span>
              <Meter value={o.expected ? o.records / o.expected : 0} tone="accent" height={4} />
              <span style={{ color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{o.expected !== null ? recordsText(o.expected) : 'counting…'}</span>
            </div>
          ))}
        </div>
      )}
      <Hint>
        {other ? `This is a backup of ${run.orgName}; one backup runs at a time. ` : ''}You can leave this page or work elsewhere in sfDesk while it runs. Stopping keeps what’s copied so far.
      </Hint>
    </div>
  );
}

function Finished({ run, org, onReveal, onAgain, onHistory }: { run: BackupStatus; org: Org; onReveal: () => void; onAgain: () => void; onHistory: () => void }) {
  const { mac } = useUi();
  const missing = notBackedUp(run);
  const unchanged = run.objects.filter((o) => o.state === 'unchanged').length;
  const tone = summaryTone(run);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Note tone={tone}>
        <strong>{summaryText(run)}</strong> Took {tookText(run.started, run.finished)}.
        {run.kind === 'changes' && unchanged ? ` ${objectsText(unchanged)} had no changes.` : ''}
        {run.removed ? ` Deleted ${backupsText(run.removed)} to keep only the newest ones.` : ''}
        {run.zipWanted && run.zip.state === 'done' ? ` Saved as one ${formatBytes(run.zip.size)} zip.` : ''}
      </Note>
      {run.zipWanted && run.zip.message && (run.zip.state === 'skipped' ? <Hint>{run.zip.message}</Hint> : <Note tone="amber">{run.zip.message}</Note>)}
      {run.error && (
        <ErrorAlert action={run.signIn && run.username === org.username && org.kind !== 'scratch' ? <SignInAgain org={org} /> : undefined}>
          {run.error}
        </ErrorAlert>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <SecondaryButton onClick={onReveal}>
          <FolderOpen size={14} strokeWidth={2} aria-hidden />
          {mac ? 'Show in Finder' : 'Show in File Explorer'}
        </SecondaryButton>
        <SecondaryButton onClick={onHistory}>
          <HistoryIcon size={14} strokeWidth={2} aria-hidden />
          See all backups
        </SecondaryButton>
        <PrimaryButton onClick={onAgain}>Done</PrimaryButton>
      </div>
      <Fold title="Not backed up" count={missing.length} tone="amber">
        {missing.map((o) => (
          <Problem key={o.name} name={o.name}>
            {o.state === 'skipped' ? 'The backup ended before it got to this object.' : (o.message ?? 'It failed.')}
          </Problem>
        ))}
      </Fold>
      <Fold title="Files not downloaded" count={run.files.failed} tone="amber">
        {run.files.failures.map((f) => (
          <Problem key={f.id} name={f.name || f.id}>
            {f.message}
          </Problem>
        ))}
        {run.files.failed > run.files.failures.length && <span>The full list is in files/files.csv in the backup.</span>}
      </Fold>
      <Fold title="Metadata Salesforce couldn’t retrieve" count={run.metadataWanted ? run.metadata.problemCount : 0} tone="amber">
        {run.metadata.problems.map((m, i) => (
          <span key={i}>{m}</span>
        ))}
      </Fold>
      {run.metadataWanted && run.metadata.state === 'failed' && <Note tone="amber">Metadata wasn’t backed up: {run.metadata.message ?? 'it failed.'}</Note>}
      <Fold title="Salesforce wouldn’t count these, so they were left out" count={run.uncounted.length}>
        {run.uncounted.map((u) => (
          <Problem key={u.name} name={u.name}>
            {u.message}
          </Problem>
        ))}
      </Fold>
    </div>
  );
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

function HistoryPanel({ visible, org, plan, status }: { visible: boolean; org: Org; plan: BackupPlan; status: BackupStatus | null }) {
  const { act } = useStore();
  const { t, mac } = useUi();
  useTick(60_000);
  const [list, setList] = useState<PastBackup[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  const [details, setDetails] = useState<PastBackup | null>(null);
  const [removing, setRemoving] = useState<PastBackup | null>(null);
  const [restoring, setRestoring] = useState<PastBackup | null>(null);
  const [restore, refreshRestore] = useRestoreStatus(visible);
  // A restore from one of these backups opens by itself once, e.g. after leaving the page while it ran.
  const opened = useRef(new Set<number>());
  useEffect(() => {
    if (!restore || !list || opened.current.has(restore.id)) return;
    opened.current.add(restore.id);
    const p = list.find((x) => x.path === restore.backup);
    if (p) setRestoring(p);
  }, [restore, list]);
  // Read again when a backup starts or ends.
  const runKey = status ? `${status.id}:${status.state}` : '';
  useEffect(() => {
    if (!visible || !plan.folder) return;
    let gone = false;
    getBackend()
      .then((b) => b.backupHistory(plan.folder as string))
      .then((l) => {
        if (gone) return;
        setList(normalizeHistory(l, org.username));
        setError(null);
      })
      .catch((e) => !gone && setError(e));
    return () => {
      gone = true;
    };
  }, [visible, plan.folder, org.username, runKey, round]);

  if (!visible) return null;
  if (restoring) {
    return (
      <RestorePanel
        org={org}
        past={restoring}
        status={restore}
        refresh={refreshRestore}
        onBack={() => {
          setRestoring(null);
          setRound((n) => n + 1);
        }}
      />
    );
  }
  if (!plan.folder) {
    return (
      <Placeholder>
        <HistoryIcon size={28} strokeWidth={1.6} aria-hidden style={{ color: t.text2 }} />
        <br />
        Choose where backups go on the Back up tab, and they’ll be listed here.
      </Placeholder>
    );
  }
  const reveal = async (p: PastBackup) => {
    const b = await getBackend();
    await b.backupReveal(p.path).catch((e) => act.toast(errorText(e), 'error'));
  };
  const finished = (list ?? []).filter((p) => p.state !== 'running' && p.state !== 'stopping');
  const last = finished[0] ?? null;
  const next = nextRun(plan.schedule, new Date());
  const total = (list ?? []).reduce((n, p) => n + (p.zipBytes ?? p.bytes), 0);
  const lastFull = finished.find((p) => p.kind === 'full' && p.state === 'done');
  const restoreFrom = restore ? ((list ?? []).find((p) => p.path === restore.backup) ?? null) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 1100, padding: '20px 18px 48px' }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <StatCard label="Last backup" value={last ? ago(last.started) : 'None yet'} sub={last ? pastState(last).label : 'Back up from the first tab'} tone={last ? (pastState(last).tone === 'gray' ? undefined : pastState(last).tone) : undefined} />
        <StatCard label="Last full backup" value={lastFull ? ago(lastFull.started) : '–'} sub={lastFull ? recordsText(lastFull.records) : 'needed to restore everything'} />
        <StatCard label="Next backup" value={next ? whenText(next, new Date()).replace(/^on /, '') : 'Not scheduled'} sub={scheduleText(plan.schedule)} />
        <StatCard label="In the folder" value={formatBytes(total)} sub={`${backupsText((list ?? []).length)}${plan.keep ? `, keeps ${plan.keep}` : ''}`} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <FolderBox path={plan.folder} />
        <SecondaryButton onClick={() => setRound((n) => n + 1)} {...refreshProps(mac, 'Read the backups folder again', { what: 'Refresh the backup history' })} style={{ height: 28, fontSize: 12.5 }}>
          <RefreshCw size={13} strokeWidth={2} aria-hidden />
          Refresh
        </SecondaryButton>
      </div>
      {restore && (restoreFrom || restoreBusy(restore)) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 14px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg, fontSize: 13 }}>
          {restoreBusy(restore) ? <Spinner size={12} /> : <Undo2 size={14} strokeWidth={2} aria-hidden style={{ color: t.text2 }} />}
          <span style={{ flex: '1 1 240px' }}>{restoreLine(restore)}</span>
          {restoreFrom && (
            <SecondaryButton onClick={() => setRestoring(restoreFrom)} style={{ height: 28, fontSize: 12.5 }}>
              Open
            </SecondaryButton>
          )}
        </div>
      )}
      {error !== null && <ErrorAlert>Couldn’t read the folder: {errorText(error)}</ErrorAlert>}
      {!list && error === null && (
        <Hint>
          <Spinner size={10} /> Reading the folder…
        </Hint>
      )}
      {list && !list.length && <Placeholder>No backups of {org.name} in this folder yet.</Placeholder>}
      {list && list.length > 0 && (
        <div role="table" aria-label="Backups" style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg, overflow: 'hidden' }}>
          <HistoryRow header />
          {list.map((p) => (
            <HistoryRow
              key={p.path}
              past={p}
              onOpen={() => setDetails(p)}
              menu={
                <MenuButton
                  Icon={MoreHorizontal}
                  label={`Actions for the backup of ${new Date(p.started).toLocaleString()}`}
                  iconOnly
                  items={[
                    { label: 'Details', onPick: () => setDetails(p) },
                    { label: 'Restore…', onPick: () => setRestoring(p), disabled: p.state === 'running' || p.state === 'stopping' },
                    { label: mac ? 'Show in Finder' : 'Show in File Explorer', onPick: () => reveal(p) },
                    { label: 'Delete…', onPick: () => setRemoving(p), danger: true, disabled: p.state === 'running' || p.state === 'stopping' },
                  ]}
                />
              }
            />
          ))}
        </div>
      )}
      <Hint>Each backup is a folder with a CSV file per object in data/, the files in files/ with files/files.csv saying where each belongs, the metadata in metadata/, and backup.json describing it all. A zipped backup holds that same folder in one .zip. A backup of changes holds only records created, changed or deleted since the one before (deleted ones have IsDeleted true). To put records back, pick Restore… in a backup’s menu.</Hint>
      {details && (
        <DetailsDialog
          past={details}
          list={list ?? []}
          onClose={() => setDetails(null)}
          onReveal={() => reveal(details)}
          onRestore={
            details.state === 'running' || details.state === 'stopping'
              ? undefined
              : () => {
                  setDetails(null);
                  setRestoring(details);
                }
          }
        />
      )}
      {removing && (
        <DeleteDialog
          past={removing}
          later={(list ?? []).filter((p) => p.started > removing.started && p.kind === 'changes').length}
          onClose={() => setRemoving(null)}
          onDone={() => {
            setRemoving(null);
            setRound((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

const HISTORY_COLUMNS = 'minmax(150px, 1.3fr) 110px minmax(120px, 1fr) 110px 90px 110px 34px';

function HistoryRow({ header, past, onOpen, menu }: { header?: boolean; past?: PastBackup; onOpen?: () => void; menu?: ReactNode }) {
  const { t } = useUi();
  const cell = { minWidth: 0, whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis' };
  if (header || !past) {
    return (
      <div role="row" style={{ display: 'grid', gridTemplateColumns: HISTORY_COLUMNS, gap: 10, alignItems: 'center', padding: '7px 12px', fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: `1px solid ${t.divider}` }}>
        <span role="columnheader">Started</span>
        <span role="columnheader">Type</span>
        <span role="columnheader">Status</span>
        <span role="columnheader" style={{ textAlign: 'right' }}>
          Records
        </span>
        <span role="columnheader" style={{ textAlign: 'right' }}>
          Size
        </span>
        <span role="columnheader">Took</span>
        <span role="columnheader" />
      </div>
    );
  }
  const st = pastState(past);
  const d = new Date(past.started);
  const extras = [past.files ? `${(past.files.saved ?? 0).toLocaleString()} files` : null, past.metadata?.state === 'done' ? 'metadata' : null].filter(Boolean).join(' · ');
  return (
    <div role="row" onDoubleClick={onOpen} style={{ display: 'grid', gridTemplateColumns: HISTORY_COLUMNS, gap: 10, alignItems: 'center', padding: '7px 12px', fontSize: 13, borderBottom: `1px solid ${t.divider}` }}>
      <span role="cell" style={{ ...cell, display: 'flex', flexDirection: 'column' }}>
        <button type="button" onClick={onOpen} style={{ ...cell, padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 13, fontWeight: 600, textAlign: 'left', cursor: 'pointer' }}>
          {d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}, {d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
        </button>
        <span style={{ ...cell, fontSize: 11.5, color: t.text2 }}>{extras || (past.trigger === 'schedule' ? 'Scheduled' : 'Started by you')}</span>
      </span>
      <span role="cell" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Badge tone={past.kind === 'full' ? 'slate' : 'gray'}>{past.kind === 'full' ? 'Full' : 'Changes'}</Badge>
        {past.trigger === 'schedule' && <CalendarClock size={13} strokeWidth={2} aria-label="Scheduled" style={{ color: t.text2 }} />}
      </span>
      <span role="cell" style={cell}>
        <Badge tone={st.tone} title={past.failed ? `${objectsText(past.failed)} failed` : undefined}>
          {st.label}
        </Badge>
      </span>
      <span role="cell" style={{ ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {past.records.toLocaleString()}
      </span>
      <span role="cell" title={past.zipBytes !== null ? `Zipped: ${formatBytes(past.zipBytes)} on disk, ${formatBytes(past.bytes)} unzipped` : undefined} style={{ ...cell, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 5, fontVariantNumeric: 'tabular-nums', color: t.text2 }}>
        {past.zipBytes !== null && <FileArchive size={12} strokeWidth={2} aria-label="Zipped" style={{ flex: '0 0 auto' }} />}
        {formatBytes(past.zipBytes ?? past.bytes)}
      </span>
      <span role="cell" style={{ ...cell, color: t.text2 }}>
        {past.finished ? tookText(past.started, past.finished) : '–'}
      </span>
      <span role="cell" style={{ display: 'flex', justifyContent: 'flex-end' }}>
        {menu}
      </span>
    </div>
  );
}

type DetailsTab = 'objects' | 'compare';

/** One backup: what it copied, object by object, and how its records compare with the full backup before it. */
function DetailsDialog({ past, list, onClose, onReveal, onRestore }: { past: PastBackup; list: PastBackup[]; onClose: () => void; onReveal: () => void; onRestore?: () => void }) {
  const { t, mac, tone } = useUi();
  const [mine, setMine] = useState<ManifestObject[] | null>(null);
  const [before, setBefore] = useState<ManifestObject[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState<DetailsTab>('objects');
  const [search, setSearch] = useState('');
  // The full backup this one is compared with: the one before it that finished.
  const base = past.kind === 'full' ? (list.find((p) => p.started < past.started && p.kind === 'full' && p.state === 'done') ?? null) : null;
  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const b = await getBackend();
        const m = manifestObjects(await b.backupManifest(past.path));
        if (gone) return;
        setMine(m);
        if (base) {
          const o = manifestObjects(await b.backupManifest(base.path).catch(() => null));
          if (!gone) setBefore(o);
        }
      } catch (e) {
        if (!gone) setError(e);
      }
    })();
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [past.path]);
  const q = search.trim().toLowerCase();
  const shown = (mine ?? []).filter((o) => !q || o.name.toLowerCase().includes(q));
  const changes = mine && before ? compareBackups(before, mine).filter((c) => !q || c.name.toLowerCase().includes(q)) : null;
  const d = new Date(past.started);
  const stateLabel = (o: ManifestObject) => (o.state === 'done' ? null : o.state === 'empty' ? 'No records' : o.state === 'unchanged' ? 'No changes' : o.state === 'skipped' ? 'Not reached' : o.state === 'failed' ? 'Failed' : o.state);
  return (
    <Modal onClose={onClose} labelledBy="od-bkdet-title" width={720}>
      <DialogTitle
        id="od-bkdet-title"
        title={`${past.kind === 'full' ? 'Full backup' : 'Backup of changes'}, ${d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`}
        sub={
          <>
            {recordsText(past.records)} from {objectsText(past.objects)}, {formatBytes(past.bytes)}
            {past.files ? `, ${(past.files.saved ?? 0).toLocaleString()} of ${filesText(past.files.total ?? 0)}` : ''}
            {past.metadata?.state === 'done' ? `, ${componentsText(past.metadata.components ?? 0)} of metadata` : ''}
            {past.zipBytes !== null ? `, zipped to ${formatBytes(past.zipBytes)}` : ''}. {pastState(past).label}
            {past.finished ? `, took ${tookText(past.started, past.finished)}` : ''}.
          </>
        }
        onClose={onClose}
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '0 24px', minHeight: 300 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {past.kind === 'full' && (
            <Tabs
              items={[
                { key: 'objects', label: 'Objects', count: mine?.length },
                { key: 'compare', label: 'Changes since the last full', count: changes?.length },
              ]}
              value={tab}
              onChange={setTab}
              label="Show"
            />
          )}
          <SearchField value={search} onChange={setSearch} placeholder="Search objects" width={200} />
        </div>
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
        {!mine && error === null && (
          <Hint>
            <Spinner size={10} /> Reading backup.json…
          </Hint>
        )}
        {mine && (tab === 'objects' || past.kind !== 'full') && (
          <div style={{ maxHeight: 360, overflowY: 'auto', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius }}>
            <div style={{ position: 'sticky', top: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px 80px', gap: 10, padding: '6px 12px', fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em', background: t.dlgBg, borderBottom: `1px solid ${t.divider}` }}>
              <span>Object</span>
              <span style={{ textAlign: 'right' }}>{past.kind === 'full' ? 'Records' : 'Changed'}</span>
              <span style={{ textAlign: 'right' }}>Size</span>
            </div>
            {shown.map((o) => (
              <div key={o.name} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px 80px', gap: 10, alignItems: 'center', padding: '6px 12px', fontSize: 12.5, borderBottom: `1px solid ${t.divider}` }}>
                <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{o.name}</span>
                  {(o.problem || stateLabel(o)) && <span style={{ fontSize: 11.5, color: o.state === 'failed' ? t.danger : t.text2, overflowWrap: 'anywhere' }}>{o.problem ?? stateLabel(o)}</span>}
                </span>
                <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{o.records.toLocaleString()}</span>
                <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: t.text2 }}>{formatBytes(o.bytes)}</span>
              </div>
            ))}
            {!shown.length && <Placeholder>No objects match.</Placeholder>}
          </div>
        )}
        {mine && tab === 'compare' && past.kind === 'full' && (
          <>
            {!base && <Placeholder>There’s no earlier full backup in the folder to compare with.</Placeholder>}
            {base && !changes && (
              <Hint>
                <Spinner size={10} /> Reading the backup of {new Date(base.started).toLocaleString()}…
              </Hint>
            )}
            {base && changes && (
              <>
                <Hint>Records in each object compared with the full backup of {new Date(base.started).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}.</Hint>
                <div style={{ maxHeight: 330, overflowY: 'auto', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius }}>
                  <div style={{ position: 'sticky', top: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 100px 100px 90px', gap: 10, padding: '6px 12px', fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em', background: t.dlgBg, borderBottom: `1px solid ${t.divider}` }}>
                    <span>Object</span>
                    <span style={{ textAlign: 'right' }}>Before</span>
                    <span style={{ textAlign: 'right' }}>This one</span>
                    <span style={{ textAlign: 'right' }}>Change</span>
                  </div>
                  {changes.map((c) => (
                    <div key={c.name} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 100px 100px 90px', gap: 10, alignItems: 'center', padding: '6px 12px', fontSize: 12.5, borderBottom: `1px solid ${t.divider}`, fontVariantNumeric: 'tabular-nums' }}>
                      <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{c.name}</span>
                      <span style={{ textAlign: 'right', color: t.text2 }}>{c.before === null ? 'not in it' : c.before.toLocaleString()}</span>
                      <span style={{ textAlign: 'right' }}>{c.after === null ? 'not in it' : c.after.toLocaleString()}</span>
                      <span style={{ textAlign: 'right', fontWeight: 700, color: c.change < 0 ? t.danger : c.change > 0 ? tone('green')[1] : t.text2 }}>{changeText(c.change)}</span>
                    </div>
                  ))}
                  {!changes.length && <Placeholder>Every object has the same number of records.</Placeholder>}
                </div>
              </>
            )}
          </>
        )}
      </div>
      <Footer>
        <SecondaryButton onClick={onReveal}>
          <FolderOpen size={14} strokeWidth={2} aria-hidden />
          {mac ? 'Show in Finder' : 'Show in File Explorer'}
        </SecondaryButton>
        {onRestore && (
          <SecondaryButton onClick={onRestore}>
            <Undo2 size={14} strokeWidth={2} aria-hidden />
            Restore…
          </SecondaryButton>
        )}
        <PrimaryButton onClick={onClose}>Done</PrimaryButton>
      </Footer>
    </Modal>
  );
}

function DeleteDialog({ past, later, onClose, onDone }: { past: PastBackup; later: number; onClose: () => void; onDone: () => void }) {
  const { act } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const b = await getBackend();
      await b.backupDelete(past.path);
      act.toast('Backup deleted');
      onDone();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} labelledBy="od-bkdel-title" width={480}>
      <DialogTitle id="od-bkdel-title" title="Delete this backup?" sub={past.folderName} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        <span>
          sfDesk deletes {past.zipBytes !== null ? 'the zip' : 'the folder and everything in it'}: {recordsText(past.records)}, {formatBytes(past.zipBytes ?? past.bytes)}. It doesn’t go to the {navigator.userAgent.includes('Mac') ? 'Trash' : 'Recycle Bin'}, and it can’t be undone.
        </span>
        {past.kind === 'full' && later > 0 && <Note tone="amber">{`${backupsText(later)} of changes came after it. Without a full backup before them, they only hold what changed.`}</Note>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton danger onClick={go} disabled={busy}>
          {busy && <Spinner size={13} color="#ffffff" />}
          {busy ? 'Deleting…' : 'Delete backup'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}
