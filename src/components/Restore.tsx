// Restore: puts records from a backup back into an org. It opens from a backup on
// the Backup page's History tab. It compares the backup with the org first (that
// only reads), shows per object what was deleted and what changed since, and
// writes back only what the person picks, after asking on production. The core
// does the work (src-tauri/src/restore.rs).

import { ArrowLeft, FolderOpen, Square } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getBackend } from '../lib/backend';
import { filesText, objectsText, recordsText, tookText, type PastBackup } from '../lib/backup';
import { formatBytes } from '../lib/logs';
import {
  canPutBack,
  chainText,
  choiceList,
  defaultChoices,
  deletedOf,
  normalizeSource,
  planTotals,
  putBackBlock,
  restoreBusy,
  restorePhaseText,
  restoreProgress,
  restoreSummary,
  restoreTone,
  rollBackBlock,
  rollBackCount,
  type Choices,
  type RestoreObject,
  type RestoreSource,
  type RestoreStatus,
} from '../lib/restore';
import { errorText, isSfError, type Org, type ProductionOrg } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { DialogTitle, Fold, Problem } from './BackupParts';
import { Hint, Note, Step } from './DataIO';
import { Footer, Modal } from './Dialogs';
import { useTick } from './Overlays';
import { ErrorAlert, Placeholder, RunError, SignInAgain } from './Page';
import { Badge, Meter, SearchField, Select, StatCard, Tabs } from './Panels';
import { PrimaryButton, SecondaryButton, Spinner } from './ui';

/** Production orgs confirmed this session for a restore, by target: they aren't asked about again. */
const confirmedOrgs = new Map<string, ProductionOrg>();

/** The restore comparing or applying, or the last one: every second while one works and the page shows, less often otherwise. */
export function useRestoreStatus(visible: boolean): [RestoreStatus | null, (next?: RestoreStatus | null) => void] {
  const [status, setStatus] = useState<RestoreStatus | null>(null);
  const [kick, setKick] = useState(0);
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const b = await getBackend();
      const next = await b.restoreStatus().catch(() => null);
      if (gone) return;
      setStatus(next);
      const busy = restoreBusy(next);
      timer = setTimeout(poll, busy ? (visible ? 1000 : 5000) : visible ? 10_000 : 30_000);
    };
    poll();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [visible, kick]);
  const refresh = useCallback((next?: RestoreStatus | null) => {
    if (next !== undefined) setStatus(next);
    setKick((k) => k + 1);
  }, []);
  return [status, refresh];
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const kindNote = (o: Org) => (o.kind === 'prod' ? ' (production)' : o.kind === 'sandbox' ? ' (sandbox)' : o.kind === 'scratch' ? ' (scratch)' : '');
const sameOrg = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.slice(0, 15) === b.slice(0, 15);

