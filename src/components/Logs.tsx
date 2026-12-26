// The Debug Logs page: the org's debug logs with filters, each log's details and
// what it says (queries, DML, limits, exceptions, slow code), the log itself with
// category filters, download and delete, and trace flags on users, Apex classes
// and triggers.

import { Braces, CircleAlert, CircleCheck, Copy, Download, Radio, RefreshCw, ScrollText, Square, Trash2, TriangleAlert, Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { parseLog, type LogEntry } from '../lib/apex';
import {
  CATEGORIES,
  DURATIONS,
  LEVELS,
  OP_KINDS,
  TRACE_KINDS,
  ORG_LOG_BYTES,
  categoryCounts,
  failed,
  filterEntries,
  filterLogs,
  formatBytes,
  formatSeconds,
  keyLimits,
  leftText,
  limitBytes,
  levelLabel,
  logFileName,
  logInsights,
  makesLogs,
  minutesLeft,
  normalizeCode,
  normalizeLogs,
  normalizeSpecialUsers,
  normalizeTraces,
  normalizeUsers,
  operation,
  share,
  type LevelKey,
  type LogCategory,
  type LogList,
  type LogRow,
  type OpKind,
  type CodeRow,
  type Since,
  type SpecialUser,
  type TraceFlag,
  type TraceKind,
  type UserRow,
  traceTitle,
} from '../lib/logs';
import { errorText, type Org } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { cmd, useRequest, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { DebugLines, FullLog } from './Apex';
import { Field, Footer, Modal, Note } from './Dialogs';
import { useTick } from './Overlays';
import { NoConnection, PageShell, Placeholder, RunError, ShowSaved, ToolButton, useCopy, useRemembered } from './Page';
import { Badge, Meter, SearchField, Section, Select, StatCard, Tabs, ago, limitTone, stamp } from './Panels';
import { IconButton, PrimaryButton, SecondaryButton, Spinner, SwitchTrack, fieldStyle } from './ui';
import { ReadNote, readNote, useReads } from './useReads';

const LIST_LIMIT = 500;
const SHOW_ENTRIES = 5000;
const REFRESH_MS = 20_000;

interface Prefs {
  since: Since;
  auto: boolean;
  cats: LogCategory[];
  tab: 'insights' | 'log';
}

function loadPrefs(v: unknown): Prefs {
  const r = (v ?? {}) as Partial<Prefs>;
  const keys = new Set(CATEGORIES.map((c) => c.key));
  return {
    since: (['hour', 'today', 'week', 'all'] as Since[]).includes(r.since as Since) ? (r.since as Since) : 'all',
    auto: r.auto === true,
    cats: Array.isArray(r.cats) ? r.cats.filter((c): c is LogCategory => keys.has(c)) : [],
    tab: r.tab === 'log' ? 'log' : 'insights',
  };
}

type Body = { id: string; state: 'loading' } | { id: string; state: 'ready'; text: string; entries: LogEntry[] } | { id: string; state: 'error'; error: unknown };

export function LogsView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac, switchStyle } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.logs', loadPrefs);
  const [search, setSearch] = useState('');
  const [user, setUser] = useState('all');
  const [kind, setKind] = useState<OpKind | 'all'>('all');
  const [status, setStatus] = useState<'all' | 'ok' | 'failed'>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [traces, setTraces] = useState<{ org: string; flags: TraceFlag[] } | null>(null);
  const [logging, setLogging] = useState<{ preset: TraceFlag | null } | null>(null);
  const [toDelete, setToDelete] = useState<string[] | null>(null);
  const [body, setBody] = useState<Body | null>(null);
  const bodies = useRef(new Map<string, string>());
  const org = active?.username ?? null;
  const orgRef = useRef(org);
  orgRef.current = org;
  useTick(30_000);
  // "Turn on debug logs" from the command palette.
  useRequest('logs', (r) => {
    if (r.what === 'turnOnLogs' && active) setLogging({ preset: null });
  });

  const reads = useReads<LogList>(org, visible, async (quiet) => {
    if (!active) throw new Error('No active connection');
    return normalizeLogs((await act.tool(active, cmd.logs(active.target), (b, target) => b.logsList(target, LIST_LIMIT), quiet)).result);
  });
  const { data, loading, error, load, update } = reads;

  const loadTraces = useCallback(
    async (quiet = true) => {
      if (!active) return;
      const who = active.username;
      try {
        const r = await act.tool(active, cmd.traces(active.target), (b, target) => b.traceList(target), quiet);
        if (orgRef.current === who) setTraces({ org: who, flags: normalizeTraces(r.result) });
      } catch {
        if (orgRef.current === who) setTraces({ org: who, flags: [] });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active?.username],
  );

  // A different connection starts fresh.
  useEffect(() => {
    setSelected(null);
    setChecked(new Set());
    setBody(null);
    setUser('all');
    bodies.current.clear();
  }, [org]);

  useEffect(() => {
    if (!visible || !org) return;
    if (traces?.org !== org) loadTraces();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, org]);

  useEffect(() => {
    if (!visible || !org || !prefs.auto) return;
    const id = window.setInterval(() => load('quiet'), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [visible, org, prefs.auto, load]);

  const logs = useMemo(() => data?.logs ?? [], [data]);
  const shown = useMemo(() => filterLogs(logs, { search, user, kind, status, since: prefs.since }), [logs, search, user, kind, status, prefs.since]);
  // The open log stays open when a new read no longer lists it: only the newest
  // 500 are listed, and coming back to the page can push it out.
  const listed = logs.find((l) => l.id === selected) ?? null;
  const opened = useRef<LogRow | null>(null);
  if (listed) opened.current = listed;
  const row = listed ?? (opened.current?.id === selected ? opened.current : null);

  // Read the chosen log.
  useEffect(() => {
    if (!active || !selected) return;
    const cached = bodies.current.get(selected);
    if (cached !== undefined) {
      setBody({ id: selected, state: 'ready', text: cached, entries: parseLog(cached) });
      return;
    }
    const id = selected;
    setBody({ id, state: 'loading' });
    act
      .tool(active, cmd.log(active.target, id), (b, target) => b.logBody(target, id))
      .then((r) => {
        const text = typeof (r.result as { log?: unknown })?.log === 'string' ? (r.result as { log: string }).log : '';
        bodies.current.set(id, text);
        setBody((p) => (p?.id === id ? { id, state: 'ready', text, entries: parseLog(text) } : p));
      })
      .catch((e) => setBody((p) => (p?.id === id ? { id, state: 'error', error: e } : p)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, org]);

  const users = useMemo(() => {
    const m = new Map<string, string>();
    logs.forEach((l) => m.set(l.userId, l.user));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [logs]);
  const kinds = useMemo(() => new Set(logs.map((l) => operation(l.operation).kind)), [logs]);

  const flags = traces && traces.org === org ? traces.flags : [];
  const live = flags.filter((f) => minutesLeft(f) > 0);

  if (!active) {
    return (
      <PageShell visible={visible} title="Debug Logs" org={null}>
        <NoConnection Icon={ScrollText} what="see its debug logs" />
      </PageShell>
    );
  }

  const errors = shown.filter(failed);
  const slowest = shown.reduce<LogRow | null>((m, l) => (!m || l.durationMs > m.durationMs ? l : m), null);
  const bytes = data?.bytes ?? logs.reduce((n, l) => n + l.size, 0);
  const filtered = search || user !== 'all' || kind !== 'all' || status !== 'all' || prefs.since !== 'all';
  const allChecked = shown.length > 0 && shown.every((l) => checked.has(l.id));
  const checkedShown = shown.filter((l) => checked.has(l.id)).map((l) => l.id);

  const right = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <ReadNote reads={reads} what="logs" />
      <button
        type="button"
        role="switch"
        aria-checked={prefs.auto}
        onClick={() => savePrefs({ auto: !prefs.auto })}
        title="Check for new logs every 20 seconds while this page is open"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 8, height: 30, padding: '0 6px', border: 0, background: 'transparent', color: t.text, fontSize: 12.5 }}
      >
        <SwitchTrack on={prefs.auto} sw={switchStyle(prefs.auto)} />
        Auto refresh
      </button>
      <IconButton label="Refresh" {...refreshProps(mac, 'Refresh', { what: 'Refresh the debug logs', note: readNote(reads, 'logs') })} onClick={() => load('asked')} disabled={loading === 'asked'} style={{ width: 32, height: 32, border: t.btnBorder, background: t.btnBg }}>
        {loading ? <Spinner size={14} /> : <RefreshCw size={15} strokeWidth={2} />}
      </IconButton>
      <PrimaryButton onClick={() => setLogging({ preset: null })} style={{ height: 32 }}>
        <Radio size={15} strokeWidth={2.2} aria-hidden />
        Turn on logging
      </PrimaryButton>
    </div>
  );

  return (
    <PageShell visible={visible} title="Debug Logs" org={active} right={right}>
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10, padding: '0 18px 14px' }}>
        <LoggingStrip flags={live} loaded={!!traces && traces.org === org} onStop={(f) => stopTrace(f)} onExtend={(f) => setLogging({ preset: f })} onStart={() => setLogging({ preset: null })} />

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <StatCard label="Logs" value={data ? shown.length.toLocaleString() : '–'} sub={data ? (filtered ? `of ${logs.length.toLocaleString()} loaded` : data.total !== null && data.total > logs.length ? `newest of ${data.total.toLocaleString()} in the org` : 'in the org') : 'Loading…'} />
          <StatCard label="Errors" value={data ? errors.length.toLocaleString() : '–'} tone={errors.length ? 'red' : undefined} sub={errors.length ? `${Math.round((errors.length / Math.max(1, shown.length)) * 100)}% of these failed` : 'No failed transactions'} />
          <StatCard label="Slowest" value={slowest ? formatSeconds(slowest.durationMs) : '–'} sub={slowest ? `${operation(slowest.operation).label} · ${slowest.user}` : 'Nothing yet'} />
          <StatCard label="Log storage" value={data ? formatBytes(bytes) : '–'} tone={bytes / ORG_LOG_BYTES >= 0.8 ? 'red' : undefined} sub={`of 1,000 MB Salesforce keeps`} title="Salesforce stops saving new logs when an org's logs reach 1,000 MB. Delete old ones to make room.">
            <span style={{ marginTop: 3 }}>
              <Meter value={bytes / ORG_LOG_BYTES} tone={limitTone(bytes / ORG_LOG_BYTES)} height={5} label="Log storage used" />
            </span>
          </StatCard>
        </div>

        {error !== null && <RunError error={error} org={active} />}

        <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 12 }}>
          {/* The list */}
          <div style={{ flex: '0 1 400px', minWidth: 300, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
              <SearchField value={search} onChange={setSearch} placeholder="Search operation, user or error" width="100%" />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                <Select label="User" value={user} onChange={setUser} options={[{ value: 'all', label: 'All users' }, ...users.map(([id, name]) => ({ value: id, label: name }))]} />
                <Select label="Type" value={kind} onChange={(v) => setKind(v as OpKind | 'all')} options={[{ value: 'all', label: 'All types' }, ...OP_KINDS.filter((k) => kinds.has(k.key)).map((k) => ({ value: k.key, label: k.label }))]} />
                <Select label="Status" value={status} onChange={(v) => setStatus(v as 'all' | 'ok' | 'failed')} options={[{ value: 'all', label: 'Any status' }, { value: 'failed', label: 'Errors only' }, { value: 'ok', label: 'Succeeded' }]} />
                <Select
                  label="Time"
                  value={prefs.since}
                  onChange={(v) => savePrefs({ since: v as Since })}
                  options={[
                    { value: 'all', label: 'Any time' },
                    { value: 'hour', label: 'Last hour' },
                    { value: 'today', label: 'Today' },
                    { value: 'week', label: 'Last 7 days' },
                  ]}
                />
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 34, padding: '0 8px 0 12px', borderBottom: `1px solid ${t.divider}`, fontSize: 12.5, color: t.text2 }}>
              <input
                type="checkbox"
                aria-label="Select all shown logs"
                checked={allChecked}
                disabled={!shown.length}
                onChange={() => setChecked(allChecked ? new Set() : new Set(shown.map((l) => l.id)))}
                style={{ margin: 0, accentColor: t.accent }}
              />
              <span style={{ flex: 1 }}>{checkedShown.length ? `${checkedShown.length.toLocaleString()} selected` : `${shown.length.toLocaleString()} ${shown.length === 1 ? 'log' : 'logs'}`}</span>
              {filtered && (
                <button
                  type="button"
                  className="od-act"
                  onClick={() => {
                    setSearch('');
                    setUser('all');
                    setKind('all');
                    setStatus('all');
                    savePrefs({ since: 'all' });
                  }}
                  style={{ height: 24, padding: '0 8px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5 }}
                >
                  Clear filters
                </button>
              )}
              <SecondaryButton danger onClick={() => setToDelete(checkedShown.length ? checkedShown : shown.map((l) => l.id))} disabled={!shown.length} style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}>
                <Trash2 size={13} strokeWidth={2} aria-hidden />
                {checkedShown.length ? 'Delete' : filtered ? 'Delete shown' : 'Delete all'}
              </SecondaryButton>
            </div>
            <LogList
              logs={shown}
              view={JSON.stringify([org, search, user, kind, status, prefs.since])}
              selected={selected}
              checked={checked}
              onSelect={setSelected}
              onCheck={(id) =>
                setChecked((p) => {
                  const n = new Set(p);
                  if (n.has(id)) n.delete(id);
                  else n.add(id);
                  return n;
                })
              }
              empty={!data ? (loading ? 'Loading debug logs…' : '') : !logs.length ? 'No debug logs in this org yet. Turn on logging for a user, then do what you want to check.' : 'No logs match these filters.'}
            />
          </div>

          {/* The chosen log */}
          <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
            {row ? (
              <LogDetail key={row.id} row={row} body={body && body.id === row.id ? body : null} org={active} tab={prefs.tab} setTab={(tab) => savePrefs({ tab })} cats={prefs.cats} setCats={(cats) => savePrefs({ cats })} onDelete={() => setToDelete([row.id])} />
            ) : (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, textAlign: 'center', color: t.text2 }}>
                <ScrollText size={30} strokeWidth={1.6} aria-hidden />
                <strong style={{ fontSize: 14, color: t.text }}>Pick a log to see what happened</strong>
                <span style={{ maxWidth: 360, fontSize: 12.5, lineHeight: 1.5 }}>You’ll get its queries, DML, limits and errors at a glance, and the full log with filters for debug lines, SOQL, DML and more.</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {logging && <LoggingDialog org={active} flags={flags} preset={logging.preset} onClose={() => setLogging(null)} onStarted={() => loadTraces(false)} />}
      {toDelete && (
        <DeleteDialog
          org={active}
          ids={toDelete}
          onClose={() => setToDelete(null)}
          onDeleted={(gone) => {
            const set = new Set(gone);
            update((d) => ({
              ...d,
              logs: d.logs.filter((l) => !set.has(l.id)),
              total: d.total !== null ? Math.max(0, d.total - gone.length) : null,
              bytes: d.bytes !== null ? Math.max(0, d.bytes - d.logs.filter((l) => set.has(l.id)).reduce((n, l) => n + l.size, 0)) : null,
            }));
            // A read that started before the delete may still list them.
            load('quiet');
            setChecked((p) => new Set([...p].filter((id) => !set.has(id))));
            if (selected && set.has(selected)) setSelected(null);
          }}
        />
      )}
    </PageShell>
  );

  async function stopTrace(f: TraceFlag) {
    if (!active) return;
    try {
      await act.tool(active, cmd.traceStop(active.target, f.id), (b, target) => b.traceStop(target, f.id));
      act.toast(makesLogs(f.kind) ? `Logging is off for ${f.name}` : `Stopped tracing ${traceTitle(f)}`);
      setTraces((p) => (p ? { ...p, flags: p.flags.filter((x) => x.id !== f.id) } : p));
    } catch (e) {
      act.toast(`Couldn't remove the trace flag: ${errorText(e)}`, 'error');
    }
  }
}

