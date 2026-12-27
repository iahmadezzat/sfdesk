// Copy on the Import & Export page: takes records from one org to another of the
// same family (production and its sandboxes, either way), with their related
// records and the ones they point to. It reads both orgs first and says what's new,
// what's there already and what won't fit, then writes only what the person picks,
// after asking on production. The core does the work (src-tauri/src/orgcopy.rs).

import { ArrowLeft, ArrowLeftRight, ArrowRight, ChevronDown, ChevronRight, FolderOpen, Square } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getBackend } from '../lib/backend';
import { objectsText, recordsText, tookText } from '../lib/backup';
import {
  canCopy,
  canCopyObject,
  canUpdate,
  childPath,
  copyBusy,
  copyChoiceList,
  copyCreatedText,
  copyNodes,
  copyNotes,
  copyPhaseText,
  copyProgress,
  copySummary,
  copyTone,
  copyTotals,
  defaultCopyChoices,
  defaultPair,
  familyOf,
  freshOf,
  isSameOrg,
  lostLookups,
  matchedText,
  relatedOf,
  togglePath,
  type CopyChoices,
  type CopyObject,
  type CopyStatus,
  type Related,
} from '../lib/orgcopy';
import { errorText, isSfError, type Org, type ProductionOrg } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { DialogTitle, Fold, Problem } from './BackupParts';
import { Hint, Labeled, Note, ObjectPicker, Step, Steps, type DataPrefs } from './DataIO';
import { Footer, Modal, NumberField } from './Dialogs';
import { useTick } from './Overlays';
import { ErrorAlert, Placeholder, RunError, SignInAgain } from './Page';
import { ago, Badge, Meter, SearchField, Select, StatCard } from './Panels';
import { PrimaryButton, SecondaryButton, Spinner, Switch, fieldStyle } from './ui';
import { useSchema } from './useSchema';

/** Production orgs confirmed this session for a copy, by target: they aren't asked about again. */
const confirmedOrgs = new Map<string, ProductionOrg>();

/** The copy checking or copying, or the last one: every second while one works and the page shows, less often otherwise. */
function useCopyStatus(visible: boolean): [CopyStatus | null, (next?: CopyStatus | null) => void] {
  const [status, setStatus] = useState<CopyStatus | null>(null);
  const [kick, setKick] = useState(0);
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const b = await getBackend();
      const next = await b.copyStatus().catch(() => null);
      if (gone) return;
      setStatus(next);
      timer = setTimeout(poll, copyBusy(next) ? (visible ? 1000 : 5000) : visible ? 10_000 : 60_000);
    };
    poll();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [visible, kick]);
  const refresh = useCallback((next?: CopyStatus | null) => {
    if (next !== undefined) setStatus(next);
    setKick((k) => k + 1);
  }, []);
  return [status, refresh];
}

const kindText = (o: Org) => (o.kind === 'prod' ? 'production' : o.kind === 'dev' ? 'Developer Edition' : 'sandbox');

/** What the person is putting together, kept while a check shows in its place. */
interface Draft {
  /** The related records picked, as paths under the object they're for. */
  picked: { object: string | null; paths: ReadonlySet<string> };
  where: string;
  newestOnly: boolean;
  newest: number;
  pair: { from: string; to: string } | null;
}

export function CopyPanel({ visible, org, prefs, save }: { visible: boolean; org: Org; prefs: DataPrefs; save: (p: Partial<DataPrefs>) => void }) {
  const { s: st, act } = useStore();
  const [status, refresh] = useCopyStatus(visible);
  const [draft, setDraft] = useState<Draft>({ picked: { object: null, paths: new Set() }, where: '', newestOnly: false, newest: 200, pair: null });
  // A stopped or failed check goes back to the steps, with what happened above them.
  const mode = !status ? 'setup' : copyBusy(status) ? 'working' : status.state === 'checked' ? 'checked' : status.log ? 'result' : 'setup';

  const stop = async () => {
    const b = await getBackend();
    await b.copyStop().catch((e) => act.toast(errorText(e), 'error'));
    refresh();
  };
  const clear = async () => {
    const b = await getBackend();
    try {
      await b.copyClear();
      refresh(null);
    } catch (e) {
      act.toast(errorText(e), 'error');
    }
  };
  const orgFor = (which: 'from' | 'to') => st.orgs.find((o) => o.target === status?.[which] || o.username === status?.[which]);

  return (
    <Steps visible={visible}>
      {status && mode !== 'setup' && <Between from={status.fromName} to={status.toName} toOrg={orgFor('to')} />}
      {mode === 'setup' && <Setup visible={visible} org={org} prefs={prefs} save={save} draft={draft} setDraft={setDraft} last={status} signInOrg={status?.signIn ? orgFor(status.signIn) : undefined} refresh={refresh} />}
      {mode === 'working' && status && <Working key={status.state} s={status} onStop={stop} />}
      {mode === 'checked' && status && <Checked key={status.id} s={status} refresh={refresh} onBack={clear} />}
      {mode === 'result' && status && <Result s={status} signInOrg={status.signIn ? orgFor(status.signIn) : undefined} onDone={clear} />}
    </Steps>
  );
}