/** The Restore page for one backup, in place of the History list. */
export function RestorePanel({ org, past, status, refresh, onBack }: { org: Org; past: PastBackup; status: RestoreStatus | null; refresh: (next?: RestoreStatus | null) => void; onBack: () => void }) {
  const { t } = useUi();
  const { act } = useStore();
  const [source, setSource] = useState<RestoreSource | null>(null);
  const [sourceError, setSourceError] = useState<unknown>(null);
  useEffect(() => {
    let gone = false;
    getBackend()
      .then((b) => b.restoreSource(past.path))
      .then((r) => !gone && setSource(normalizeSource(r)))
      .catch((e) => !gone && setSourceError(e));
    return () => {
      gone = true;
    };
  }, [past.path]);

  const mine = status && status.backup === past.path ? status : null;
  const other = status && !mine && restoreBusy(status) ? status : null;
  const mode = !mine ? 'setup' : restoreBusy(mine) ? 'working' : mine.state === 'compared' ? 'compared' : mine.log ? 'result' : 'setup';

  const stop = async () => {
    const b = await getBackend();
    await b.restoreStop().catch((e) => act.toast(errorText(e), 'error'));
    refresh();
  };
  /** Puts the comparison or the finished restore away. */
  const clear = async (then?: () => void) => {
    const b = await getBackend();
    try {
      await b.restoreClear();
      refresh(null);
      then?.();
    } catch (e) {
      act.toast(errorText(e), 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 1100, padding: '16px 18px 48px' }}>
      <div>
        <SecondaryButton onClick={onBack} style={{ height: 28, fontSize: 12.5 }}>
          <ArrowLeft size={13} strokeWidth={2} aria-hidden />
          All backups
        </SecondaryButton>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Restore from the {past.kind === 'full' ? 'full backup' : 'backup'} of {when(past.started)}</h2>
        <span style={{ fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>
          {source ? `Records as they were then, read from ${chainText(source)}.` : sourceError === null ? 'Reading the backup…' : ''}
          {past.zipBytes !== null ? ' It’s zipped; sfDesk reads it without unzipping.' : ''}
        </span>
      </div>
      {sourceError !== null && <ErrorAlert>Couldn’t read the backup: {errorText(sourceError)}</ErrorAlert>}
      {other && (
        <Note tone="amber">
          A restore from {other.backupName} into {other.targetName || other.target} is running; one runs at a time.{' '}
          <button type="button" onClick={stop} style={{ padding: 0, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}>
            Stop it
          </button>
        </Note>
      )}
      {mode === 'setup' && source && <Setup key={mine?.id ?? 0} org={org} past={past} source={source} last={mine} busyElsewhere={!!other} refresh={refresh} />}
      {mode === 'working' && mine && <Working s={mine} onStop={stop} />}
      {mode === 'compared' && mine && <Compared key={mine.id} s={mine} refresh={refresh} onAgain={() => clear()} />}
      {mode === 'result' && mine && <Result s={mine} onAgain={() => clear()} onDone={() => clear(onBack)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pick the org and objects, then compare
// ---------------------------------------------------------------------------

function Setup({ org, past, source, last, busyElsewhere, refresh }: { org: Org; past: PastBackup; source: RestoreSource; last: RestoreStatus | null; busyElsewhere: boolean; refresh: (next?: RestoreStatus | null) => void }) {
  const { s } = useStore();
  const { t } = useUi();
  const lastTarget = last ? s.orgs.find((o) => o.target === last.target || o.username === last.target) : undefined;
  const [targetUser, setTargetUser] = useState<string | null>(lastTarget?.username ?? null);
  const target = s.orgs.find((o) => o.username === (targetUser ?? source.username)) ?? s.orgs.find((o) => o.username === past.username) ?? org;
  const [picked, setPicked] = useState<Set<string>>(() => new Set(last?.objects.map((o) => o.name) ?? []));
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const q = search.trim().toLowerCase();
  const rows = useMemo(() => [...source.objects].sort((a, b) => (b.records ?? -1) - (a.records ?? -1) || a.name.localeCompare(b.name)), [source.objects]);
  const shown = rows.filter((r) => !q || r.name.toLowerCase().includes(q));
  const pickable = (r: { records: number | null }) => r.records !== 0;
  const elsewhere = !!source.orgId && !!target.orgId && !sameOrg(source.orgId, target.orgId);
  const setMany = (names: string[], on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      for (const x of names) {
        if (on) n.add(x);
        else n.delete(x);
      }
      return n;
    });

  const compare = async () => {
    setBusy(true);
    setError(null);
    try {
      const b = await getBackend();
      const next = await b.restoreCompare({ target: target.target, targetName: target.name, backup: past.path, objects: rows.filter((r) => picked.has(r.name)).map((r) => r.name) });
      refresh(next);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
      {last && last.state === 'failed' && last.error && (
        <ErrorAlert action={last.signIn && lastTarget && lastTarget.kind !== 'scratch' ? <SignInAgain org={lastTarget} /> : undefined}>Comparing failed: {last.error}</ErrorAlert>
      )}
      {last && last.state === 'stopped' && <Hint>Comparing was stopped. Nothing in {last.targetName || last.target} changed.</Hint>}
      {!source.whole && (
        <Note tone="amber">
          There’s no full backup before this backup of changes in the folder, so sfDesk only has the records these backups copied: ones created, changed or deleted in them. Anything older can’t come back from here.
        </Note>
      )}
      <Step n={1} title="Restore into" done={!!target}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Select label="Org to restore into" plain value={target.username} options={s.orgs.map((o) => ({ value: o.username, label: `${o.name}${kindNote(o)}` }))} onChange={setTargetUser} width={340} />
        </div>
        {elsewhere ? (
          <Note tone="amber">
            This backup is of another org{source.username ? ` (${source.username})` : ''}. sfDesk matches records by Id, and only that org, or a sandbox copied from it after the backup, has the same Ids. In {target.name}, every record in the backup looks deleted, and putting them back inserts copies.
          </Note>
        ) : (
          <Hint>The org the backup came from, or a Full or Partial Copy sandbox made from it after the backup: records are matched by Id.{target.kind === 'prod' ? ' sfDesk asks before it changes anything in a production org.' : ''}</Hint>
        )}
      </Step>
      <Step n={2} title="Objects" done={picked.size > 0}>
        <div style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', borderBottom: `1px solid ${t.divider}` }}>
            <span style={{ fontSize: 13 }}>
              <strong>{objectsText(picked.size)}</strong> picked
            </span>
            <SearchField value={search} onChange={setSearch} placeholder="Search objects" width={200} />
            <span style={{ flex: 1 }} />
            <SecondaryButton onClick={() => setMany(shown.filter(pickable).map((r) => r.name), true)} disabled={!shown.length} style={{ height: 28, fontSize: 12.5 }}>
              {q ? 'Pick these' : 'Pick all'}
            </SecondaryButton>
            <SecondaryButton onClick={() => setMany(shown.map((r) => r.name), false)} disabled={!shown.length} style={{ height: 28, fontSize: 12.5 }}>
              {q ? 'Leave these out' : 'Pick none'}
            </SecondaryButton>
          </div>
          <div role="group" aria-label="Objects to restore" style={{ maxHeight: 300, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gridAutoRows: 34, alignContent: 'start', gap: 2, padding: 6 }}>
            {!shown.length && <span style={{ gridColumn: '1 / -1', padding: '8px 6px', fontSize: 12.5, color: t.text2 }}>{q ? `No objects match “${search.trim()}”.` : 'The backup has no records.'}</span>}
            {shown.map((r) => {
              const on = picked.has(r.name);
              const can = pickable(r);
              return (
                <label key={r.name} title={can ? r.name : `${r.name}: the backup has no records of it`} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, padding: '4px 8px 4px 6px', borderRadius: t.fieldRadius, fontSize: 13, cursor: can ? 'pointer' : 'default', opacity: on ? 1 : 0.72 }}>
                  <input type="checkbox" checked={on} disabled={!can && !on} onChange={() => setMany([r.name], !on)} style={{ flex: '0 0 auto', width: 14, height: 14, margin: 0, accentColor: t.accent }} />
                  <span style={{ minWidth: 0, flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</span>
                  <span style={{ flex: '0 0 auto', fontSize: 12, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{r.records === null ? 'changes' : r.records.toLocaleString()}</span>
                </label>
              );
            })}
          </div>
        </div>
        <Hint>Pick the objects whose records you want back. Deleting a record often deletes its children too (an Account takes its Contacts, Opportunities and Cases with it), so pick those as well: sfDesk puts parents back first and links the children to them.</Hint>
      </Step>
      <Step n={3} title="Compare" off={!picked.size}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <PrimaryButton onClick={compare} disabled={busy || !picked.size || busyElsewhere}>
            {busy && <Spinner size={13} color="#ffffff" />}
            Compare with {target.name}
          </PrimaryButton>
        </div>
        {error !== null && <RunError error={error} org={target} />}
        <Hint>This only reads. sfDesk exports the picked objects from {target.name}, deleted records too, and lines them up with the backup. Nothing changes until you pick what to restore and say so.</Hint>
      </Step>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Comparing or restoring
// ---------------------------------------------------------------------------

function Working({ s, onStop }: { s: RestoreStatus; onStop: () => void }) {
  const { t } = useUi();
  useTick(1000);
  const [stopping, setStopping] = useState(false);
  const share = restoreProgress(s);
  const comparing = s.state === 'comparing';
  const into = s.targetName || s.target;
  const picked = s.objects.filter((o) => o.putBack || o.rollBack);
  const sum = (list: RestoreObject[], f: (o: RestoreObject) => number) => list.reduce((n, o) => n + f(o), 0);
  const compared = s.objects.filter((o) => o.state === 'compared' || o.state === 'failed');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Spinner size={14} />
        <span style={{ flex: '1 1 240px', display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
          <strong style={{ fontSize: 14 }}>{comparing ? `Comparing the backup with ${into}` : `Restoring into ${into}`}</strong>
          <span style={{ fontSize: 12.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{restorePhaseText(s)}</span>
        </span>
        <span style={{ fontSize: 13, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{Math.floor(share * 100)}%</span>
        <SecondaryButton
          onClick={() => {
            setStopping(true);
            onStop();
          }}
          disabled={stopping}
          style={{ height: 28, fontSize: 12.5 }}
        >
          <Square size={11} strokeWidth={2.4} fill="currentColor" aria-hidden />
          {stopping ? 'Stopping…' : 'Stop'}
        </SecondaryButton>
      </div>
      <Meter value={share} tone="accent" height={8} label={comparing ? 'Comparing' : 'Restore progress'} />
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {comparing ? (
          <>
            <StatCard label="Objects" value={`${compared.length.toLocaleString()} / ${s.objects.length.toLocaleString()}`} sub="compared" />
            <StatCard label="Deleted since" value={sum(compared, deletedOf).toLocaleString()} sub={`${sum(compared, (o) => o.bin).toLocaleString()} in the Recycle Bin`} />
            <StatCard label="Changed since" value={sum(compared, (o) => o.changed).toLocaleString()} sub="records" />
          </>
        ) : (
          <>
            <StatCard label="Put back" value={sum(picked, (o) => o.undeleted + o.inserted).toLocaleString()} sub={`${sum(picked, (o) => o.undeleted).toLocaleString()} undeleted, ${sum(picked, (o) => o.inserted).toLocaleString()} inserted`} />
            <StatCard label="Rolled back" value={sum(picked, (o) => o.updated).toLocaleString()} sub="records" />
            <StatCard label="Failed" value={sum(picked, (o) => o.failed).toLocaleString()} sub="the log says why" tone={sum(picked, (o) => o.failed) ? 'amber' : undefined} />
          </>
        )}
        <StatCard label="Time" value={tookText(s.started, null)} sub={`Started ${new Date(s.started).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`} />
      </div>
      <Hint>
        {comparing
          ? 'Comparing only reads. You can leave this page or work elsewhere in sfDesk meanwhile.'
          : 'You can leave this page or work elsewhere in sfDesk meanwhile. Stopping keeps what’s already written, and the log lists it.'}
      </Hint>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Compared: choose what to restore
// ---------------------------------------------------------------------------

const COMPARED_COLUMNS = 'minmax(170px, 1.5fr) 90px 120px minmax(150px, 1.3fr) 90px 150px';

function Compared({ s, refresh, onAgain }: { s: RestoreStatus; refresh: (next?: RestoreStatus | null) => void; onAgain: () => void }) {
  const { t, tone } = useUi();
  const [choices, setChoices] = useState<Choices>(() => defaultChoices(s));
  const [show, setShow] = useState<'diff' | 'all'>('diff');
  const [search, setSearch] = useState('');
  const [fieldsOf, setFieldsOf] = useState<RestoreObject | null>(null);
  const [confirming, setConfirming] = useState(false);
  const differs = (o: RestoreObject) => o.state === 'failed' || deletedOf(o) > 0 || o.changed > 0;
  const q = search.trim().toLowerCase();
  const withDiffs = s.objects.filter(differs);
  const shown = (show === 'diff' ? withDiffs : s.objects).filter((o) => !q || o.name.toLowerCase().includes(q) || o.label.toLowerCase().includes(q));
  const totals = planTotals(s, choices);
  const compared = s.objects.filter((o) => o.state === 'compared');
  const failed = s.objects.filter((o) => o.state === 'failed');
  const sum = (f: (o: RestoreObject) => number) => compared.reduce((n, o) => n + f(o), 0);
  const set = (name: string, change: Partial<Choices[string]>) => setChoices((c) => ({ ...c, [name]: { ...(c[name] ?? { putBack: false, rollBack: false, fields: null }), ...change } }));
  const into = s.targetName || s.target;
  const plan = planLines(totals);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <StatCard label="Deleted since" value={sum(deletedOf).toLocaleString()} sub={`${sum((o) => o.bin).toLocaleString()} still in the Recycle Bin`} tone={sum(deletedOf) ? 'amber' : undefined} />
        <StatCard label="Changed since" value={sum((o) => o.changed).toLocaleString()} sub="records the backup has older values of" />
        <StatCard label="New since" value={sum((o) => o.added).toLocaleString()} sub="not in the backup; left as they are" />
        <StatCard label="Compared" value={objectsText(compared.length)} sub={failed.length ? `${failed.length.toLocaleString()} couldn’t be compared` : `with ${into}`} tone={failed.length ? 'amber' : undefined} />
      </div>
      {s.otherOrg && (
        <Note tone="amber">
          The backup is of another org (org ID {s.otherOrg}). Records are matched by Id, so unless {into} is a sandbox copied from it after the backup, every record looks deleted and putting them back inserts copies.
        </Note>
      )}
      {!s.whole && <Note tone="amber">There’s no full backup before this one, so only records these backups of changes copied can come back.</Note>}
      <div role="table" aria-label="Objects compared" style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', borderBottom: `1px solid ${t.divider}` }}>
          <Tabs
            items={[
              { key: 'diff', label: 'With differences', count: withDiffs.length },
              { key: 'all', label: 'All', count: s.objects.length },
            ]}
            value={show}
            onChange={setShow}
            label="Objects"
          />
          <SearchField value={search} onChange={setSearch} placeholder="Search objects" width={200} />
        </div>
        <div role="row" style={{ display: 'grid', gridTemplateColumns: COMPARED_COLUMNS, gap: 10, alignItems: 'center', padding: '7px 12px', fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: `1px solid ${t.divider}` }}>
          <span role="columnheader">Object</span>
          <span role="columnheader" style={{ textAlign: 'right' }}>
            In backup
          </span>
          <span role="columnheader" style={{ textAlign: 'right' }}>
            Deleted since
          </span>
          <span role="columnheader">Changed since</span>
          <span role="columnheader">Put back</span>
          <span role="columnheader">Roll back</span>
        </div>
        {shown.map((o) => {
          const c = choices[o.name];
          const noPut = putBackBlock(o);
          const noRoll = rollBackBlock(o);
          const bad = o.state === 'failed';
          const top = [...o.fields].sort((a, b) => b.count - a.count).slice(0, 3);
          return (
            <div key={o.name} role="row" style={{ display: 'grid', gridTemplateColumns: COMPARED_COLUMNS, gap: 10, alignItems: 'center', padding: '7px 12px', fontSize: 13, borderBottom: `1px solid ${t.divider}` }}>
              <span role="cell" style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{o.label}</span>
                {o.label !== o.name && <span style={{ fontSize: 11.5, color: t.text2, overflowWrap: 'anywhere' }}>{o.name}</span>}
                {o.message && <span style={{ fontSize: 11.5, color: bad ? t.danger : tone('amber')[1], overflowWrap: 'anywhere' }}>{o.message}</span>}
              </span>
              <span role="cell" title={o.whole ? undefined : 'Only what the backups of changes copied'} style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: t.text2 }}>
                {bad ? '–' : o.inBackup.toLocaleString()}
              </span>
              <span role="cell" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', fontVariantNumeric: 'tabular-nums' }}>
                <span style={{ fontWeight: deletedOf(o) ? 700 : 400, color: deletedOf(o) ? t.danger : t.text2 }}>{bad ? '–' : deletedOf(o).toLocaleString()}</span>
                {o.bin > 0 && <span style={{ fontSize: 11.5, color: t.text2 }}>{o.bin.toLocaleString()} in the bin</span>}
              </span>
              <span role="cell" style={{ minWidth: 0, display: 'flex', flexDirection: 'column', fontVariantNumeric: 'tabular-nums' }}>
                <span style={{ fontWeight: o.changed ? 700 : 400, color: o.changed ? t.text : t.text2 }}>{bad ? '–' : o.changed.toLocaleString()}</span>
                {top.length > 0 && (
                  <span title={o.fields.map((f) => `${f.label}: ${f.count.toLocaleString()}`).join('\n')} style={{ fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {top.map((f) => `${f.label} ${f.count.toLocaleString()}`).join(' · ')}
                    {o.fields.length > top.length ? ` · +${o.fields.length - top.length}` : ''}
                  </span>
                )}
              </span>
              <span role="cell">
                <label title={noPut ?? `Undelete ${o.bin && o.canUndelete ? 'what’s in the Recycle Bin and insert the rest again' : 'nothing; insert them again'}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: noPut ? 'default' : 'pointer', opacity: noPut ? 0.45 : 1 }}>
                  <input type="checkbox" aria-label={`Put back deleted ${o.label} records`} checked={!noPut && !!c?.putBack} disabled={!!noPut || bad} onChange={() => set(o.name, { putBack: !c?.putBack })} style={{ width: 14, height: 14, margin: 0, accentColor: t.accent }} />
                  <span style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>{noPut || bad ? '' : deletedOf(o).toLocaleString()}</span>
                </label>
              </span>
              <span role="cell" style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <label title={noRoll ?? 'Give changed records the backup’s values again'} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: noRoll ? 'default' : 'pointer', opacity: noRoll ? 0.45 : 1 }}>
                  <input type="checkbox" aria-label={`Roll back changed ${o.label} records`} checked={!noRoll && !!c?.rollBack} disabled={!!noRoll || bad} onChange={() => set(o.name, { rollBack: !c?.rollBack })} style={{ width: 14, height: 14, margin: 0, accentColor: t.accent }} />
                  <span style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>{noRoll || bad ? '' : rollBackCount(o, c?.fields ?? null).toLocaleString()}</span>
                </label>
                {!noRoll && !bad && o.fields.length > 0 && (
                  <button type="button" onClick={() => setFieldsOf(o)} style={{ minWidth: 0, padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {c?.fields ? `${c.fields.length} of ${o.fields.length} fields` : 'All fields'}
                  </button>
                )}
              </span>
            </div>
          );
        })}
        {!shown.length && <Placeholder>{q ? `No objects match “${search.trim()}”.` : show === 'diff' ? `Nothing was deleted or changed since the backup in the objects compared. ${into} has every record the backup has, as it was.` : 'No objects.'}</Placeholder>}
      </div>
      <Hint>Put back undeletes records still in the Recycle Bin, which keep their Ids, and inserts the rest again with new Ids. Roll back gives changed records the backup’s values again, replacing edits made since. Records created since the backup are left as they are.</Hint>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '12px 14px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
        <span style={{ flex: '1 1 300px', fontSize: 13, lineHeight: 1.45 }}>{plan.length ? <>Restoring will {joinWords(plan)}, in {objectsText(totals.objects)}.</> : <span style={{ color: t.text2 }}>Tick Put back or Roll back on the objects you want restored.</span>}</span>
        <SecondaryButton onClick={onAgain}>Compare again</SecondaryButton>
        <PrimaryButton onClick={() => setConfirming(true)} disabled={!plan.length}>
          Restore…
        </PrimaryButton>
      </div>
      {fieldsOf && <FieldsDialog o={fieldsOf} fields={choices[fieldsOf.name]?.fields ?? null} onClose={() => setFieldsOf(null)} onPick={(fields) => set(fieldsOf.name, { fields, rollBack: true })} />}
      {confirming && <ConfirmDialog s={s} choices={choices} onClose={() => setConfirming(false)} onStarted={(next) => refresh(next)} />}
    </div>
  );
}

/** "undelete 31 records from the Recycle Bin", "insert 4 records again", ... */
function planLines(t: ReturnType<typeof planTotals>): string[] {
  return [t.undelete ? `undelete ${recordsText(t.undelete)} from the Recycle Bin` : '', t.insert ? `insert ${recordsText(t.insert)} again${t.files ? ` (${filesText(t.files)} with them)` : ''}` : '', t.update ? `roll back ${recordsText(t.update)}` : ''].filter(Boolean);
}

const joinWords = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

function FieldsDialog({ o, fields, onClose, onPick }: { o: RestoreObject; fields: string[] | null; onClose: () => void; onPick: (fields: string[] | null) => void }) {
  const { t } = useUi();
  const [all, setAll] = useState(fields === null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(fields ?? o.fields.map((f) => f.name)));
  const list = [...o.fields].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const radio = { width: 14, height: 14, margin: 0, accentColor: t.accent };
  return (
    <Modal onClose={onClose} labelledBy="od-rsfields-title" width={480}>
      <DialogTitle id="od-rsfields-title" title={`Fields to roll back on ${o.label}`} sub="Changed records get the backup’s value in these fields. Other fields keep what they have now." onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '0 24px', fontSize: 13 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input type="radio" name="od-rsfields" checked={all} onChange={() => setAll(true)} style={radio} />
          Every field that differs ({o.fields.length.toLocaleString()})
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input type="radio" name="od-rsfields" checked={!all} onChange={() => setAll(false)} style={radio} />
          Only these
        </label>
        <div role="group" aria-label="Fields" style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, padding: 4, border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, opacity: all ? 0.5 : 1 }} inert={all || undefined}>
          {list.map((f) => (
            <label key={f.name} title={f.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={picked.has(f.name)}
                onChange={() =>
                  setPicked((p) => {
                    const n = new Set(p);
                    if (n.has(f.name)) n.delete(f.name);
                    else n.add(f.name);
                    return n;
                  })
                }
                style={radio}
              />
              <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.label}</span>
              <span style={{ fontSize: 12, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{recordsText(f.count)}</span>
            </label>
          ))}
        </div>
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton
          disabled={!all && !picked.size}
          onClick={() => {
            onPick(all ? null : list.filter((f) => picked.has(f.name)).map((f) => f.name));
            onClose();
          }}
        >
          Done
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function ConfirmDialog({ s, choices, onClose, onStarted }: { s: RestoreStatus; choices: Choices; onClose: () => void; onStarted: (next: RestoreStatus) => void }) {
  const { t } = useUi();
  const [prod, setProd] = useState<ProductionOrg | null>(() => confirmedOrgs.get(s.target) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const totals = planTotals(s, choices);
  const into = s.targetName || s.target;
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const b = await getBackend();
      const next = await b.restoreApply({ id: s.id, choices: choiceList(s, choices), confirmed: prod?.confirm ?? null });
      if (prod) confirmedOrgs.set(s.target, prod);
      onStarted(next);
      onClose();
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) setProd(e.production);
      else setError(e);
      setBusy(false);
    }
  };
  const item = { margin: 0, lineHeight: 1.5 };
  return (
    <Modal onClose={onClose} labelledBy="od-rsgo-title" width={540}>
      <DialogTitle id="od-rsgo-title" title={`Restore into ${into}?`} sub={`From the backup of ${when(s.backupStarted)}, in ${objectsText(totals.objects)}.`} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {totals.undelete > 0 && <li style={item}>Undeletes {recordsText(totals.undelete)} from the Recycle Bin. They keep their Ids.</li>}
          {totals.insert > 0 && (
            <li style={item}>
              Inserts {recordsText(totals.insert)} again{totals.files ? `, with their ${filesText(totals.files)}` : ''}. They get new Ids: sfDesk points lookups at them, and the log maps each old Id to its new one. Created By and Created Date will show you and today.
            </li>
          )}
          {totals.update > 0 && <li style={item}>Rolls back {recordsText(totals.update)}: their fields get the backup’s values, replacing changes made since.</li>}
        </ul>
        <Hint>Validation rules, triggers and flows run as usual. Records Salesforce refuses are listed afterwards, and the log next to the backup says why.</Hint>
        {prod && (
          <Note tone="amber">
            {prod.orgId ? (
              <>
                <strong>{into} is a production org.</strong> Salesforce reports it as {prod.orgName ?? 'this org'}
                {[prod.edition, `org ID ${prod.orgId}`].filter(Boolean).length ? ` (${[prod.edition, `org ID ${prod.orgId}`].filter(Boolean).join(', ')})` : ''}. Restoring changes real data there.
              </>
            ) : (
              <>
                <strong>sfDesk couldn’t check what kind of org {into} is,</strong> so it treats it as production. Restoring changes real data there.
              </>
            )}
          </Note>
        )}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
        {!prod && <span style={{ fontSize: 12, color: t.text2 }}>It can’t be undone from sfDesk, but a backup taken first can put things back again.</span>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose} disabled={busy}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger={!!prod} onClick={go} disabled={busy}>
          {busy && <Spinner size={13} color="#ffffff" />}
          {busy ? 'Starting…' : prod ? 'Restore on production' : 'Restore'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Finished
// ---------------------------------------------------------------------------

const RESULT_COLUMNS = 'minmax(170px, 1.5fr) 110px 100px 110px 100px 90px';

function Result({ s, onAgain, onDone }: { s: RestoreStatus; onAgain: () => void; onDone: () => void }) {
  const { s: st, act } = useStore();
  const { t, mac } = useUi();
  const picked = s.objects.filter((o) => o.putBack || o.rollBack);
  const problems = picked.reduce((n, o) => n + o.problems.length, 0);
  const failed = picked.reduce((n, o) => n + o.failed, 0);
  const target = st.orgs.find((o) => o.target === s.target || o.username === s.target);
  const reveal = async () => {
    const b = await getBackend();
    await b.restoreReveal().catch((e) => act.toast(errorText(e), 'error'));
  };
  const badge = (o: RestoreObject) =>
    o.state === 'restored' ? (o.failed ? <Badge tone="amber">Partly</Badge> : <Badge tone="green">Done</Badge>) : o.state === 'failed' ? <Badge tone="red">Failed</Badge> : o.state === 'skipped' ? <Badge tone="gray">Not reached</Badge> : <Badge tone="gray">{o.state}</Badge>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Note tone={restoreTone(s)}>
        <strong>{restoreSummary(s)}</strong> Took {tookText(s.started, s.finished)}.
        {s.linked ? ` Pointed ${s.linked.toLocaleString()} ${s.linked === 1 ? 'lookup' : 'lookups'} at records that came back with new Ids.` : ''}
        {s.files.total ? ` Re-attached ${s.files.done.toLocaleString()} of ${filesText(s.files.total)}${s.files.bytes ? ` (${formatBytes(s.files.bytes)})` : ''}.` : ''}
      </Note>
      {s.error && <ErrorAlert action={s.signIn && target && target.kind !== 'scratch' ? <SignInAgain org={target} /> : undefined}>{s.error}</ErrorAlert>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <SecondaryButton onClick={reveal}>
          <FolderOpen size={14} strokeWidth={2} aria-hidden />
          {mac ? 'Show the log in Finder' : 'Show the log in File Explorer'}
        </SecondaryButton>
        <SecondaryButton onClick={onAgain}>Compare again</SecondaryButton>
        <PrimaryButton onClick={onDone}>Done</PrimaryButton>
      </div>
      <div role="table" aria-label="What was restored" style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg, overflow: 'hidden' }}>
        <div role="row" style={{ display: 'grid', gridTemplateColumns: RESULT_COLUMNS, gap: 10, alignItems: 'center', padding: '7px 12px', fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: `1px solid ${t.divider}` }}>
          <span role="columnheader">Object</span>
          <span role="columnheader" style={{ textAlign: 'right' }}>
            Undeleted
          </span>
          <span role="columnheader" style={{ textAlign: 'right' }}>
            Inserted
          </span>
          <span role="columnheader" style={{ textAlign: 'right' }}>
            Rolled back
          </span>
          <span role="columnheader" style={{ textAlign: 'right' }}>
            Failed
          </span>
          <span role="columnheader">Status</span>
        </div>
        {picked.map((o) => (
          <div key={o.name} role="row" style={{ display: 'grid', gridTemplateColumns: RESULT_COLUMNS, gap: 10, alignItems: 'center', padding: '7px 12px', fontSize: 13, borderBottom: `1px solid ${t.divider}`, fontVariantNumeric: 'tabular-nums' }}>
            <span role="cell" style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{o.label}</span>
              {o.message && <span style={{ fontSize: 11.5, color: t.text2, overflowWrap: 'anywhere' }}>{o.message}</span>}
            </span>
            <span role="cell" style={{ textAlign: 'right' }}>
              {o.putBack ? o.undeleted.toLocaleString() : '–'}
            </span>
            <span role="cell" style={{ textAlign: 'right' }}>
              {o.putBack ? o.inserted.toLocaleString() : '–'}
            </span>
            <span role="cell" style={{ textAlign: 'right' }}>
              {o.rollBack ? o.updated.toLocaleString() : '–'}
            </span>
            <span role="cell" style={{ textAlign: 'right', fontWeight: o.failed ? 700 : 400, color: o.failed ? t.danger : t.text2 }}>
              {o.failed.toLocaleString()}
            </span>
            <span role="cell">{badge(o)}</span>
          </div>
        ))}
        {!picked.length && <Placeholder>Nothing was picked to restore.</Placeholder>}
      </div>
      <Fold title="Records Salesforce refused" count={failed} tone="amber">
        {picked.flatMap((o) =>
          o.problems.map((p, i) => (
            <Problem key={`${o.name}:${p.id}:${i}`} name={`${o.label} ${p.id}`}>
              {p.message}
            </Problem>
          )),
        )}
        {failed > problems && <span>The full list is in the log.</span>}
      </Fold>
      <Hint>
        The log is a folder next to the backup: a CSV per object with each record’s old Id, its new Id, what was done and any problem, and restore.json describing the restore. {canPutBackAny(picked) ? 'Restored records with new Ids are linked to their restored parents.' : ''}
      </Hint>
    </div>
  );
}

const canPutBackAny = (list: RestoreObject[]) => list.some((o) => o.putBack && canPutBack(o) && o.inserted > 0);