function LoggingStrip({ flags, loaded, onStop, onExtend, onStart }: { flags: TraceFlag[]; loaded: boolean; onStop: (f: TraceFlag) => void; onExtend: (f: TraceFlag) => void; onStart: () => void }) {
  const { t, tone } = useUi();
  const [, , dot] = tone('green');
  const [, , idle] = tone('gray');
  if (!loaded) return null;
  const logging = flags.some((f) => makesLogs(f.kind));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {!logging && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px', borderRadius: t.bannerRadius, background: t.fieldBg, border: `1px solid ${t.divider}`, fontSize: 12.5, color: t.text2 }}>
          <Radio size={15} strokeWidth={2} aria-hidden />
          <span style={{ flex: 1 }}>
            {flags.length
              ? 'Logging is off for everyone, so the class and trigger flags below don’t save logs yet. Turn it on for a user too.'
              : 'Logging is off. Salesforce saves debug logs only for the users you turn it on for, for up to 24 hours at a time.'}
          </span>
          <button type="button" className="od-act" onClick={onStart} style={{ height: 26, padding: '0 8px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}>
            Turn on
          </button>
        </div>
      )}
      {flags.length > 0 && (
        <div role="region" aria-label="Trace flags" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {[...flags.filter((f) => makesLogs(f.kind)), ...flags.filter((f) => !makesLogs(f.kind))].map((f) => {
            const code = !makesLogs(f.kind);
            const color = code && !logging ? idle : dot;
            return (
              <div key={f.id} title={code ? 'Changes how much detail logs record inside this code. It doesn’t save logs by itself.' : undefined} style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, padding: '6px 6px 6px 12px', borderRadius: t.bannerRadius, background: t.fieldBg, border: `1px solid ${t.divider}`, fontSize: 12.5 }}>
                {code ? (
                  f.kind === 'trigger' ? <Zap size={13} strokeWidth={2.2} color={color} aria-hidden style={{ flex: '0 0 auto' }} /> : <Braces size={13} strokeWidth={2.2} color={color} aria-hidden style={{ flex: '0 0 auto' }} />
                ) : (
                  <span aria-hidden style={{ position: 'relative', width: 8, height: 8, flex: '0 0 auto' }}>
                    <span style={{ position: 'absolute', inset: 0, borderRadius: '50%', background: dot }} />
                    <span style={{ position: 'absolute', inset: -3, borderRadius: '50%', border: `2px solid ${dot}`, opacity: 0.35, animation: 'od-pulse 1.8s ease-out infinite' }} />
                  </span>
                )}
                <span style={{ minWidth: 0 }}>
                  <strong style={{ fontWeight: 600 }}>{code ? traceTitle(f) : `Logging ${f.name}`}</strong>
                  <span style={{ color: t.text2 }}>
                    {' '}
                    · {levelLabel(f.level)} · {leftText(minutesLeft(f))}
                  </span>
                </span>
                <span style={{ display: 'flex', gap: 2 }}>
                  <button type="button" className="od-act" onClick={() => onExtend(f)} title="Change how long or what it records" style={{ height: 24, padding: '0 8px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}>
                    Change
                  </button>
                  <button type="button" className="od-act" onClick={() => onStop(f)} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 24, padding: '0 8px', border: 0, borderRadius: 6, background: 'transparent', color: t.text, fontSize: 12.5 }}>
                    <Square size={10} strokeWidth={2.4} fill="currentColor" aria-hidden />
                    Stop
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LogList({ logs, view, selected, checked, onSelect, onCheck, empty }: { logs: LogRow[]; view: string; selected: string | null; checked: Set<string>; onSelect: (id: string) => void; onCheck: (id: string) => void; empty: string }) {
  const { t, tone, selBg } = useUi();
  const box = useRef<HTMLDivElement | null>(null);
  const [visibleCount, setVisibleCount] = useState(150);
  // Other filters start at the top; the same list read again keeps your place in it.
  useEffect(() => setVisibleCount(150), [view]);
  useEffect(() => {
    if (selected) box.current?.querySelector(`[data-id="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const move = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = logs.findIndex((l) => l.id === selected);
    const next = logs[Math.max(0, Math.min(logs.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) onSelect(next.id);
  };
  if (!logs.length) return <Placeholder>{empty || 'No logs.'}</Placeholder>;
  const [, red] = tone('red');
  return (
    <div
      ref={box}
      role="listbox"
      aria-label="Debug logs"
      tabIndex={0}
      onKeyDown={move}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (el.scrollTop + el.clientHeight > el.scrollHeight - 400 && visibleCount < logs.length) setVisibleCount((n) => n + 150);
      }}
      style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', outline: 'none' }}
    >
      {logs.slice(0, visibleCount).map((l) => {
        const on = l.id === selected;
        const bad = failed(l);
        const op = operation(l.operation);
        return (
          <div
            key={l.id}
            data-id={l.id}
            role="option"
            aria-selected={on}
            className={on ? undefined : 'od-row'}
            onClick={() => onSelect(l.id)}
            style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 12px', borderBottom: `1px solid ${t.divider}`, background: on ? selBg : undefined, cursor: 'default' }}
          >
            <input type="checkbox" aria-label={`Select ${op.label} at ${stamp(l.start)}`} checked={checked.has(l.id)} onClick={(e) => e.stopPropagation()} onChange={() => onCheck(l.id)} style={{ margin: '3px 0 0', accentColor: t.accent, flex: '0 0 auto' }} />
            <span style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                {bad ? <CircleAlert size={13} strokeWidth={2.4} color={red} aria-label="Failed" style={{ flex: '0 0 auto' }} /> : null}
                <strong style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={l.operation}>
                  {op.label}
                </strong>
              </span>
              <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={stamp(l.start)}>
                {l.user} · {ago(l.start)}
              </span>
              {bad && <span style={{ fontSize: 12, color: red, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.status}</span>}
            </span>
            <span style={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              <span style={{ fontWeight: 600, color: l.durationMs >= 5000 ? tone('amber')[1] : t.text }}>{formatSeconds(l.durationMs)}</span>
              <span style={{ color: t.text2 }}>{formatBytes(l.size)}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Detail({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  const { t } = useUi();
  return (
    <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <dt style={{ fontSize: 11.5, color: t.text2 }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: 12.5, fontWeight: 500, fontFamily: mono ? t.mono : undefined, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' }} title={typeof children === 'string' ? children : undefined}>
        {children}
      </dd>
    </div>
  );
}

function LogDetail({ row, body, org, tab, setTab, cats, setCats, onDelete }: { row: LogRow; body: Body | null; org: Org; tab: 'insights' | 'log'; setTab: (t: 'insights' | 'log') => void; cats: LogCategory[]; setCats: (c: LogCategory[]) => void; onDelete: () => void }) {
  const { act } = useStore();
  const { t, tone } = useUi();
  const copy = useCopy();
  const [search, setSearch] = useState('');
  const [focus, setFocus] = useState<number | null>(null);
  const [savedFile, setSavedFile] = useState<string | null>(null);
  const op = operation(row.operation);
  const bad = failed(row);
  const ready = body?.state === 'ready' ? body : null;
  const entries = useMemo(() => ready?.entries ?? [], [ready]);
  const insights = useMemo(() => (ready ? logInsights(entries) : null), [ready, entries]);
  const counts = useMemo(() => categoryCounts(entries), [entries]);
  const catSet = useMemo(() => new Set(cats), [cats]);
  const shown = useMemo(() => filterEntries(entries, catSet, search), [entries, catSet, search]);
  const debugOnly = cats.length === 1 && cats[0] === 'debug';
  const [okBg, okFg] = tone('green');
  const [badBg, badFg] = tone('red');

  const showInLog = (n: number) => {
    setCats([]);
    setSearch('');
    setTab('log');
    setFocus(n);
  };

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px', borderBottom: `1px solid ${t.divider}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={row.operation}>
            {op.label}
          </h2>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 22, padding: '0 8px', borderRadius: 6, background: bad ? badBg : okBg, color: bad ? badFg : okFg, fontSize: 12, fontWeight: 700, flex: '0 0 auto' }}>
            {bad ? <CircleAlert size={13} strokeWidth={2.4} aria-hidden /> : <CircleCheck size={13} strokeWidth={2.4} aria-hidden />}
            {bad ? 'Failed' : 'Succeeded'}
          </span>
          <span style={{ flex: 1 }} />
          {savedFile && <ShowSaved />}
          <ToolButton
            Icon={Download}
            disabled={!ready}
            onClick={async () => {
              if (!ready) return;
              const f = await act.saveFile(logFileName(row), 'log', ready.text);
              if (f) setSavedFile(f);
            }}
          >
            Download
          </ToolButton>
          <ToolButton Icon={Copy} disabled={!ready} onClick={() => ready && copy(ready.text, 'the log')}>
            Copy
          </ToolButton>
          <IconButton label="Delete this log" onClick={onDelete} style={{ width: 28, height: 28 }}>
            <Trash2 size={14} strokeWidth={2} />
          </IconButton>
        </div>
        {bad && (
          <div role="note" style={{ padding: '7px 10px', borderRadius: t.bannerRadius, background: badBg, color: badFg, fontSize: 12.5, lineHeight: 1.45, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>
            {row.status}
          </div>
        )}
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(128px, 1fr))', gap: '8px 14px' }}>
          <Detail label="Started">{stamp(row.start)}</Detail>
          <Detail label="User">{row.user}</Detail>
          <Detail label="Duration">{formatSeconds(row.durationMs)}</Detail>
          <Detail label="Size">{formatBytes(row.size)}</Detail>
          <Detail label="Request">{row.request || '–'}</Detail>
          <Detail label="Application">{row.application || '–'}</Detail>
          <Detail label="Operation">{row.operation || '–'}</Detail>
          <Detail label="Log ID" mono>
            {row.id}
          </Detail>
        </dl>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px', padding: '8px 14px', borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
        <Tabs
          label="Show"
          value={tab}
          onChange={setTab}
          items={[
            { key: 'insights', label: 'Insights', count: insights ? insights.exceptions.length || undefined : undefined, tone: 'red' },
            { key: 'log', label: 'Log', count: ready ? entries.length : undefined },
          ]}
        />
        {tab === 'log' && ready && (
          <>
            <span style={{ flex: 1 }} />
            <SearchField value={search} onChange={setSearch} placeholder="Search the log" width={170} />
          </>
        )}
      </div>

      {tab === 'log' && ready && (
        <div role="group" aria-label="Show these parts of the log" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: '8px 14px', borderBottom: `1px solid ${t.divider}` }}>
          <Chip on={!cats.length} onClick={() => setCats([])} label="All" count={entries.length} />
          {CATEGORIES.filter((c) => counts[c.key] > 0 || catSet.has(c.key)).map((c) => (
            <Chip key={c.key} on={catSet.has(c.key)} danger={c.key === 'errors'} onClick={() => setCats(catSet.has(c.key) ? cats.filter((x) => x !== c.key) : [...cats, c.key])} label={c.label} count={counts[c.key]} />
          ))}
        </div>
      )}

      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        {!body || body.state === 'loading' ? (
          <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 16, fontSize: 12.5, color: t.text2 }}>
            <Spinner size={12} />
            Reading the log from {org.name}…
          </span>
        ) : body.state === 'error' ? (
          <div style={{ padding: 14 }}>
            <RunError error={body.error} org={org} />
          </div>
        ) : tab === 'insights' && insights ? (
          <Insights insights={insights} onShow={showInLog} />
        ) : !shown.length ? (
          <Placeholder>{search.trim() ? `Nothing in the log matches “${search.trim()}”.` : 'No lines of these kinds in this log.'}</Placeholder>
        ) : debugOnly ? (
          <DebugLines entries={shown.slice(0, SHOW_ENTRIES)} />
        ) : (
          <>
            <FullLog entries={shown.slice(0, SHOW_ENTRIES)} focus={focus} />
            {shown.length > SHOW_ENTRIES && <Placeholder>Showing the first {SHOW_ENTRIES.toLocaleString()} lines. Search, copy or download to see the rest.</Placeholder>}
          </>
        )}
      </div>
    </>
  );
}

function Chip({ on, onClick, label, count, danger }: { on: boolean; onClick: () => void; label: string; count: number; danger?: boolean }) {
  const { t, tone, selBg } = useUi();
  const [, red] = tone('red');
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={on ? undefined : 'od-act'}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: '0 10px', border: on ? `1px solid ${t.accent}` : `1px solid ${t.divider}`, borderRadius: 999, background: on ? selBg : 'transparent', color: on ? t.accentText : t.text, fontSize: 12.5, fontWeight: on ? 600 : 500 }}
    >
      {label}
      <span style={{ fontSize: 11.5, color: danger && count ? red : on ? t.accentText : t.text2, fontWeight: danger && count ? 700 : 500, fontVariantNumeric: 'tabular-nums' }}>{count.toLocaleString()}</span>
    </button>
  );
}