/** The two orgs of a check or a copy, over what it shows. */
function Between({ from, to, toOrg }: { from: string; to: string; toOrg?: Org }) {
  const { t } = useUi();
  return (
    <h2 style={{ margin: '0 0 -10px', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: 17, fontWeight: 700 }}>
      <span>{from}</span>
      <ArrowRight size={16} strokeWidth={2.2} role="img" aria-label="to" style={{ color: t.text2 }} />
      <span>{to}</span>
      {toOrg?.kind === 'prod' && <Badge tone="amber">Production</Badge>}
    </h2>
  );
}

// ---------------------------------------------------------------------------
// Pick the orgs and records, then check
// ---------------------------------------------------------------------------

function Setup({
  visible,
  org,
  prefs,
  save,
  draft,
  setDraft,
  last,
  signInOrg,
  refresh,
}: {
  visible: boolean;
  org: Org;
  prefs: DataPrefs;
  save: (p: Partial<DataPrefs>) => void;
  draft: Draft;
  setDraft: (f: (d: Draft) => Draft) => void;
  last: CopyStatus | null;
  signInOrg: Org | undefined;
  refresh: (next?: CopyStatus | null) => void;
}) {
  const { s } = useStore();
  const { t } = useUi();
  const change = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));

  // The pair: the person's, while both are still in the active connection's family.
  const family = useMemo(() => familyOf(org, s.orgs, s.settings.orgFamilies, s.sandboxLinks), [org, s.orgs, s.settings.orgFamilies, s.sandboxLinks]);
  const inFamily = (u: string | undefined) => family.find((o) => o.username === u);
  const chosen = { from: inFamily(draft.pair?.from), to: inFamily(draft.pair?.to) };
  const pair = chosen.from && chosen.to ? { from: chosen.from, to: chosen.to } : defaultPair(org, family);
  const [from, to] = [pair?.from ?? null, pair?.to ?? null];
  const setPair = (a: Org, b: Org) => change({ pair: { from: a.username, to: b.username } });
  const pickFrom = (username: string) => {
    const next = inFamily(username);
    if (!next || !to || !from) return;
    // Picking the org that's on the other side turns the copy around.
    const other = isSameOrg(next, to) ? (isSameOrg(from, next) ? family.find((o) => !isSameOrg(o, next)) : from) : to;
    if (other) setPair(next, other);
  };
  const pickTo = (username: string) => {
    const next = inFamily(username);
    if (!next || !to || !from) return;
    const other = isSameOrg(next, from) ? to : from;
    if (!isSameOrg(other, next)) setPair(other, next);
  };
  const option = (o: Org) => ({ value: o.username, label: `${o.name} (${kindText(o)}${o.status === 'expired' ? ', signed out' : ''})` });

  const object = prefs.copyObject;
  const paths = useMemo(() => (draft.picked.object === object ? draft.picked.paths : new Set<string>()), [draft.picked, object]);
  const nodes = object ? copyNodes(object, paths) : [];
  const emailsOff = prefs.copyEmailsOff && to?.kind === 'sandbox';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const signedOut = [from, to].filter((o): o is Org => o?.status === 'expired');
  const ready = !!from && !!to && !!object && !signedOut.length;

  const check = async () => {
    if (!from || !to || !object) return;
    setBusy(true);
    setError(null);
    try {
      const b = await getBackend();
      refresh(
        await b.copyCheck({
          from: from.target,
          fromName: from.name,
          to: to.target,
          toName: to.name,
          nodes,
          condition: draft.where.trim(),
          limit: draft.newestOnly ? draft.newest : null,
          parents: prefs.copyParents,
          emailsOff,
        }),
      );
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (!from || !to) return <NoFamily org={org} family={family} />;
  return (
    <>
      {last?.state === 'failed' && last.error && (
        <ErrorAlert action={signInOrg ? <SignInAgain org={signInOrg} /> : undefined}>
          The check of {last.fromName} and {last.toName} failed: {last.error}
        </ErrorAlert>
      )}
      {last?.state === 'stopped' && <Hint>The check was stopped. Nothing changed in either org.</Hint>}
      <Step n={1} title="From and to" done={!signedOut.length}>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          <Labeled label="Copy from">
            <Select label="Copy from" plain value={from.username} options={family.map(option)} onChange={pickFrom} width={280} />
          </Labeled>
          <SecondaryButton onClick={() => setPair(to, from)} title="Copy the other way" aria-label="Swap from and to" style={{ width: 34, height: 28, padding: 0, justifyContent: 'center' }}>
            <ArrowLeftRight size={14} strokeWidth={2} aria-hidden />
          </SecondaryButton>
          <Labeled label="To">
            <Select label="Copy to" plain value={to.username} options={family.map(option)} onChange={pickTo} width={280} />
          </Labeled>
        </div>
        <Hint>
          {to.kind === 'prod'
            ? `${to.name} is a production org: sfDesk asks before it changes anything there.`
            : 'Between production and its sandboxes, or two sandboxes, in either direction. Connections of other orgs aren’t listed.'}
        </Hint>
        {signedOut.map((o) => (
          <ErrorAlert key={o.username} action={<SignInAgain org={o} />}>
            {o.name} is signed out.
          </ErrorAlert>
        ))}
      </Step>

      <Step n={2} title="What to copy" done={ready} off={from.status === 'expired'}>
        <ObjectPicker key={`${from.username}|${from.status === 'expired'}`} org={from} value={object} onPick={(copyObject) => save({ copyObject })} label="Object" allow={canCopyObject} />
        {object && (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 14, flexWrap: 'wrap' }}>
              <Labeled label="Only records where (optional)" style={{ flex: '1 1 340px', maxWidth: 560 }}>
                <input
                  value={draft.where}
                  onChange={(e) => change({ where: e.target.value })}
                  placeholder={object === 'Account' ? "Name LIKE 'Acme%'" : 'CreatedDate = THIS_MONTH'}
                  spellCheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  style={{ ...fieldStyle(t), height: 32, padding: '0 10px', fontSize: 13, fontFamily: t.mono }}
                />
              </Labeled>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, height: 32, fontSize: 13 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input type="checkbox" checked={draft.newestOnly} onChange={() => change({ newestOnly: !draft.newestOnly })} style={{ width: 14, height: 14, margin: 0, accentColor: t.accent }} />
                  Only the newest
                </label>
                <span style={{ opacity: draft.newestOnly ? 1 : 0.5 }} inert={!draft.newestOnly || undefined}>
                  <NumberField label="How many of the newest records" value={draft.newest} min={1} max={50_000} width={84} height={30} onChange={(newest) => change({ newest })} />
                </span>
              </span>
            </div>
            <Hint>A SOQL condition on {object}. Leave it empty for every record.</Hint>
            <RelatedPicker key={`${from.username}|${object}|${from.status === 'expired'}`} visible={visible} org={from} object={object} picked={paths} onToggle={(p) => change({ picked: { object, paths: togglePath(paths, p) } })} />
          </>
        )}
      </Step>

      <Step n={3} title="Options" off={!ready}>
        <div style={{ maxWidth: 620 }}>
          <Switch
            on={prefs.copyParents}
            onClick={() => save({ copyParents: !prefs.copyParents })}
            title="Bring the records they point to"
            hint={
              prefs.copyParents
                ? `A parent account or a product that ${to.name} doesn’t have comes along, so no lookup is lost.`
                : `Lookups to records ${to.name} doesn’t have stay blank. Ones a record can’t be saved without come anyway.`
            }
          />
          {to.kind === 'sandbox' && (
            <Switch
              on={prefs.copyEmailsOff}
              onClick={() => save({ copyEmailsOff: !prefs.copyEmailsOff })}
              title="Add “.invalid” to copied email addresses"
              hint={`Mail to those addresses can’t arrive. Only email fields change: other personal data is copied as it is, and automation and integrations in ${to.name} can still send.`}
            />
          )}
        </div>
        <Hint>
          Users, queues and record types are never copied: lookups to them point at {to.name}’s own. Files and attachments aren’t copied yet.
          {to.kind !== 'sandbox' && from.kind === 'sandbox' ? ` The “.invalid” an earlier copy put after email addresses comes off again in ${to.name}.` : ''}
        </Hint>
      </Step>

      <Step n={4} title="Check" off={!ready}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <PrimaryButton onClick={check} disabled={busy || !ready}>
            {busy && <Spinner size={13} color="#ffffff" />}
            Check what would be copied
          </PrimaryButton>
          <Hint>This only reads. Nothing changes until you’ve seen it and say so.</Hint>
        </div>
        {error !== null && <RunError error={error} org={from} />}
      </Step>
    </>
  );
}