const box = (t: ReturnType<typeof useUi>['t']): CSSProperties => ({ borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' });

function Insights({ insights: x, onShow }: { insights: ReturnType<typeof logInsights>; onShow: (n: number) => void }) {
  const { t, tone } = useUi();
  const limits = keyLimits(x.limits);
  const cpu = limits.find((l) => l.name === 'Maximum CPU time');
  const heap = limits.find((l) => l.name === 'Maximum heap size');
  const loops = x.queries.filter((q) => q.count >= 10);
  const maxUnit = x.units[0]?.ms ?? 0;
  const [badBg, badFg] = tone('red');
  const [warnBg, warnFg] = tone('amber');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, padding: 14 }}>
      {x.exceptions.map((e) => (
        <div key={e.n} role="note" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '9px 10px 9px 12px', borderRadius: t.bannerRadius, background: badBg, color: badFg, fontSize: 12.5, lineHeight: 1.45 }}>
          <CircleAlert size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 2 }} />
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>
            <strong>{e.fatal ? 'Stopped with ' : 'Threw '}</strong>
            {e.text.split('\n')[0]}
            {e.line !== null && <span style={{ opacity: 0.85 }}> · line {e.line}</span>}
            {e.text.includes('\n') && <span style={{ display: 'block', marginTop: 3, fontFamily: t.mono, fontSize: 11.5, whiteSpace: 'pre-wrap' }}>{e.text.split('\n').slice(1).join('\n').trim()}</span>}
          </span>
          <button type="button" onClick={() => onShow(e.n)} style={{ flex: '0 0 auto', height: 24, padding: '0 8px', border: 0, borderRadius: 6, background: 'rgba(127,127,127,0.16)', color: 'inherit', fontSize: 12, fontWeight: 600 }}>
            Show in log
          </button>
        </div>
      ))}
      {loops.map((q) => (
        <div key={q.text} role="note" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '9px 12px', borderRadius: t.bannerRadius, background: warnBg, color: warnFg, fontSize: 12.5, lineHeight: 1.45 }}>
          <TriangleAlert size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 2 }} />
          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <strong>
              The same query ran {q.count.toLocaleString()} times{q.lines.length ? ` from line ${q.lines.join(', ')}` : ''}.
            </strong>{' '}
            It is likely inside a loop. Query once before the loop and use a map instead.
          </span>
        </div>
      ))}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10 }}>
        <StatCard label="SOQL queries" value={x.soql.toLocaleString()} sub={`${x.soqlRows.toLocaleString()} rows`} tone={x.soql >= 90 ? 'red' : undefined} />
        <StatCard label="DML statements" value={x.dml.toLocaleString()} sub={`${x.dmlRows.toLocaleString()} rows`} />
        <StatCard label="CPU time" value={cpu ? `${cpu.used.toLocaleString()} ms` : '–'} sub={cpu ? `of ${cpu.max.toLocaleString()} ms allowed` : 'Not in this log'} tone={cpu && share(cpu) >= 0.8 ? 'red' : undefined} />
        <StatCard label="Heap" value={heap ? limitBytes(heap.used) : '–'} sub={heap ? `of ${limitBytes(heap.max)} allowed` : 'Not in this log'} tone={heap && share(heap) >= 0.8 ? 'red' : undefined} />
        <StatCard label="Callouts" value={x.callouts.toLocaleString()} sub="HTTP requests" />
        <StatCard label="Debug lines" value={x.debugLines.toLocaleString()} sub={x.ms !== null ? `over ${formatSeconds(x.ms)} logged` : 'System.debug'} />
      </div>

      {limits.length > 0 && (
        <Section title="Governor limits" aside="Highest use in this transaction">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '10px 18px' }}>
            {limits.map((l) => (
              <div key={`${l.namespace}|${l.name}`} style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <span style={{ display: 'flex', gap: 8, fontSize: 12.5 }}>
                  <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={l.namespace === '(default)' ? l.name : `${l.name} (${l.namespace})`}>
                    {l.name.replace(/^Number of /, '').replace(/^Maximum /, '').replace(/^./, (c) => c.toUpperCase())}
                  </span>
                  <span style={{ color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
                    {l.used.toLocaleString()} / {l.max.toLocaleString()}
                  </span>
                </span>
                <Meter value={share(l)} tone={limitTone(share(l))} label={l.name} />
              </div>
            ))}
          </div>
        </Section>
      )}

      {x.queries.length > 0 && (
        <Section title="Queries" aside={`${x.queries.length.toLocaleString()} different, most run first`}>
          <div style={box(t)}>
            {x.queries.slice(0, 12).map((q, i) => (
              <div key={q.text} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '7px 10px', borderTop: i ? `1px solid ${t.divider}` : 0 }}>
                <Badge tone={q.count >= 10 ? 'amber' : 'slate'} title="Times it ran">
                  ×{q.count.toLocaleString()}
                </Badge>
                <code style={{ flex: 1, minWidth: 0, fontFamily: t.mono, fontSize: 12, lineHeight: 1.5, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{q.text}</code>
                <span style={{ flex: '0 0 auto', fontSize: 12, color: t.text2, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                  {q.rows.toLocaleString()} {q.rows === 1 ? 'row' : 'rows'}
                  {q.lines.length ? ` · line ${q.lines.slice(0, 3).join(', ')}` : ''}
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}

      {x.dmlOps.length > 0 && (
        <Section title="DML">
          <div style={box(t)}>
            {x.dmlOps.map((d, i) => (
              <div key={d.text} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderTop: i ? `1px solid ${t.divider}` : 0, fontSize: 12.5 }}>
                <Badge tone="slate">×{d.count}</Badge>
                <span style={{ flex: 1 }}>{d.text}</span>
                <span style={{ color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
                  {d.rows.toLocaleString()} {d.rows === 1 ? 'row' : 'rows'}
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}

      {x.units.length > 0 && (
        <Section title="Slowest code" aside="Triggers, classes and flows by time">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {x.units.slice(0, 8).map((u) => (
              <div key={u.n} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ display: 'flex', gap: 10, fontSize: 12.5 }}>
                  <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={u.name}>
                    {u.name}
                  </span>
                  <span style={{ color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{u.ms >= 1000 ? formatSeconds(u.ms) : `${u.ms.toFixed(u.ms < 10 ? 1 : 0)} ms`}</span>
                </span>
                <Meter value={maxUnit ? u.ms / maxUnit : 0} tone="accent" height={5} />
              </div>
            ))}
          </div>
        </Section>
      )}

      {!x.exceptions.length && !x.queries.length && !x.dmlOps.length && !x.units.length && !limits.length && (
        <Placeholder>This log has no queries, DML, limits or errors to sum up. The Log tab shows everything in it.</Placeholder>
      )}
    </div>
  );
}

function DeleteDialog({ org, ids, onClose, onDeleted }: { org: Org; ids: string[]; onClose: () => void; onDeleted: (ids: string[]) => void }) {
  const { act } = useStore();
  const { t } = useUi();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const one = ids.length === 1;
  const run = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await act.tool(org, cmd.logsDelete(org.target), (b, target) => b.logsDelete(target, ids));
      const res = (r.result ?? {}) as { deleted?: string[]; failed?: { id: string; message: string }[] };
      const gone = Array.isArray(res.deleted) ? res.deleted : [];
      const left = Array.isArray(res.failed) ? res.failed : [];
      onDeleted(gone);
      if (left.length) {
        setProblem(`${left.length.toLocaleString()} ${left.length === 1 ? 'log wasn’t' : 'logs weren’t'} deleted: ${left[0].message}`);
        setBusy(false);
        return;
      }
      act.toast(one ? 'Deleted the log' : `Deleted ${gone.length.toLocaleString()} logs`);
      onClose();
    } catch (e) {
      setProblem(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal onClose={() => !busy && onClose()} labelledBy="od-logs-del">
      <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 id="od-logs-del" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
          {one ? 'Delete this debug log?' : `Delete ${ids.length.toLocaleString()} debug logs?`}
        </h2>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>They’re removed from {org.name} for everyone who can see them, and can’t be brought back. Download any you want to keep first.</p>
        {problem && <Note>{problem}</Note>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose} disabled={busy} style={{ flex: t.dlgBtnFlex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger onClick={run} disabled={busy} style={{ flex: t.dlgBtnFlex }}>
          {busy && <Spinner size={12} />}
          {one ? 'Delete' : `Delete ${ids.length.toLocaleString()}`}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
}

interface Picked {
  id: string;
  name: string;
  sub: string;
}

const KIND_INTRO: Record<TraceKind, string> = {
  user: 'Salesforce saves a log each time this person does something that runs Apex, a flow or a validation rule, until the time runs out.',
  automatedProcess: 'Salesforce saves a log each time something runs as the Automated Process user, such as platform event and change event triggers and some flows, until the time runs out.',
  platformIntegration: 'Salesforce saves a log each time something runs as the Platform Integration user, which some Salesforce features and integrations run as, until the time runs out.',
  class: 'Changes how much detail logs record inside this class. It doesn’t save logs by itself: turn on logging for a user as well, and their logs record this class at the level you pick here.',
  trigger: 'Changes how much detail logs record inside this trigger. It doesn’t save logs by itself: turn on logging for a user as well, and their logs record this trigger at the level you pick here.',
};

function LoggingDialog({ org, flags, preset, onClose, onStarted }: { org: Org; flags: TraceFlag[]; preset: TraceFlag | null; onClose: () => void; onStarted: () => void }) {
  const { act } = useStore();
  const { t, seg, choice } = useUi();
  const [kind, setKind] = useState<TraceKind>(preset?.kind ?? 'user');
  const [picks, setPicks] = useState<Partial<Record<TraceKind, Picked>>>(preset ? { [preset.kind]: { id: preset.entityId, name: preset.name, sub: preset.detail } } : {});
  const [special, setSpecial] = useState<SpecialUser[] | null>(null);
  const [minutes, setMinutes] = useState(60);
  const [level, setLevel] = useState<LevelKey>(preset?.level === 'sfDesk_DebugOnly' ? 'debug' : preset?.level === 'sfDesk_Everything' ? 'finest' : 'standard');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const specialKind = kind === 'automatedProcess' || kind === 'platformIntegration';

  // The Automated Process and Platform Integration users, once either is picked.
  useEffect(() => {
    if (!specialKind || special) return;
    let live = true;
    act
      .tool(org, cmd.traceSpecial(org.target), (b, target) => b.traceSpecial(target), true)
      .then((r) => live && setSpecial(normalizeSpecialUsers(r.result)))
      .catch((e) => {
        if (!live) return;
        setSpecial([]);
        setProblem(errorText(e));
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specialKind]);

  const found = special?.find((u) => u.kind === kind);
  const pick: Picked | null = specialKind ? (found ? { id: found.id, name: found.name, sub: found.username } : null) : (picks[kind] ?? null);
  const existing = pick ? (flags.find((f) => f.entityId === pick.id && minutesLeft(f) > 0) ?? null) : null;
  const choose = (p: Picked | null) => setPicks((prev) => ({ ...prev, [kind]: p ?? undefined }));
  const logs = makesLogs(kind);

  const start = async () => {
    if (!pick) return;
    setBusy(true);
    setProblem(null);
    try {
      await act.tool(org, cmd.traceStart(org.target, !logs), (b, target) => b.traceStart(target, pick.id, minutes, level));
      const time = DURATIONS.find((d) => d.minutes === minutes)?.label ?? `${minutes} minutes`;
      act.toast(logs ? `Logging is on for ${pick.name} for ${time}` : `Tracing ${traceTitle({ kind, name: pick.name })} for ${time}`);
      onStarted();
      onClose();
    } catch (e) {
      setProblem(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={() => !busy && onClose()} labelledBy="od-logging-title" width={600}>
      <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h2 id="od-logging-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
            Turn on debug logs
          </h2>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2, minHeight: 39 }}>{KIND_INTRO[kind]}</p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span id="od-logging-kind" style={{ fontSize: 12.5, fontWeight: 600 }}>
            Trace
          </span>
          <div role="radiogroup" aria-labelledby="od-logging-kind" style={{ display: 'flex', flexWrap: 'wrap', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack, alignSelf: 'flex-start' }}>
            {TRACE_KINDS.map((k) => (
              <button
                key={k.key}
                type="button"
                role="radio"
                aria-checked={kind === k.key}
                onClick={() => {
                  setKind(k.key);
                  setProblem(null);
                }}
                style={{ height: 28, padding: '0 11px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(kind === k.key) }}
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>

        {kind === 'user' ? (
          <UserPicker org={org} flags={flags} pick={pick} onPick={choose} onProblem={setProblem} />
        ) : kind === 'class' || kind === 'trigger' ? (
          <CodePicker key={kind} org={org} kind={kind} flags={flags} pick={pick} onPick={choose} onProblem={setProblem} />
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, padding: '7px 10px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, fontSize: 12.5, color: t.text2 }}>
            {special === null ? (
              <>
                <Spinner size={12} />
                Finding the {kind === 'automatedProcess' ? 'Automated Process' : 'Platform Integration'} user…
              </>
            ) : found ? (
              <>
                <Avatar name={found.name} />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: t.text }}>
                    {found.name}
                    {existing && <Badge tone="green">{leftText(minutesLeft(existing))}</Badge>}
                  </span>
                  <span style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{found.username}</span>
                </span>
              </>
            ) : (
              <span>sfDesk couldn’t find the {kind === 'automatedProcess' ? 'Automated Process' : 'Platform Integration'} user in this org. You can still trace it from Setup → Debug Logs.</span>
            )}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span id="od-logging-time" style={{ fontSize: 12.5, fontWeight: 600 }}>
            For how long
          </span>
          <div role="radiogroup" aria-labelledby="od-logging-time" style={{ display: 'flex', flexWrap: 'wrap', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack, alignSelf: 'flex-start' }}>
            {DURATIONS.map((d) => (
              <button key={d.minutes} type="button" role="radio" aria-checked={minutes === d.minutes} onClick={() => setMinutes(d.minutes)} style={{ height: 28, padding: '0 12px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(minutes === d.minutes) }}>
                {d.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span id="od-logging-level" style={{ fontSize: 12.5, fontWeight: 600 }}>
            What to record
          </span>
          <div role="radiogroup" aria-labelledby="od-logging-level" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {LEVELS.map((l) => {
              const c = choice(level === l.key);
              return (
                <button key={l.key} type="button" role="radio" aria-checked={level === l.key} onClick={() => setLevel(l.key)} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, padding: '10px 11px', borderRadius: t.cardRadius, border: c.border, background: c.background, color: t.text, textAlign: 'left' }}>
                  <strong style={{ fontSize: 13 }}>{l.label}</strong>
                  <span style={{ fontSize: 11.5, lineHeight: 1.4, color: t.text2 }}>{l.hint}</span>
                </button>
              );
            })}
          </div>
        </div>

        {existing && pick && (
          <p style={{ margin: 0, fontSize: 12.5, color: t.text2 }}>
            {traceTitle({ kind, name: pick.name })} already has a trace flag ({leftText(minutesLeft(existing))}). This replaces it.
          </p>
        )}
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: t.text2 }}>sfDesk adds a debug level named after your choice to the org the first time, so you can tell where it came from. Logs count toward the org’s 1,000 MB limit.</p>
        {problem && <Note>{problem}</Note>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose} disabled={busy} style={{ flex: t.dlgBtnFlex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton onClick={start} disabled={busy || !pick} style={{ flex: t.dlgBtnFlex }}>
          {busy && <Spinner size={12} />}
          {existing ? 'Update' : logs ? 'Start logging' : 'Start tracing'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function Avatar({ name }: { name: string }) {
  const { t } = useUi();
  return (
    <span aria-hidden style={{ flex: '0 0 auto', width: 28, height: 28, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText, fontSize: 11.5, fontWeight: 700 }}>
      {initials(name) || '?'}
    </span>
  );
}

/** A scrolling list of radio rows for picking a user, class or trigger. */
function PickRows({ label, rows, pick, onPick, loading, empty }: { label: string; rows: { id: string; name: string; sub: string; lead: ReactNode; badges: ReactNode }[]; pick: Picked | null; onPick: (p: Picked) => void; loading: string | null; empty: string }) {
  const { t, choice, selBg } = useUi();
  return (
    <div role="radiogroup" aria-label={label} style={{ height: 196, overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
      {loading ? (
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 12, fontSize: 12.5, color: t.text2 }}>
          <Spinner size={12} />
          {loading}
        </span>
      ) : !rows.length ? (
        <span style={{ display: 'block', padding: 12, fontSize: 12.5, color: t.text2 }}>{empty}</span>
      ) : (
        rows.map((r, i) => {
          const on = r.id === pick?.id;
          return (
            <button
              key={r.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onPick({ id: r.id, name: r.name, sub: r.sub })}
              className={on ? undefined : 'od-act'}
              style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '7px 10px', border: 0, borderTop: i ? `1px solid ${t.divider}` : 0, background: on ? selBg : 'transparent', color: t.text, textAlign: 'left' }}
            >
              {r.lead}
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</span>
                  {r.badges}
                </span>
                {r.sub && <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.sub}</span>}
              </span>
              <span aria-hidden style={{ width: 16, height: 16, flex: '0 0 auto', boxSizing: 'border-box', borderRadius: '50%', border: choice(on).radioBorder, background: on ? choice(on).radioDot : 'transparent' }} />
            </button>
          );
        })
      )}
    </div>
  );
}

function UserPicker({ org, flags, pick, onPick, onProblem }: { org: Org; flags: TraceFlag[]; pick: Picked | null; onPick: (p: Picked) => void; onProblem: (p: string) => void }) {
  const { act } = useStore();
  const { t } = useUi();
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [me, setMe] = useState<UserRow | null>(null);

  // Finds people as you type, and you (the connection's user) first.
  useEffect(() => {
    let live = true;
    const id = window.setTimeout(
      () => {
        act
          .tool(org, cmd.users(org.target), (b, target) => b.usersFind(target, search), true)
          .then((r) => {
            if (!live) return;
            const list = normalizeUsers(r.result);
            setUsers(list);
            const mine = list.find((u) => u.username.toLowerCase() === org.username.toLowerCase());
            if (mine) setMe(mine);
          })
          .catch((e) => live && onProblem(errorText(e)));
      },
      search ? 300 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  useEffect(() => {
    if (!pick && me) onPick({ id: me.id, name: me.name, sub: me.username });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, pick]);

  const list = users ?? [];
  const rows = me && !search ? [me, ...list.filter((u) => u.id !== me.id)] : list;
  const chosen: UserRow | null = pick && !rows.some((u) => u.id === pick.id) ? { id: pick.id, name: pick.name, username: pick.sub, profile: '', lastLogin: '' } : null;
  const all = chosen ? [chosen, ...rows] : rows;

  return (
    <Field id="od-logging-user" label="Who">
      <input id="od-logging-user" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or username" spellCheck={false} style={{ ...fieldStyle(t), width: '100%' }} />
      <PickRows
        label="User"
        pick={pick}
        onPick={onPick}
        loading={users === null ? 'Finding people…' : null}
        empty={`No active user matches “${search.trim()}”.`}
        rows={all.map((u) => {
          const flag = flags.find((f) => f.entityId === u.id && minutesLeft(f) > 0);
          return {
            id: u.id,
            name: u.name,
            sub: u.username + (u.profile ? ` · ${u.profile}` : ''),
            lead: <Avatar name={u.name} />,
            badges: (
              <>
                {me?.id === u.id && <Badge tone="slate">You</Badge>}
                {flag && <Badge tone="green">{leftText(minutesLeft(flag))}</Badge>}
              </>
            ),
          };
        })}
      />
    </Field>
  );
}

function CodePicker({ org, kind, flags, pick, onPick, onProblem }: { org: Org; kind: 'class' | 'trigger'; flags: TraceFlag[]; pick: Picked | null; onPick: (p: Picked) => void; onProblem: (p: string) => void }) {
  const { act } = useStore();
  const { t } = useUi();
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<CodeRow[] | null>(null);
  const what = kind === 'class' ? 'class' : 'trigger';

  useEffect(() => {
    let live = true;
    const id = window.setTimeout(
      () => {
        act
          .tool(org, cmd.code(org.target, kind), (b, target) => b.codeFind(target, kind, search), true)
          .then((r) => live && setRows(normalizeCode(r.result)))
          .catch((e) => {
            if (!live) return;
            setRows([]);
            onProblem(errorText(e));
          });
      },
      search ? 300 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const list = rows ?? [];
  const chosen: CodeRow | null = pick && !list.some((c) => c.id === pick.id) ? { id: pick.id, name: pick.name, namespace: '', object: '' } : null;
  const all = chosen ? [chosen, ...list] : list;
  const Icon = kind === 'class' ? Braces : Zap;

  return (
    <Field id="od-logging-code" label={kind === 'class' ? 'Which class' : 'Which trigger'}>
      <input id="od-logging-code" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${what} names`} spellCheck={false} style={{ ...fieldStyle(t), width: '100%' }} />
      <PickRows
        label={kind === 'class' ? 'Apex class' : 'Apex trigger'}
        pick={pick}
        onPick={onPick}
        loading={rows === null ? `Finding ${what === 'class' ? 'classes' : 'triggers'}…` : null}
        empty={search.trim() ? `No ${what} matches “${search.trim()}”.` : `This org has no Apex ${what === 'class' ? 'classes' : 'triggers'}.`}
        rows={all.map((c) => {
          const flag = flags.find((f) => f.entityId === c.id && minutesLeft(f) > 0);
          const sub = [c.object && `on ${c.object}`, c.namespace && `${c.namespace} package`].filter(Boolean).join(' · ');
          return {
            id: c.id,
            name: c.namespace ? `${c.namespace}.${c.name}` : c.name,
            sub,
            lead: (
              <span aria-hidden style={{ flex: '0 0 auto', width: 28, height: 28, borderRadius: 7, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
                <Icon size={14} strokeWidth={2.2} />
              </span>
            ),
            badges: flag ? <Badge tone="green">{leftText(minutesLeft(flag))}</Badge> : null,
          };
        })}
      />
    </Field>
  );
}