/** Says why there's nothing to copy to. */
function NoFamily({ org, family }: { org: Org; family: Org[] }) {
  const { act } = useStore();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 640 }}>
      <Note tone="amber">
        <strong>{org.name} has no other org to copy with.</strong>{' '}
        {org.kind === 'scratch'
          ? 'Records are copied between a production org and its sandboxes. Pick one of those as the active connection.'
          : family.length > 1
            ? 'Its other connections are the same org, signed in as someone else.'
            : org.kind === 'sandbox'
              ? 'Connect its production org or another of its sandboxes, and it shows up here.'
              : 'Connect one of its sandboxes, and it shows up here.'}
      </Note>
      {org.kind !== 'scratch' && <Hint>Already connected, but not found? On the Connections page, open the sandbox’s details and pick its production org under Org family.</Hint>}
      <div>
        <SecondaryButton onClick={() => act.openAdd()}>Add a connection</SecondaryButton>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Related records
// ---------------------------------------------------------------------------

/** A tree of related objects to tick: the main object's, and under each ticked one its own. */
function RelatedPicker({ visible, org, object, picked, onToggle }: { visible: boolean; org: Org; object: string; picked: ReadonlySet<string>; onToggle: (path: string) => void }) {
  const { t } = useUi();
  const { names, lookup, need } = useSchema(org, visible);
  const [search, setSearch] = useState('');
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // Each object is described once its related records show.
  const wanted = [object, ...[...open].map((p) => p.slice(p.lastIndexOf('/') + 1).split('.')[0])];
  const missing = names.length ? wanted.filter((n) => lookup(n) === undefined) : [];
  useEffect(() => {
    if (visible && missing.length) need(missing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, missing.join(',')]);

  const q = search.trim().toLowerCase();
  const info = lookup(object);
  const related = (name: string): Related[] | 'loading' | 'error' => {
    const d = lookup(name);
    return d === undefined ? 'loading' : typeof d === 'string' ? d : relatedOf(d, names);
  };
  const top = related(object);
  const list = typeof top === 'string' ? [] : top;
  const hits = q ? list.filter((r) => r.object.toLowerCase().includes(q) || r.field.toLowerCase().includes(q)) : list;
  const isPicked = (r: Related) => picked.has(childPath('', r));
  const shown = q || more ? hits : hits.filter((r) => r.common || isPicked(r));
  const rest = hits.length - shown.length;

  const flip = (path: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (!n.delete(path)) n.add(path);
      return n;
    });

  const row = (r: Related, parent: string, level: number): ReactNode => {
    const path = childPath(parent, r);
    const on = picked.has(path);
    const isOpen = open.has(path);
    const below = isOpen ? related(r.object) : [];
    return (
      <div key={path} role="treeitem" aria-expanded={isOpen} aria-selected={on} aria-level={level + 1}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 28, paddingLeft: 6 + level * 22, borderRadius: t.fieldRadius }}>
          <button
            type="button"
            onClick={() => flip(path)}
            aria-label={`${isOpen ? 'Hide' : 'Show'} records related to ${r.object}`}
            title={`${isOpen ? 'Hide' : 'Show'} its related records`}
            style={{ flex: '0 0 auto', width: 20, height: 20, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: 5, background: 'transparent', color: t.text2, cursor: 'pointer' }}
          >
            {isOpen ? <ChevronDown size={13} strokeWidth={2.2} aria-hidden /> : <ChevronRight size={13} strokeWidth={2.2} aria-hidden />}
          </button>
          <label style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={on} onChange={() => onToggle(path)} style={{ flex: '0 0 auto', width: 14, height: 14, margin: 0, accentColor: t.accent }} />
            <span style={{ fontWeight: on ? 600 : 400, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.object}</span>
            <span style={{ flex: '0 1 auto', minWidth: 0, fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>by {r.field}</span>
          </label>
        </div>
        {isOpen && (
          <div role="group">
            {typeof below === 'string' ? (
              <span style={{ display: 'block', padding: `4px 0 6px ${54 + level * 22}px`, fontSize: 12.5, color: t.text2 }}>{below === 'loading' ? 'Loading…' : `Couldn’t read ${r.object}.`}</span>
            ) : below.length ? (
              // Going deep brings the long tail of related objects each time: only the usual ones show there.
              below.filter((b) => b.common || picked.has(childPath(path, b))).map((b) => row(b, path, level + 1))
            ) : (
              <span style={{ display: 'block', padding: `4px 0 6px ${54 + level * 22}px`, fontSize: 12.5, color: t.text2 }}>No related records to copy.</span>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>Related records to bring</span>
      <div style={{ display: 'flex', flexDirection: 'column', maxWidth: 620, border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', borderBottom: `1px solid ${t.divider}` }}>
          <SearchField value={search} onChange={setSearch} placeholder="Search related objects" width={220} />
          <span style={{ flex: 1 }} />
          <Hint>{picked.size ? `${objectsText(new Set([...picked].map((p) => p.slice(p.lastIndexOf('/') + 1).split('.')[0])).size)} picked` : `Only ${object}`}</Hint>
        </div>
        <div role="tree" aria-label={`Records related to ${object}`} aria-multiselectable style={{ maxHeight: 300, overflowY: 'auto', padding: 6 }}>
          {info === 'error' ? (
            <span style={{ display: 'block', padding: '8px 6px', fontSize: 12.5, color: t.text2 }}>Couldn’t read {object}’s related objects.</span>
          ) : typeof top === 'string' ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 6px', fontSize: 12.5, color: t.text2 }}>
              <Spinner size={11} /> Reading {object}’s related objects…
            </span>
          ) : (
            <>
              {shown.map((r) => row(r, '', 0))}
              {!shown.length && <span style={{ display: 'block', padding: '8px 6px', fontSize: 12.5, color: t.text2 }}>{q ? `No related objects match “${search.trim()}”.` : 'No related records to copy.'}</span>}
              {rest > 0 && (
                <button type="button" onClick={() => setMore(true)} style={{ margin: '4px 0 2px 32px', padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12.5, cursor: 'pointer' }}>
                  Show {rest.toLocaleString()} more
                </button>
              )}
            </>
          )}
        </div>
      </div>
      <Hint>Ticked ones come with the {object} records they belong to. Open one to bring its own related records too.</Hint>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Checking or copying
// ---------------------------------------------------------------------------

function Working({ s, onStop }: { s: CopyStatus; onStop: () => void }) {
  const { t } = useUi();
  useTick(1000);
  const [stopping, setStopping] = useState(false);
  const checking = s.state === 'checking';
  const share = copyProgress(s);
  const picked = s.objects.filter((o) => o.copy || o.update);
  const sum = (f: (o: CopyObject) => number) => (checking ? s.objects : picked).reduce((n, o) => n + f(o), 0);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Spinner size={14} />
        <span style={{ flex: '1 1 240px', display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
          <strong style={{ fontSize: 14 }}>{checking ? 'Checking what would be copied' : `Copying to ${s.toName}`}</strong>
          <span style={{ fontSize: 12.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{copyPhaseText(s)}</span>
        </span>
        {!checking && <span style={{ fontSize: 13, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{Math.floor(share * 100)}%</span>}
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
      <Meter value={share} tone="accent" height={8} label={checking ? 'Check progress' : 'Copy progress'} />
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {checking ? (
          <>
            <StatCard label="Read" value={s.read.toLocaleString()} sub={`records in ${s.fromName}`} />
            <StatCard label="Objects" value={s.objects.length.toLocaleString()} sub="with the ones that come along" />
          </>
        ) : (
          <>
            <StatCard label="Added" value={sum((o) => o.inserted).toLocaleString()} sub={`of ${sum((o) => (o.copy ? o.fresh : 0)).toLocaleString()} new`} />
            <StatCard label="Updated" value={sum((o) => o.updated).toLocaleString()} sub={`of ${sum((o) => (o.update ? o.differs : 0)).toLocaleString()} picked`} />
            <StatCard label="Failed" value={sum((o) => o.failed).toLocaleString()} sub="the log says why" tone={sum((o) => o.failed) ? 'amber' : undefined} />
          </>
        )}
        <StatCard label="Time" value={tookText(s.started, null)} sub={`Started ${new Date(s.started).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`} />
      </div>
      <Hint>
        {checking
          ? 'Checking only reads. You can leave this page or work elsewhere in sfDesk meanwhile.'
          : 'You can leave this page or work elsewhere in sfDesk meanwhile. Stopping keeps what’s already copied, and copying again carries on from there.'}
      </Hint>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Checked: choose what to write
// ---------------------------------------------------------------------------

const CHECKED_COLUMNS = 'minmax(200px, 1fr) 84px 64px 200px';

function Checked({ s, refresh, onBack }: { s: CopyStatus; refresh: (next?: CopyStatus | null) => void; onBack: () => void }) {
  const { t, tone } = useUi();
  const [choices, setChoices] = useState<CopyChoices>(() => defaultCopyChoices(s));
  const [confirming, setConfirming] = useState(false);
  useTick(30_000);
  const totals = copyTotals(s, choices);
  const sum = (f: (o: CopyObject) => number) => s.objects.reduce((n, o) => n + f(o), 0);
  const blocked = sum((o) => o.blocked);
  const differs = sum((o) => o.differs);
  const lost = sum(lostLookups);
  const set = (name: string, p: Partial<CopyChoices[string]>) => setChoices((c) => ({ ...c, [name]: { ...(c[name] ?? { copy: false, update: false }), ...p } }));
  const allUpdates = s.objects.filter(canUpdate).every((o) => choices[o.name]?.update);
  const box = { width: 14, height: 14, margin: 0, accentColor: t.accent };
  const num = { textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' };
  // Picked objects, then the ones that come along, in the order they were found.
  const rows = [...s.objects].sort((a, b) => Number(b.picked) - Number(a.picked));
  const tight = s.storage && s.storage.neededMb > s.storage.freeMb;
  const left = s.objects.filter((o) => o.state === 'ready' && canCopy(o) && !choices[o.name]?.copy);
  const verbs = [totals.insert ? `add ${recordsText(totals.insert)}` : '', totals.update ? `update ${recordsText(totals.update)}` : ''].filter(Boolean).join(' and ');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <StatCard label="New" value={sum(freshOf).toLocaleString()} sub={`${s.toName} doesn’t have them`} />
        <StatCard label="Already there" value={sum((o) => o.same).toLocaleString()} sub="and the same; left alone" />
        <StatCard label="There, but different" value={differs.toLocaleString()} sub="updated only if you say so" />
        {blocked || lost ? (
          <StatCard label={blocked ? 'Can’t go in' : 'Blank lookups'} value={(blocked || lost).toLocaleString()} sub={blocked ? 'they need a missing record' : 'nothing to point them at'} tone="amber" />
        ) : (
          <StatCard label="Relationships" value="All kept" sub="every lookup has its record" tone="green" />
        )}
      </div>
      {tight && (
        <Note tone="amber">
          <strong>They may not fit.</strong> {s.toName} has {s.storage?.freeMb.toLocaleString()} MB of data storage left, and these records take about {s.storage?.neededMb.toLocaleString()} MB. Copy fewer of them, or make room first.
        </Note>
      )}
      <div role="table" aria-label="What would be copied" style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg, overflow: 'hidden' }}>
        <div role="row" style={{ display: 'grid', gridTemplateColumns: CHECKED_COLUMNS, gap: 18, alignItems: 'center', padding: '8px 12px', fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: `1px solid ${t.divider}` }}>
          <span role="columnheader">Object</span>
          <span role="columnheader">Add new</span>
          <span role="columnheader" style={{ textAlign: 'right' }}>
            Same
          </span>
          <span role="columnheader" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            Update
            {differs > 0 && (
              <button
                type="button"
                onClick={() => setChoices((c) => ({ ...c, ...Object.fromEntries(s.objects.filter(canUpdate).map((o) => [o.name, { copy: !!c[o.name]?.copy, update: !allUpdates }])) }))}
                style={{ padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}
              >
                {allUpdates ? 'None' : 'All'}
              </button>
            )}
          </span>
        </div>
        {rows.map((o) => {
          const c = choices[o.name];
          const bad = o.state === 'failed';
          const top = o.fields.slice(0, 2);
          return (
            <div key={o.name} role="row" style={{ display: 'grid', gridTemplateColumns: CHECKED_COLUMNS, gap: 18, alignItems: 'start', padding: '9px 12px', fontSize: 13, borderBottom: `1px solid ${t.divider}` }}>
              <span role="cell" style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span style={{ overflowWrap: 'anywhere' }}>
                  <strong style={{ fontWeight: 600 }}>{o.label}</strong>
                  {o.label !== o.name && <span style={{ marginLeft: 6, fontSize: 11.5, color: t.text2 }}>{o.name}</span>}
                </span>
                {copyNotes(o, s.toName).map((n) => (
                  <span key={n.text} style={{ fontSize: 12, lineHeight: 1.4, color: n.tone === 'red' ? t.danger : n.tone === 'amber' ? tone('amber')[1] : t.text2, overflowWrap: 'anywhere' }}>
                    {n.text}
                  </span>
                ))}
              </span>
              <span role="cell">
                {canCopy(o) ? (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" aria-label={`Add new ${o.label} records`} checked={!!c?.copy} onChange={() => set(o.name, { copy: !c?.copy })} style={box} />
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{freshOf(o).toLocaleString()}</strong>
                  </label>
                ) : (
                  <span style={{ paddingLeft: 21, color: t.text2 }}>{bad ? '–' : '0'}</span>
                )}
              </span>
              <span role="cell" title={matchedText(o) || undefined} style={{ ...num, color: t.text2 }}>
                {bad ? '–' : o.same.toLocaleString()}
              </span>
              <span role="cell" style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                {canUpdate(o) ? (
                  <>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                      <input type="checkbox" aria-label={`Update ${o.label} records that differ`} checked={!!c?.update} onChange={() => set(o.name, { update: !c?.update })} style={box} />
                      <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{o.differs.toLocaleString()}</strong>
                    </label>
                    <span title={o.fields.map((f) => `${f.label || f.name}: ${f.count.toLocaleString()}`).join('\n')} style={{ paddingLeft: 21, fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {top.map((f) => `${f.label || f.name} ${f.count.toLocaleString()}`).join(' · ')}
                      {o.fields.length > top.length ? ` · +${o.fields.length - top.length}` : ''}
                    </span>
                  </>
                ) : (
                  <span style={{ paddingLeft: 21, color: t.text2 }}>{bad ? '–' : o.differs ? `${o.differs.toLocaleString()}, can’t be edited` : '0'}</span>
                )}
              </span>
            </div>
          );
        })}
        {!rows.length && <Placeholder>No records match.</Placeholder>}
      </div>
      <Hint>
        Updating gives records in {s.toName} the values they have in {s.fromName}. It never empties a field or changes an owner.
        {left.length > 0 ? ` You left out new ${left.map((o) => o.label).join(', ')} records: ones that point to them lose that lookup, or fail when they can’t do without it.` : ''}
      </Hint>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '12px 14px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
        <span style={{ flex: '1 1 260px', fontSize: 13, lineHeight: 1.45 }}>
          {totals.objects ? (
            <>
              Copying will {verbs}, in {objectsText(totals.objects)}.
            </>
          ) : (
            <span style={{ color: t.text2 }}>{sum(freshOf) + differs ? 'Tick what you want copied.' : `There’s nothing to copy: ${s.toName} has all of these already.`}</span>
          )}
          {s.finished && <span style={{ color: t.text2 }}> Checked {ago(s.finished)}.</span>}
        </span>
        <SecondaryButton onClick={onBack}>
          <ArrowLeft size={13} strokeWidth={2} aria-hidden />
          Change what’s copied
        </SecondaryButton>
        <PrimaryButton onClick={() => setConfirming(true)} disabled={!totals.objects}>
          Copy…
        </PrimaryButton>
      </div>
      {confirming && <ConfirmDialog s={s} choices={choices} onClose={() => setConfirming(false)} onStarted={(next) => refresh(next)} />}
    </div>
  );
}

function ConfirmDialog({ s, choices, onClose, onStarted }: { s: CopyStatus; choices: CopyChoices; onClose: () => void; onStarted: (next: CopyStatus) => void }) {
  const { t } = useUi();
  const [prod, setProd] = useState<ProductionOrg | null>(() => confirmedOrgs.get(s.to) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const totals = copyTotals(s, choices);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const b = await getBackend();
      const next = await b.copyStart({ id: s.id, choices: copyChoiceList(s, choices), confirmed: prod?.confirm ?? null });
      if (prod) confirmedOrgs.set(s.to, prod);
      onStarted(next);
      onClose();
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) setProd(e.production);
      else setError(e);
      setBusy(false);
    }
  };
  const item = { margin: 0, lineHeight: 1.5 };
  const about = prod ? [prod.edition, prod.orgId ? `org ID ${prod.orgId}` : null].filter(Boolean).join(', ') : '';
  return (
    <Modal onClose={onClose} labelledBy="od-cpgo-title" width={540}>
      <DialogTitle id="od-cpgo-title" title={`Copy to ${s.toName}?`} sub={`From ${s.fromName}, in ${objectsText(totals.objects)}.`} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {totals.insert > 0 && (
            <li style={item}>
              Adds {recordsText(totals.insert)}, parents first, and points their lookups at the records in {s.toName}. {copyCreatedText(totals)}
            </li>
          )}
          {totals.update > 0 && (
            <li style={item}>
              Updates {recordsText(totals.update)} already there with the values from {s.fromName}, replacing edits made in {s.toName}.
            </li>
          )}
          {s.emailsOff && <li style={item}>Puts “.invalid” after the addresses it writes in email fields. Addresses {s.toName} already has stay as they are, and other personal data is copied unmasked.</li>}
        </ul>
        <Hint>
          Triggers, flows and validation rules run in {s.toName} as usual, and may send emails, call other systems or change other records. Records Salesforce refuses are listed afterwards.
        </Hint>
        {prod && (
          <Note tone="amber">
            {prod.orgId ? (
              <>
                <strong>{s.toName} is a production org.</strong> Salesforce reports it as {prod.orgName ?? 'this org'}
                {about ? ` (${about})` : ''}. Copying changes real data there.
              </>
            ) : (
              <>
                <strong>sfDesk couldn’t check what kind of org {s.toName} is,</strong> so it treats it as production. Copying changes real data there.
              </>
            )}
          </Note>
        )}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
        <span style={{ fontSize: 12, color: t.text2 }}>sfDesk can’t undo a copy, but its log lists every record it added or changed.</span>
      </div>
      <Footer>
        <SecondaryButton onClick={onClose} disabled={busy}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger={!!prod} onClick={go} disabled={busy}>
          {busy && <Spinner size={13} color="#ffffff" />}
          {busy ? 'Starting…' : prod ? 'Copy to production' : 'Copy'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Finished
// ---------------------------------------------------------------------------

const RESULT_COLUMNS = 'minmax(180px, 1fr) 80px 80px 80px 100px';

function Result({ s, signInOrg, onDone }: { s: CopyStatus; signInOrg: Org | undefined; onDone: () => void }) {
  const { act } = useStore();
  const { t, mac } = useUi();
  const picked = s.objects.filter((o) => o.copy || o.update);
  const problems = picked.reduce((n, o) => n + o.problems.length, 0);
  const all = picked.reduce((n, o) => n + o.failed + o.partly, 0);
  const reveal = async () => {
    const b = await getBackend();
    await b.copyReveal().catch((e) => act.toast(errorText(e), 'error'));
  };
  const badge = (o: CopyObject) =>
    o.state === 'skipped' ? <Badge tone="gray">Not reached</Badge> : o.state === 'failed' ? <Badge tone="red">Failed</Badge> : o.failed || o.problems.length ? <Badge tone="amber">Partly</Badge> : <Badge tone="green">Done</Badge>;
  const right = { textAlign: 'right' as const };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Note tone={copyTone(s)}>
        <strong>{copySummary(s)}</strong> Took {tookText(s.started, s.finished)}.
        {s.linked ? ` Set ${s.linked.toLocaleString()} ${s.linked === 1 ? 'lookup' : 'lookups'} between records that point to each other once both were in.` : ''}
      </Note>
      {s.error && <ErrorAlert action={signInOrg ? <SignInAgain org={signInOrg} /> : undefined}>{s.error}</ErrorAlert>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <SecondaryButton onClick={reveal}>
          <FolderOpen size={14} strokeWidth={2} aria-hidden />
          {mac ? 'Show the log in Finder' : 'Show the log in File Explorer'}
        </SecondaryButton>
        <PrimaryButton onClick={onDone}>Done</PrimaryButton>
      </div>
      <div role="table" aria-label="What was copied" style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg, overflow: 'hidden' }}>
        <div role="row" style={{ display: 'grid', gridTemplateColumns: RESULT_COLUMNS, gap: 18, alignItems: 'center', padding: '7px 12px', fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: `1px solid ${t.divider}` }}>
          <span role="columnheader">Object</span>
          <span role="columnheader" style={right}>
            Added
          </span>
          <span role="columnheader" style={right}>
            Updated
          </span>
          <span role="columnheader" style={right}>
            Failed
          </span>
          <span role="columnheader">Status</span>
        </div>
        {picked.map((o) => (
          <div key={o.name} role="row" style={{ display: 'grid', gridTemplateColumns: RESULT_COLUMNS, gap: 18, alignItems: 'center', padding: '7px 12px', fontSize: 13, borderBottom: `1px solid ${t.divider}`, fontVariantNumeric: 'tabular-nums' }}>
            <span role="cell" style={{ minWidth: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>
              {o.label}
            </span>
            <span role="cell" style={right}>
              {o.copy ? o.inserted.toLocaleString() : '–'}
            </span>
            <span role="cell" style={right}>
              {o.update ? o.updated.toLocaleString() : '–'}
            </span>
            <span role="cell" style={{ ...right, fontWeight: o.failed ? 700 : 400, color: o.failed ? t.danger : t.text2 }}>
              {o.failed.toLocaleString()}
            </span>
            <span role="cell">{badge(o)}</span>
          </div>
        ))}
      </div>
      <Fold title="Records with problems" count={all} tone="amber">
        {picked.flatMap((o) =>
          o.problems.map((p, i) => (
            <Problem key={`${o.name}:${p.id}:${i}`} name={`${o.label} ${p.id}`}>
              {p.message}
            </Problem>
          )),
        )}
        {all > problems && <span>The full list is in the log.</span>}
      </Fold>
      <Hint>
        The log is a folder in Downloads: a CSV per object with each record’s ID in both orgs, what was done and any problem. sfDesk remembers which record became which, so copying again, in either direction, finds them instead of adding them twice.
      </Hint>
    </div>
  );
}
