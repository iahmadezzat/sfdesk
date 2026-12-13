// The Sandboxes page: a production org's sandboxes, each copy Salesforce is
// making of them with its progress, and creating, cloning, refreshing,
// activating and deleting them. When a copy sfDesk started is done, sfDesk
// signs in to the sandbox so it shows up in Connections.

import { ArrowDown, ArrowUp, Boxes, ChevronsUpDown, Ellipsis, ExternalLink, Plus, RefreshCw, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getBackend, type SandboxCreateInput } from '../lib/backend';
import { cmd, useRequest, useStore } from '../state/store';
import {
  HISTORY,
  SANDBOX_FIRST_DIR,
  SANDBOX_SORT_KEYS,
  TYPES,
  aliasProblem,
  cantHaveSandboxes,
  classProblem,
  connectionOf,
  copiedAt,
  copyLength,
  duration,
  endedCopies,
  nameProblem,
  normalizeCopy,
  normalizeSandboxes,
  productionOf,
  productionOrgs,
  progressOf,
  refreshEvery,
  refreshWait,
  sandboxCmd,
  sandboxUsername,
  sectionOf,
  sortSandboxesBy,
  statusLabel,
  suggestAlias,
  templateChoices,
  templateIdProblem,
  templateLabel,
  typeInfo,
  typeLabel,
  withStarted,
  working,
  type Copy,
  type Linked,
  type Outcome,
  type Sandbox,
  type SandboxSort,
  type SandboxSortKey,
  type Template,
  type TypeKey,
} from '../lib/sandboxes';
import { errorText, type Org } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { useUi } from '../theme/theme';
import { useWidth } from './AnalyzerResults';
import { Footer, Modal, Note } from './Dialogs';
import { useTick } from './Overlays';
import { ErrorAlert, MenuButton, RunError, useCopy, useHeaderPad, useRemembered, type MenuItem } from './Page';
import { Badge, Meter, SearchField } from './Panels';
import { CloseButton, CmdLine, IconButton, KindAvatar, PrimaryButton, SecondaryButton, Spinner, Switch, fieldStyle, srOnly } from './ui';

/** How often the page reads copies that are running: while it shows, and while it doesn't. */
const POLL_MS = 20_000;
const BACKGROUND_MS = 60_000;
/** While the page shows, it also looks this often for copies started elsewhere. */
const LOOK_MS = 120_000;
const RETRY_MAX_MS = 120_000;

interface Prefs {
  prod: string | null;
  /** The column the list is sorted by, or null for the usual order (copies under way first). */
  sort: SandboxSort | null;
}

const loadPrefs = (raw: unknown): Prefs => {
  const r = (raw ?? {}) as Partial<Prefs>;
  const sort = r.sort && SANDBOX_SORT_KEYS.includes(r.sort.key) && (r.sort.dir === 'asc' || r.sort.dir === 'desc') ? { key: r.sort.key, dir: r.sort.dir } : null;
  return { prod: typeof r.prod === 'string' ? r.prod : null, sort };
};

/** The list's columns, and what each sort order is called. The last column holds the row menu. */
const COLUMNS: Record<SandboxSortKey, { label: string; asc: string; desc: string }> = {
  name: { label: 'Sandbox', asc: 'A to Z', desc: 'Z to A' },
  type: { label: 'Type', asc: 'smallest first', desc: 'largest first' },
  status: { label: 'Status', asc: 'waiting for you first', desc: 'ready first' },
  copied: { label: 'Copied', asc: 'oldest first', desc: 'newest first' },
  connection: { label: 'Connection', asc: 'A to Z', desc: 'Z to A' },
};

/** A column's next sort: its first direction, then the other, then back to the usual order. */
const nextSort = (key: SandboxSortKey, sort: SandboxSort | null): SandboxSort | null => {
  const first = SANDBOX_FIRST_DIR[key];
  if (sort?.key !== key) return { key, dir: first };
  return sort.dir === first ? { key, dir: first === 'asc' ? 'desc' : 'asc' } : null;
};

const keyOf = (prod: string, name: string) => `${prod}|${name.toLowerCase()}`;

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

type Dialog =
  | { kind: 'create'; prod: Org; source: Sandbox | null }
  | { kind: 'refresh'; prod: Org; sb: Sandbox }
  | { kind: 'delete'; prod: Org; sb: Sandbox; linked: Linked | null }
  | { kind: 'activate'; prod: Org; sb: Sandbox; activate: boolean }
  | { kind: 'signIn'; prod: Org; sb: Sandbox };

export function SandboxesView({ visible }: { visible: boolean }) {
  const { s, act, native } = useStore();
  const { t, mac } = useUi();
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.sandboxes', loadPrefs);
  const prods = productionOrgs(s.orgs);
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  // The production org follows the active connection: the org itself, or the one a
  // sandbox belongs to. With no active connection it's the one picked last. When the
  // active org's production org isn't connected, the page says so rather than show
  // another org's sandboxes. A pick from the menu holds until the active connection changes.
  const activeName = active?.username ?? null;
  const [picking, setPicking] = useState<{ prod: string; active: string | null } | null>(null);
  if (picking && picking.active !== activeName) setPicking(null);
  const byName = (u: string | null | undefined) => (u ? prods.find((o) => o.username === u) : undefined);
  const own = active ? (byName(activeName) ?? productionOf(active, prods)) : null;
  const lone = active && !own ? active : null;
  const prod = byName(picking?.prod) ?? own ?? (lone ? null : (byName(prefs.prod) ?? prods[0] ?? null));
  const pickProd = (u: string) => {
    savePrefs({ prod: u });
    setPicking({ prod: u, active: activeName });
  };
  const prodName = prod?.username ?? null;

  const [lists, setLists] = useState<Record<string, Sandbox[]>>({});
  const [errors, setErrors] = useState<Record<string, unknown>>({});
  const [behind, setBehind] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState<string | null>(null);
  const [signing, setSigning] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [pageRef, width] = useWidth();
  const pad = useHeaderPad(12);

  const listsRef = useRef(lists);
  const orgsRef = useRef(s.orgs);
  orgsRef.current = s.orgs;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const prodRef = useRef(prodName);
  prodRef.current = prodName;
  const lastRead = useRef<Record<string, number>>({});
  const retry = useRef<Record<string, { misses: number; at: number }>>({});
  const reading = useRef(new Set<string>());
  /** Sandboxes sfDesk created, by production org and name, with the connection name the person gave. */
  const started = useRef(new Map<string, string | null>());

  const putList = (who: string, list: Sandbox[]) => {
    listsRef.current = { ...listsRef.current, [who]: list };
    setLists(listsRef.current);
  };

  /** Signs in to a sandbox whose copy is done, and names the connection. */
  const signIn = useCallback(
    async (org: Org, sb: Sandbox, alias: string | null, auto: boolean): Promise<boolean> => {
      const key = keyOf(org.username, sb.name);
      setSigning((p) => [...p, key]);
      try {
        const r = await act.tool(org, sandboxCmd.signIn(org.target, sb.name), (b, target) => b.sandboxSignIn(target, sb.name));
        const res = (r.result ?? {}) as { done?: boolean; username?: string | null; message?: string | null };
        if (!res.done) {
          act.toast(res.message || `${sb.name} isn’t ready to sign in to yet.`);
          return false;
        }
        const username = res.username || sandboxUsername(org, sb.name);
        const named = orgsRef.current.find((o) => o.username.toLowerCase() === username.toLowerCase())?.alias ?? null;
        if (alias && !named) {
          await act.track(`sf alias set ${alias}=${username}`, (b) => b.aliasSet(alias, username, null)).catch(() => {});
        }
        await act.reloadOrgs();
        const as = named ?? alias;
        act.toast(auto ? `${sb.name} is ready, and sfDesk signed in to it${as ? ` as ${as}` : ''}` : `Signed in to ${sb.name}${as ? ` as ${as}` : ''}`, 'ok', { label: 'Make active', run: () => act.setActive(username) });
        return true;
      } catch (e) {
        act.toast(auto ? `${sb.name} is ready, but sfDesk couldn’t sign in to it: ${errorText(e)}` : errorText(e), 'error');
        return false;
      } finally {
        setSigning((p) => p.filter((k) => k !== key));
      }
    },
    [act],
  );

  /** Toasts, sign-ins and a system notification for copies that ended since the last read. */
  const onEnded = useCallback(
    (org: Org, items: { sandbox: Sandbox; outcome: Outcome }[]) => {
      const notify: { name: string; outcome: 'ready' | 'activate' | 'stopped' }[] = [];
      const show = (sb: Sandbox, then?: Dialog) => () => {
        act.showView('sandboxes');
        pickProd(org.username);
        if (then) setDialog(then);
        else setSearch(sb.name);
      };
      for (const { sandbox: sb, outcome } of items) {
        const key = keyOf(org.username, sb.name);
        if (outcome === 'ready') {
          const ours = started.current.has(key);
          const alias = started.current.get(key) ?? null;
          started.current.delete(key);
          const known = orgsRef.current.some((o) => o.username.toLowerCase() === sandboxUsername(org, sb.name).toLowerCase());
          if (ours || known) signIn(org, sb, alias, true);
          else act.toast(`${sb.name} is ready`, 'ok', { label: 'Sign in', run: show(sb, { kind: 'signIn', prod: org, sb }) });
          notify.push({ name: sb.name, outcome });
        } else if (outcome === 'activate') {
          act.toast(`${sb.name} is copied. Activate it to start using the new copy.`, 'ok', { label: 'Show', run: show(sb) });
          notify.push({ name: sb.name, outcome });
        } else if (outcome === 'stopped') {
          started.current.delete(key);
          act.toast(`Salesforce stopped copying ${sb.name}`, 'error', { label: 'Show', run: show(sb) });
          notify.push({ name: sb.name, outcome });
        } else {
          act.toast(`${sb.name} is deleted`);
        }
      }
      if (notify.length && native && !document.hasFocus()) {
        getBackend()
          .then((b) => b.sandboxNotify(notify))
          .catch(() => {});
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [act, native, signIn],
  );

  /**
   * Reads a production org's sandboxes and their copies. Quiet reads (the ones that
   * follow copies) leave the last-command bar alone and keep what's shown when they fail.
   */
  const read = useCallback(
    async (org: Org, quiet: boolean) => {
      const who = org.username;
      if (reading.current.has(who)) return;
      reading.current.add(who);
      lastRead.current[who] = Date.now();
      if (!quiet) setLoading(who);
      try {
        const r = await act.tool(org, sandboxCmd.list(org.target), (b, target) => b.sandboxList(target), quiet);
        const list = normalizeSandboxes(r.result);
        const before = listsRef.current[who];
        putList(who, list);
        delete retry.current[who];
        const drop = (p: Record<string, unknown>) => {
          if (!(who in p)) return p;
          const { [who]: _, ...rest } = p;
          return rest;
        };
        setBehind(drop);
        setErrors(drop);
        if (before) {
          const ended = endedCopies(before, list);
          if (ended.length) onEnded(org, ended);
        }
      } catch (e) {
        if (!quiet || !listsRef.current[who]) setErrors((p) => ({ ...p, [who]: e }));
        else {
          // Often the connection dropping for a moment: keep what's shown, and try
          // again a little later each time.
          const misses = (retry.current[who]?.misses ?? 0) + 1;
          retry.current[who] = { misses, at: Date.now() + Math.min(POLL_MS * 2 ** misses, RETRY_MAX_MS) };
          setBehind((p) => ({ ...p, [who]: e }));
        }
      } finally {
        reading.current.delete(who);
        if (!quiet) setLoading((p) => (p === who ? null : p));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [act, onEnded],
  );
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    if (!visible || !prod || lists[prod.username] || errors[prod.username] !== undefined) return;
    read(prod, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, prod?.username]);

  // Copies are followed on any page, so the "ready" toast comes when they're done:
  // every 20 seconds while the page shows, every minute when it doesn't.
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = Date.now();
      for (const [who, list] of Object.entries(listsRef.current)) {
        const shown = visibleRef.current && who === prodRef.current;
        const busy = list.some((sb) => working(sb.phase));
        if (!busy && !shown) continue;
        const every = busy ? (shown ? POLL_MS : BACKGROUND_MS) : LOOK_MS;
        if (now - (lastRead.current[who] ?? 0) < every || now < (retry.current[who]?.at ?? 0)) continue;
        const org = orgsRef.current.find((o) => o.username === who);
        if (org) readRef.current(org, true);
      }
    }, 5_000);
    return () => window.clearInterval(id);
  }, []);

  useRequest('sandboxes', (r) => {
    if (r.what === 'newSandbox' && prod) setDialog({ kind: 'create', prod, source: null });
  });

  /** A copy sfDesk started. A new sandbox gets signed in to when it's ready; a refreshed one when it has a connection already. */
  const onStarted = (org: Org, copy: Copy, info: { name: string; type: string; description?: string | null; sourceId?: string | null; sourceName?: string | null }, alias: string | null | undefined) => {
    if (alias !== undefined) started.current.set(keyOf(org.username, info.name), alias);
    putList(org.username, withStarted(listsRef.current[org.username] ?? [], copy, info));
    lastRead.current[org.username] = Date.now();
    setDialog(null);
  };

  const all = prod ? (lists[prod.username] ?? null) : null;
  const error = prod ? errors[prod.username] : undefined;
  const noSandboxes = error !== undefined && cantHaveSandboxes(errorText(error));
  const sort = prefs.sort;
  const sorted = useMemo(() => (all && prod ? sortSandboxesBy(all, sort, (sb) => connectionOf(sb, prod, s.orgs)?.org.name ?? null) : all), [all, sort, prod, s.orgs]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return !sorted ? [] : q ? sorted.filter((sb) => `${sb.name} ${typeLabel(sb.type)} ${sb.description ?? ''} ${statusLabel(sb).label}`.toLowerCase().includes(q)) : sorted;
  }, [sorted, search]);
  const counts = useMemo(() => {
    const list = all ?? [];
    return { all: list.length, working: list.filter((sb) => sectionOf(sb) === 'working').length, waiting: list.filter((sb) => sb.phase === 'activate').length };
  }, [all]);

  const header = (
    <div data-tauri-drag-region style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: pad }}>
      <div data-tauri-drag-region style={{ flex: '1 1 260px', minWidth: 0 }}>
        <h1 style={{ margin: 0, fontSize: t.h1, lineHeight: 1.2, fontWeight: Number(t.h1w), letterSpacing: '-0.01em' }}>Sandboxes</h1>
        <p style={{ margin: '3px 0 0', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: t.text2, minWidth: 0 }}>
          {!prod && lone && prods.length > 0 ? (
            <>
              <span>Production org</span>
              <span className="od-hubpick" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 3, minWidth: 0, maxWidth: 260, height: 22, padding: '0 5px', margin: '0 -5px', borderRadius: 6, color: t.text }}>
                <strong style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>Pick one</strong>
                <ChevronsUpDown size={12} strokeWidth={2.2} aria-hidden style={{ flex: '0 0 auto', color: t.text2 }} />
                <select aria-label="Production org" value="" onChange={(e) => e.target.value && pickProd(e.target.value)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', fontSize: 12.5 }}>
                  <option value="" disabled>
                    Pick a production org
                  </option>
                  {prods.map((o) => (
                    <option key={o.username} value={o.username}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </span>
            </>
          ) : prod ? (
            <>
              <span>Production org</span>
              <KindAvatar kind={prod.kind} size={16} letter radius="4px" />
              {prods.length > 1 ? (
                <span className="od-hubpick" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 3, minWidth: 0, maxWidth: 260, height: 22, padding: '0 5px', margin: '0 -5px', borderRadius: 6, color: t.text }}>
                  <strong style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{prod.name}</strong>
                  <ChevronsUpDown size={12} strokeWidth={2.2} aria-hidden style={{ flex: '0 0 auto', color: t.text2 }} />
                  <select aria-label="Production org" value={prod.username} onChange={(e) => pickProd(e.target.value)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', fontSize: 12.5 }}>
                    {prods.map((o) => (
                      <option key={o.username} value={o.username}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </span>
              ) : (
                <strong style={{ fontWeight: 600, color: t.text }}>{prod.name}</strong>
              )}
            </>
          ) : (
            'Create, refresh and clone your sandboxes, and follow each copy'
          )}
        </p>
      </div>
      {prod && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <IconButton label="Refresh" {...refreshProps(mac, 'Refresh', { what: 'Refresh the sandboxes' })} onClick={() => read(prod, false)} disabled={loading === prod.username} style={{ width: 32, height: 32, border: t.btnBorder, background: t.btnBg }}>
            {loading === prod.username ? <Spinner size={14} /> : <RefreshCw size={15} strokeWidth={2} />}
          </IconButton>
          <SecondaryButton onClick={() => act.openOrg(prod, 'sandboxes')} title={`Open the sandbox list in ${prod.name}’s Setup`} style={{ height: 32 }}>
            <ExternalLink size={14} strokeWidth={2} aria-hidden />
            Setup
          </SecondaryButton>
          {!noSandboxes && (
            <PrimaryButton onClick={() => setDialog({ kind: 'create', prod, source: null })} style={{ height: 32 }}>
              <Plus size={15} strokeWidth={2.4} aria-hidden />
              New sandbox
            </PrimaryButton>
          )}
        </div>
      )}
    </div>
  );

  let body: ReactNode;
  if (!prod && lone) {
    const pick = prods.length ? ' Pick a production org at the top to see its sandboxes.' : '';
    const add = (
      <div style={{ marginTop: 14 }}>
        <PrimaryButton
          onClick={() => {
            act.showView('connections');
            act.openAdd();
          }}
        >
          Add connection
        </PrimaryButton>
      </div>
    );
    body =
      lone.kind === 'sandbox' ? (
        <Empty title={`${lone.name}’s production org isn’t connected`}>
          Sandboxes are listed and made from the production org they belong to. Add it as a connection to see {lone.name} here with its other sandboxes.{pick}
          {add}
        </Empty>
      ) : lone.kind === 'scratch' ? (
        <Empty title="Scratch orgs don’t have sandboxes">
          Sandboxes belong to a production org, and {lone.name} is a scratch org.{pick || ' Add your production org as a connection to see its sandboxes here.'}
          {!prods.length && add}
        </Empty>
      ) : (
        <Empty title={`${lone.name} can’t have sandboxes`}>
          Sandboxes come with Enterprise, Unlimited and Performance Edition production orgs. Developer Edition and trial orgs don’t get them.{pick}
          {!prods.length && add}
        </Empty>
      );
  } else if (!prod) {
    body = (
      <Empty title={s.orgs.length ? 'Connect a production org to see its sandboxes' : 'Add a production org to see its sandboxes'}>
        Sandboxes belong to a production org. Add yours as a connection, and sfDesk lists its sandboxes here and follows each copy while Salesforce makes it.
        <div style={{ marginTop: 14 }}>
          <PrimaryButton
            onClick={() => {
              act.showView('connections');
              act.openAdd();
            }}
          >
            Add connection
          </PrimaryButton>
        </div>
      </Empty>
    );
  } else if (noSandboxes) {
    body = (
      <Empty title={`${prod.name} can’t have sandboxes`}>
        Salesforce says this org has no sandboxes to list. Sandboxes come with Enterprise, Unlimited and Performance Edition production orgs; Developer Edition and trial orgs don’t get them.
        {prods.length > 1 && ' Pick another production org at the top.'}
        <div style={{ marginTop: 14 }}>
          <PrimaryButton onClick={() => read(prod, false)}>Check again</PrimaryButton>
        </div>
      </Empty>
    );
  } else {
    const wide = width >= 860;
    const showCopied = width >= 700;
    let list: ReactNode;
    if (error !== undefined && !all) {
      list = (
        <div style={{ padding: 12 }}>
          <RunError error={error} org={prod} />
        </div>
      );
    } else if (!all) {
      list = (
        <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
          <Spinner size={12} />
          Reading {prod.name}’s sandboxes…
        </span>
      );
    } else if (!all.length) {
      list = (
        <div style={{ padding: '36px 16px', textAlign: 'center', fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
          {prod.name} has no sandboxes yet.
          <div style={{ marginTop: 12 }}>
            <PrimaryButton onClick={() => setDialog({ kind: 'create', prod, source: null })}>
              <Plus size={15} strokeWidth={2.4} aria-hidden />
              New sandbox
            </PrimaryButton>
          </div>
        </div>
      );
    } else if (!shown.length) {
      list = <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, color: t.text2 }}>No sandboxes match.</div>;
    } else {
      list = (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
          <thead>
            <tr style={{ position: 'sticky', top: 0, zIndex: 1, background: t.dlgFootSticky }}>
              {(['name', ...(wide ? ['type'] : []), 'status', ...(showCopied ? ['copied'] : []), 'connection'] as SandboxSortKey[]).map((k, i) => {
                const c = COLUMNS[k];
                const on = sort?.key === k;
                const Arrow = on && sort.dir === 'desc' ? ArrowDown : ArrowUp;
                const next = nextSort(k, sort);
                return (
                  <th key={k} scope="col" aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined} style={{ padding: 0, borderBottom: `1px solid ${t.divider}`, textAlign: 'left' }}>
                    <button
                      type="button"
                      className="od-act od-sort"
                      data-on={on || undefined}
                      onClick={() => savePrefs({ sort: next })}
                      title={on ? `Sorted ${c[sort.dir]}. Click for ${next ? c[next.dir] : 'the usual order'}` : `Sort by ${c.label.toLowerCase()}`}
                      style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', height: 30, padding: `0 10px 0 ${i === 0 ? 16 : 10}px`, border: 0, borderRadius: 0, background: 'transparent', color: on ? t.text : t.text2, fontSize: 11.5, fontWeight: 600, whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.04em' }}
                    >
                      {c.label}
                      <Arrow className="od-sort-i" size={12} strokeWidth={2.4} aria-hidden />
                    </button>
                  </th>
                );
              })}
              <th scope="col" style={{ padding: 0, borderBottom: `1px solid ${t.divider}` }}>
                <span style={srOnly}>Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((sb) => {
              const linked = connectionOf(sb, prod, s.orgs);
              return (
                <SandboxRow
                  key={sb.id}
                  sb={sb}
                  prod={prod}
                  linked={linked}
                  active={activeName}
                  wide={wide}
                  showCopied={showCopied}
                  signing={signing.includes(keyOf(prod.username, sb.name))}
                  behind={sectionOf(sb) === 'working' ? (behind[prod.username] ?? null) : null}
                  onDialog={setDialog}
                  onSignIn={() => (linked ? signIn(prod, sb, null, false) : setDialog({ kind: 'signIn', prod, sb }))}
                />
              );
            })}
          </tbody>
        </table>
      );
    }
    body = (
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', margin: '0 18px 14px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
          <SearchField value={search} onChange={setSearch} placeholder="Search sandboxes" width={240} disabled={!all?.length} />
          {all && all.length > 0 && (
            <span style={{ fontSize: 12.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {[`${all.length} ${all.length === 1 ? 'sandbox' : 'sandboxes'}`, counts.working ? `${counts.working} being copied` : null, counts.waiting ? `${counts.waiting} waiting for you` : null].filter(Boolean).join(' · ')}
            </span>
          )}
          {error !== undefined && all && (
            <span title={errorText(error)} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginLeft: 'auto', fontSize: 12, color: t.danger, whiteSpace: 'nowrap' }}>
              <TriangleAlert size={13} strokeWidth={2} aria-hidden />
              Couldn’t read the list again
            </span>
          )}
        </div>
        <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>{list}</div>
      </div>
    );
  }

  const others = (sb: Sandbox | null) => (all ?? []).filter((x) => x !== sb && x.current && x.phase !== 'deleting');
  return (
    <div ref={pageRef} style={{ flex: '1 1 auto', minHeight: 0, display: visible ? 'flex' : 'none', flexDirection: 'column' }}>
      {header}
      {body}
      {dialog?.kind === 'create' && (
        <CreateDialog
          prod={dialog.prod}
          source={dialog.source}
          sandboxes={lists[dialog.prod.username] ?? []}
          sources={others(null)}
          onClose={() => setDialog(null)}
          onStarted={(copy, input, source) => onStarted(dialog.prod, copy, { name: input.name, type: source?.type ?? typeInfo(input.licenseType)?.key ?? 'DEVELOPER', description: input.description, sourceId: source?.id ?? null, sourceName: source?.name ?? null }, input.alias)}
        />
      )}
      {dialog?.kind === 'refresh' && (
        <RefreshDialog
          prod={dialog.prod}
          sb={dialog.sb}
          sources={others(dialog.sb)}
          onClose={() => setDialog(null)}
          onStarted={(copy, source) => onStarted(dialog.prod, copy, { name: dialog.sb.name, type: dialog.sb.type, sourceId: source?.id ?? dialog.sb.sourceId, sourceName: source?.name ?? dialog.sb.sourceName }, undefined)}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          prod={dialog.prod}
          sb={dialog.sb}
          linked={dialog.linked}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            read(dialog.prod, true);
          }}
        />
      )}
      {dialog?.kind === 'activate' && (
        <ActivateDialog
          prod={dialog.prod}
          sb={dialog.sb}
          activate={dialog.activate}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            read(dialog.prod, true);
          }}
        />
      )}
      {dialog?.kind === 'signIn' && (
        <SignInDialog
          prod={dialog.prod}
          sb={dialog.sb}
          onClose={() => setDialog(null)}
          onSignIn={async (alias) => {
            const ok = await signIn(dialog.prod, dialog.sb, alias, false);
            if (ok) setDialog(null);
            return ok;
          }}
        />
      )}
    </div>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '48px 16px', textAlign: 'center', borderTop: `1px solid ${t.divider}` }}>
      <span aria-hidden style={{ width: 56, height: 56, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
        <Boxes size={28} strokeWidth={1.7} />
      </span>
      <strong style={{ fontSize: 16 }}>{title}</strong>
      <div style={{ maxWidth: 460, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One sandbox
// ---------------------------------------------------------------------------

function SandboxRow({
  sb,
  prod,
  linked,
  active,
  wide,
  showCopied,
  signing,
  behind,
  onDialog,
  onSignIn,
}: {
  sb: Sandbox;
  prod: Org;
  linked: Linked | null;
  active: string | null;
  wide: boolean;
  showCopied: boolean;
  signing: boolean;
  behind: unknown;
  onDialog: (d: Dialog) => void;
  onSignIn: () => void;
}) {
  const { t } = useUi();
  const { act } = useStore();
  const copy = useCopy();
  useTick(15_000);
  const now = Date.now();
  const cell = { padding: '10px 10px', borderBottom: `1px solid ${t.divider}`, verticalAlign: 'top' as const };
  const busy = working(sb.phase);
  const at = copiedAt(sb);
  const took = sb.current ? copyLength(sb.current, now) : null;
  const ready = !!sb.current;
  const sub = [wide ? null : typeLabel(sb.type), sb.sourceName ? `Cloned from ${sb.sourceName}` : null, sb.description].filter(Boolean).join(' · ');
  const items: MenuItem[] = [
    ...(linked && !linked.outdated
      ? [
          { label: `Open ${linked.org.name}`, onPick: () => act.openOrg(linked.org) },
          ...(linked.org.username !== active ? [{ label: 'Make it the active connection', onPick: () => act.setActive(linked.org.username) }] : []),
        ]
      : ready && sb.phase !== 'deleting'
        ? [{ label: linked ? 'Sign in again' : 'Sign in…', onPick: onSignIn }]
        : []),
    { label: busy ? 'Refresh… (once this copy ends)' : 'Refresh…', onPick: () => onDialog({ kind: 'refresh', prod, sb }), disabled: busy || sb.phase === 'activate' || !sb.latest },
    { label: 'Clone…', onPick: () => onDialog({ kind: 'create', prod, source: sb }), disabled: !ready || sb.phase === 'deleting' },
    { label: 'Copy name', onPick: () => copy(sb.name, 'the name') },
    ...(sb.current?.orgId ? [{ label: 'Copy org ID', onPick: () => copy(sb.current?.orgId ?? '', `${sb.name}’s org ID`) }] : []),
    { label: 'Delete…', onPick: () => onDialog({ kind: 'delete', prod, sb, linked }), disabled: sb.phase === 'deleting' || sb.id.startsWith('new:'), danger: true },
  ];
  return (
    <tr>
      <td style={{ ...cell, paddingLeft: 16, maxWidth: 320 }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{sb.name}</div>
        {sub && (
          <div title={sub} style={{ fontSize: 12, color: t.text2, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
            {sub}
          </div>
        )}
      </td>
      {wide && (
        <td style={{ ...cell, whiteSpace: 'nowrap' }}>
          <div>{typeLabel(sb.type)}</div>
          {typeInfo(sb.type) && <div style={{ fontSize: 12, color: t.text2 }}>{typeInfo(sb.type)?.copies}</div>}
        </td>
      )}
      <td style={{ ...cell, minWidth: 200 }}>
        <StatusCell sb={sb} now={now} behind={behind} onActivate={(activate) => onDialog({ kind: 'activate', prod, sb, activate })} />
      </td>
      {showCopied && (
        <td style={{ ...cell, whiteSpace: 'nowrap' }}>
          {at ? (
            <>
              <div title={new Date(at).toLocaleString()}>{day(at)}</div>
              {took !== null && <div style={{ fontSize: 12, color: t.text2 }}>Took {duration(took)}</div>}
            </>
          ) : (
            <span style={{ color: t.text2 }}>Not yet</span>
          )}
        </td>
      )}
      <td style={cell}>
        <ConnectionCell sb={sb} linked={linked} signing={signing} onSignIn={onSignIn} />
      </td>
      <td style={{ ...cell, textAlign: 'right', paddingRight: 12, width: 44 }}>
        <MenuButton iconOnly Icon={Ellipsis} label={`Actions for ${sb.name}`} items={items} />
      </td>
    </tr>
  );
}

function StatusCell({ sb, now, behind, onActivate }: { sb: Sandbox; now: number; behind: unknown; onActivate: (activate: boolean) => void }) {
  const { t } = useUi();
  const st = statusLabel(sb);
  const busy = working(sb.phase);
  const p = progressOf(sb);
  const len = sb.latest ? copyLength(sb.latest, now) : null;
  let line: ReactNode = null;
  if (sb.phase === 'copying') line = [p !== null ? `${Math.round(p * 100)}%` : null, len !== null ? `${duration(len)} so far` : null].filter(Boolean).join(' · ');
  else if (sb.phase === 'queued') line = `Waiting for Salesforce to start it${len !== null && len >= 60_000 ? ` · ${duration(len)}` : ''}`;
  else if (sb.phase === 'activating') line = sb.refresh ? 'Switching to the new copy' : `Almost done${len !== null ? ` · ${duration(len)} so far` : ''}`;
  else if (sb.phase === 'discarding') line = 'Throwing the new copy away';
  else if (sb.phase === 'deleting') line = 'Salesforce is deleting it';
  else if (sb.phase === 'activate') line = 'The new copy is ready. Activate it when people can lose the old one.';
  else if (sb.phase === 'stopped') line = 'Salesforce stopped this copy. Refresh the sandbox to try again.';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 360 }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Badge tone={st.tone} style={busy && sb.phase !== 'queued' ? { background: t.chipBg, color: t.accentText } : undefined}>
          {busy && sb.phase !== 'queued' && <Spinner size={9} width={1.6} />}
          {st.label}
        </Badge>
        {sb.refresh && sb.phase === 'copying' && sb.current && <span style={{ fontSize: 12, color: t.text2 }}>Still works until then</span>}
      </span>
      {sb.phase === 'copying' && (p !== null ? <Meter value={p} tone="accent" label={`${sb.name} copy progress`} /> : <Sweep label={`${sb.name} is being copied`} />)}
      {sb.phase === 'activating' && <Sweep label={`${sb.name} is being activated`} />}
      {line && <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>{line}</span>}
      {sb.phase === 'activate' && (
        <span style={{ display: 'flex', gap: 6 }}>
          <PrimaryButton onClick={() => onActivate(true)} style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}>
            Activate
          </PrimaryButton>
          <SecondaryButton onClick={() => onActivate(false)} style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}>
            Discard
          </SecondaryButton>
        </span>
      )}
      {behind !== null && (
        <span title={errorText(behind)} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.text2 }}>
          <Spinner size={10} />
          Couldn’t reach Salesforce just now. Trying again…
        </span>
      )}
    </div>
  );
}

/** A bar for a copy whose progress Salesforce doesn't give, with a light sweeping across it. */
function Sweep({ label }: { label: string }) {
  const { t } = useUi();
  return <span role="progressbar" aria-label={label} className="od-step-now" style={{ display: 'block', position: 'relative', height: 6, borderRadius: 6, overflow: 'hidden', background: t.codeBg, ['--od-sweep' as string]: t.accent }} />;
}

function ConnectionCell({ sb, linked, signing, onSignIn }: { sb: Sandbox; linked: Linked | null; signing: boolean; onSignIn: () => void }) {
  const { t } = useUi();
  const { act } = useStore();
  if (signing) {
    return (
      <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: t.text2, whiteSpace: 'nowrap' }}>
        <Spinner size={11} />
        Signing in…
      </span>
    );
  }
  if (linked) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start', minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: 220 }}>
          <KindAvatar kind={linked.org.kind} size={16} letter radius="4px" />
          <span title={linked.org.username} style={{ fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: linked.outdated ? t.text2 : t.text }}>
            {linked.org.name}
          </span>
          {!linked.outdated && (
            <IconButton label={`Open ${linked.org.name}`} onClick={() => act.openOrg(linked.org)} style={{ flex: '0 0 auto', width: 22, height: 22 }}>
              <ExternalLink size={12} strokeWidth={2} />
            </IconButton>
          )}
        </span>
        {linked.outdated && sb.current && sb.phase !== 'deleting' && (
          <>
            <span style={{ fontSize: 12, color: t.text2 }}>Signed in to the copy before the last refresh</span>
            <SecondaryButton onClick={onSignIn} style={{ height: 24, padding: '0 9px', fontSize: 12 }}>
              Sign in again
            </SecondaryButton>
          </>
        )}
      </div>
    );
  }
  if (sb.current && sb.phase !== 'deleting') {
    return (
      <SecondaryButton onClick={onSignIn} title={`Add ${sb.name} to your connections`} style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}>
        Sign in
      </SecondaryButton>
    );
  }
  return <span style={{ color: t.text2 }}>{working(sb.phase) && !sb.refresh ? 'Once it’s ready' : '–'}</span>;
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function DialogTitle({ id, title, sub, onClose }: { id: string; title: string; sub?: ReactNode; onClose: () => void }) {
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

function Labeled({ id, label, hint, problem, children }: { id: string; label: string; hint?: ReactNode; problem?: string | null; children: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
      <label htmlFor={id} style={{ fontSize: 12.5, fontWeight: 600 }}>
        {label}
      </label>
      {children}
      {problem ? <span style={{ fontSize: 12, lineHeight: 1.4, color: t.danger }}>{problem}</span> : hint && <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>{hint}</span>}
    </div>
  );
}

/** Production or one of the org's sandboxes, as the thing a new copy is made from. */
function SourceSelect({ id, prod, sources, value, onChange, noProduction }: { id: string; prod: Org; sources: Sandbox[]; value: string; onChange: (v: string) => void; noProduction?: boolean }) {
  const { t } = useUi();
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} style={{ ...fieldStyle(t), cursor: 'pointer' }}>
      {!noProduction && <option value="">Production ({prod.name})</option>}
      {sources.map((x) => (
        <option key={x.id} value={x.name}>
          {x.name} sandbox ({typeLabel(x.type)})
        </option>
      ))}
    </select>
  );
}

function CreateDialog({ prod, source: from, sandboxes, sources, onClose, onStarted }: { prod: Org; source: Sandbox | null; sandboxes: Sandbox[]; sources: Sandbox[]; onClose: () => void; onStarted: (copy: Copy, input: SandboxCreateInput, source: Sandbox | null) => void }) {
  const { s, act } = useStore();
  const { t, choice } = useUi();
  const [name, setName] = useState('');
  const [type, setType] = useState<TypeKey>('DEVELOPER');
  const [sourceName, setSourceName] = useState(from?.name ?? '');
  const [description, setDescription] = useState('');
  const [alias, setAlias] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [apexClass, setApexClass] = useState('');
  const [template, setTemplate] = useState('');
  const [typing, setTyping] = useState(false);
  const [history, setHistory] = useState(0);
  const [chatter, setChatter] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const source = sources.find((x) => x.name === sourceName) ?? null;
  const kind = source ? (typeInfo(source.type)?.key ?? null) : type;
  const full = kind === 'FULL';
  const needsTemplate = !source && kind === 'PARTIAL';
  const canTemplate = !source && (kind === 'PARTIAL' || kind === 'FULL');
  // The org's templates, read the first time Partial Copy or Full is picked.
  const [tpl, setTpl] = useState<{ result: unknown } | null>(null);
  const asked = useRef(false);
  const loadTemplates = useCallback(() => {
    asked.current = true;
    setTpl(null);
    act
      .tool(prod, sandboxCmd.templates(prod.target), (b, target) => b.sandboxTemplates(target), true)
      .then((r) => setTpl({ result: r.result }))
      .catch(() => setTpl({ result: null }));
  }, [act, prod]);
  useEffect(() => {
    if (canTemplate && !asked.current) loadTemplates();
  }, [canTemplate, loadTemplates]);
  const choices = useMemo(() => (tpl ? templateChoices(tpl.result, sandboxes) : null), [tpl, sandboxes]);
  const connection = alias ?? suggestAlias(prod, name, s.orgs);
  const problems = {
    name: nameProblem(name, sandboxes),
    alias: aliasProblem(connection, s.orgs),
    apexClass: classProblem(apexClass),
    template: !canTemplate ? null : needsTemplate && !template.trim() ? 'Pick a template. A Partial Copy sandbox copies the records its template picks.' : templateIdProblem(template),
  };
  const hasDef = !!(description.trim() || apexClass.trim() || (canTemplate && template.trim()) || (full && (history !== 0 || chatter)));
  const line = sandboxCmd.create(prod.target, { name: name.trim(), type: kind, source: source?.name ?? null, alias: connection.trim() || null, definition: hasDef });
  const go = async () => {
    setTried(true);
    if (Object.values(problems).some(Boolean)) {
      if (problems.apexClass) setMore(true);
      return;
    }
    const input: SandboxCreateInput = {
      target: prod.username,
      name: name.trim(),
      licenseType: source ? null : (typeInfo(type)?.flag ?? 'Developer'),
      source: source?.name ?? null,
      description: description.trim() || null,
      apexClass: apexClass.trim() || null,
      templateId: (canTemplate && template.trim()) || null,
      historyDays: full && history !== 0 ? history : null,
      copyChatter: full && chatter,
      alias: connection.trim() || null,
    };
    setBusy(true);
    setError(null);
    try {
      const r = await act.tool(prod, line, (b, target) => b.sandboxCreate({ ...input, target }));
      act.toast(`Salesforce is ${source ? 'cloning' : 'creating'} ${input.name}. sfDesk signs in to it when it’s ready.`);
      onStarted(normalizeCopy(r.result), input, source);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const show = (p: string | null) => (tried ? p : null);
  return (
    <Modal onClose={onClose} labelledBy="od-sbnew-title" width={600}>
      <DialogTitle id="od-sbnew-title" title={from ? `Clone ${from.name}` : 'New sandbox'} sub={<>In {prod.name}. Salesforce makes the copy in the background, which takes from minutes to days. sfDesk follows it here, even on other pages.</>} onClose={onClose} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px', fontSize: 13 }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12 }}>
          <Labeled id="od-sb-name" label="Name" hint="Up to 10 letters and numbers. It ends every username in the sandbox." problem={show(problems.name)}>
            <input id="od-sb-name" type="text" value={name} spellCheck={false} autoComplete="off" maxLength={10} placeholder="e.g. uat2" onChange={(e) => setName(e.target.value)} style={fieldStyle(t)} />
          </Labeled>
          <Labeled id="od-sb-from" label="Copy from" hint={source ? `A ${typeLabel(source.type)} sandbox, like ${source.name}, with its metadata and data as they are now.` : 'A copy of production, of the type you pick below.'}>
            <SourceSelect id="od-sb-from" prod={prod} sources={sources} value={sourceName} onChange={setSourceName} />
          </Labeled>
        </div>
        {!source && (
          <div role="radiogroup" aria-label="Type" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>Type</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8 }}>
              {TYPES.map((x) => {
                const on = type === x.key;
                const c = choice(on);
                return (
                  <button
                    key={x.key}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setType(x.key)}
                    style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: t.cardRadius, border: c.border, background: c.background, color: t.text, textAlign: 'left' }}
                  >
                    <span aria-hidden style={{ flex: '0 0 auto', marginTop: 1, width: 16, height: 16, boxSizing: 'border-box', borderRadius: '50%', border: c.radioBorder, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                      <span style={{ width: 7, height: 7, borderRadius: '50%', background: c.radioDot }} />
                    </span>
                    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{x.label}</span>
                      <span style={{ fontSize: 12, color: t.text2 }}>{x.copies}</span>
                      <span style={{ fontSize: 12, color: t.text2 }}>
                        {x.storage} · {refreshEvery(x.refreshDays).toLowerCase()}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            <span style={{ fontSize: 12, color: t.text2 }}>Each type uses one of the org’s sandbox licenses. Salesforce says so if none are left.</span>
          </div>
        )}
        {canTemplate && (
          <TemplateField
            prod={prod}
            choices={choices}
            required={needsTemplate}
            value={template}
            typing={typing}
            problem={show(problems.template)}
            onPick={(v, manual) => {
              setTyping(manual);
              setTemplate(v);
            }}
            onReload={loadTemplates}
          />
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12 }}>
          <Labeled id="od-sb-desc" label="Description" hint="Optional. Shows in Setup and here.">
            <input id="od-sb-desc" type="text" value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Testing the spring release" style={fieldStyle(t)} />
          </Labeled>
          <Labeled id="od-sb-alias" label="Connection name" hint="When it’s ready, sfDesk signs in and adds it to Connections with this name." problem={show(problems.alias)}>
            <input id="od-sb-alias" type="text" value={connection} spellCheck={false} autoComplete="off" onChange={(e) => setAlias(e.target.value)} placeholder="e.g. acme-uat2" style={fieldStyle(t)} />
          </Labeled>
        </div>
        <div>
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} style={{ padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}>
            {more ? 'Fewer options' : 'More options'}
          </button>
        </div>
        {more && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Labeled id="od-sb-class" label="Apex class to run after each copy" hint="Optional. A class that implements SandboxPostCopy, to set the sandbox up: mask data, change settings, make test users." problem={show(problems.apexClass)}>
              <input id="od-sb-class" type="text" value={apexClass} spellCheck={false} autoComplete="off" onChange={(e) => setApexClass(e.target.value)} placeholder="e.g. PrepareSandbox" style={fieldStyle(t)} />
            </Labeled>
            {full && (
              <>
                <Labeled id="od-sb-history" label="Field history to copy">
                  <select id="od-sb-history" value={history} onChange={(e) => setHistory(Number(e.target.value))} style={{ ...fieldStyle(t), cursor: 'pointer' }}>
                    {HISTORY.map((h) => (
                      <option key={h.days} value={h.days}>
                        {h.label}
                      </option>
                    ))}
                  </select>
                </Labeled>
                <Switch on={chatter} onClick={() => setChatter(!chatter)} title="Copy Chatter posts and files" hint="Makes the copy bigger and slower." />
              </>
            )}
          </div>
        )}
        {s.settings.showCommands && <CmdLine>{line}</CmdLine>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
        <button type="submit" hidden />
      </form>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton onClick={go} disabled={busy}>
          {busy ? <Spinner size={13} color="#ffffff" /> : <Plus size={14} strokeWidth={2.4} aria-hidden />}
          {busy ? 'Starting…' : source ? 'Clone sandbox' : 'Create sandbox'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

/** Picks the sandbox template for a Partial Copy (required) or Full sandbox (optional). */
function TemplateField({ prod, choices, required, value, typing, problem, onPick, onReload }: { prod: Org; choices: { listed: boolean; templates: Template[] } | null; required: boolean; value: string; typing: boolean; problem: string | null; onPick: (id: string, typed: boolean) => void; onReload: () => void }) {
  const { t } = useUi();
  const { act } = useStore();
  const id = 'od-sb-template';
  const label = required ? 'Sandbox template' : 'Sandbox template (optional)';
  const where = 'Sandboxes → Sandbox Templates in Setup';
  const link = { padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12, fontWeight: 600 } as const;
  const setup = (
    <button type="button" onClick={() => act.openOrg(prod, 'sandboxes')} style={link}>
      Open Setup
    </button>
  );
  const listed = !!choices?.templates.length;
  const pasted = (
    <input id={listed ? `${id}-id` : id} aria-label={listed ? 'Template ID' : undefined} type="text" value={value} spellCheck={false} autoComplete="off" placeholder="e.g. 1ps5j000000AbCd" onChange={(e) => onPick(e.target.value, true)} style={{ ...fieldStyle(t), fontFamily: t.mono }} />
  );
  if (!choices) {
    return (
      <Labeled id={id} label={label}>
        <select id={id} disabled style={{ ...fieldStyle(t), opacity: 0.7 }}>
          <option>Reading {prod.name}’s templates…</option>
        </select>
      </Labeled>
    );
  }
  if (!listed) {
    // Nothing to pick: the org has none, or Salesforce wouldn't list them.
    const hint = choices.listed ? (
      <>
        {prod.name} has no sandbox templates yet.{required ? ' A Partial Copy needs one to know which records to copy.' : ''} Make one under {where}, then{' '}
        <button type="button" onClick={onReload} style={link}>
          check again
        </button>
        . {setup}
      </>
    ) : (
      <>
        Salesforce didn’t list {prod.name}’s templates, so paste the ID of one from {where}. {setup}
      </>
    );
    return (
      <Labeled id={id} label={label} hint={hint} problem={problem}>
        {pasted}
      </Labeled>
    );
  }
  const picked = typing ? null : (choices.templates.find((x) => x.id === value) ?? null);
  const hint = typing
    ? `Paste the ID of a template from ${where}.`
    : picked
      ? picked.description || (picked.usedBy.length ? `Used by ${picked.usedBy.join(', ')}.` : 'Copies the records of the objects it picks.')
      : required
        ? 'Templates pick which objects’ records go into the copy.'
        : 'Without one, the copy has every object’s records.';
  return (
    <Labeled id={id} label={label} hint={hint} problem={problem}>
      <select id={id} value={typing ? '__id' : value} onChange={(e) => (e.target.value === '__id' ? onPick('', true) : onPick(e.target.value, false))} style={{ ...fieldStyle(t), cursor: 'pointer' }}>
        <option value="" disabled={required}>
          {required ? 'Pick a template' : 'None: copy every object'}
        </option>
        {choices.templates.map((x) => (
          <option key={x.id} value={x.id}>
            {templateLabel(x)}
          </option>
        ))}
        <option value="__id">Paste a template ID…</option>
      </select>
      {typing && pasted}
    </Labeled>
  );
}

/** Type the sandbox's name to go ahead: for steps that wipe it. */
function ConfirmName({ name, value, onChange }: { name: string; value: string; onChange: (v: string) => void }) {
  const { t } = useUi();
  return (
    <Labeled id="od-sb-confirm" label={`Type ${name} to confirm`}>
      <input id="od-sb-confirm" type="text" value={value} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)} placeholder={name} style={fieldStyle(t)} />
    </Labeled>
  );
}

const confirmed = (typed: string, name: string) => typed.trim().toLowerCase() === name.toLowerCase();

function RefreshDialog({ prod, sb, sources, onClose, onStarted }: { prod: Org; sb: Sandbox; sources: Sandbox[]; onClose: () => void; onStarted: (copy: Copy, source: Sandbox | null) => void }) {
  const { s, act } = useStore();
  // A clone refreshes from a sandbox: Salesforce has no way back to production for it.
  const cloned = !!sb.sourceId;
  const [sourceName, setSourceName] = useState(sb.sourceName ?? (cloned ? (sources[0]?.name ?? '') : ''));
  const [autoActivate, setAutoActivate] = useState(true);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const source = sources.find((x) => x.name === sourceName) ?? null;
  const from = source ? `${source.name} sandbox` : 'production';
  const wait = refreshWait(sb, Date.now());
  const line = sandboxCmd.refresh(prod.target, sb.name, source && source.id !== sb.sourceId ? source.name : null, autoActivate);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const pass = source && source.id !== sb.sourceId ? source.name : null;
      const r = await act.tool(prod, line, (b, target) => b.sandboxRefresh({ target, name: sb.name, source: pass, autoActivate }));
      act.toast(`Salesforce is refreshing ${sb.name}. It keeps working until the new copy is ready.`);
      onStarted(normalizeCopy(r.result), source);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} labelledBy="od-sbref-title" width={540}>
      <DialogTitle id="od-sbref-title" title={`Refresh ${sb.name}?`} sub={`A new copy of ${from} replaces what’s in the sandbox. ${sb.name} keeps working while Salesforce makes it.`} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        <Note>Everything changed in {sb.name} since its last copy is lost: metadata, records and users. Deploy or export what you need to keep first.</Note>
        {(sources.length > 0 || cloned) && (
          <Labeled id="od-sbref-from" label="Copy from">
            <SourceSelect id="od-sbref-from" prod={prod} sources={sources} value={sourceName} onChange={setSourceName} noProduction={cloned} />
          </Labeled>
        )}
        <Switch on={autoActivate} onClick={() => setAutoActivate(!autoActivate)} title="Switch to the new copy as soon as it’s ready" hint={autoActivate ? 'People signed in to the sandbox are signed out then.' : 'The new copy waits for you to activate it here, so you pick the moment.'} />
        {wait !== null && (
          <span style={{ fontSize: 12.5, color: 'inherit' }}>
            {typeLabel(sb.type)} sandboxes can usually be refreshed {refreshEvery(typeInfo(sb.type)?.refreshDays ?? 1).replace('Refresh ', '')}, so Salesforce may say no until {day(wait)}.
          </span>
        )}
        <ConfirmName name={sb.name} value={typed} onChange={setTyped} />
        {s.settings.showCommands && <CmdLine>{line}</CmdLine>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton danger onClick={go} disabled={busy || !confirmed(typed, sb.name) || (cloned && !source)}>
          {busy ? <Spinner size={13} color="#ffffff" /> : <RefreshCw size={14} strokeWidth={2.2} aria-hidden />}
          {busy ? 'Starting…' : 'Refresh sandbox'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function DeleteDialog({ prod, sb, linked, onClose, onDone }: { prod: Org; sb: Sandbox; linked: Linked | null; onClose: () => void; onDone: () => void }) {
  const { s, act } = useStore();
  const [typed, setTyped] = useState('');
  const [signOut, setSignOut] = useState(!!linked);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const line = sandboxCmd.remove(prod.target, sb.id);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await act.tool(prod, line, (b, target) => b.sandboxDelete(target, sb.id));
    } catch (e) {
      setError(e);
      setBusy(false);
      return;
    }
    if (signOut && linked) {
      try {
        await act.tool(linked.org, cmd.logout(linked.org), (b, target) => b.orgLogout(target));
        await act.reloadOrgs();
      } catch {
        act.toast(`Salesforce is deleting ${sb.name}, but sfDesk couldn’t remove the ${linked.org.name} connection`, 'error');
        onDone();
        return;
      }
    }
    act.toast(`Salesforce is deleting ${sb.name}`);
    onDone();
  };
  return (
    <Modal onClose={onClose} labelledBy="od-sbdel-title" width={500}>
      <DialogTitle id="od-sbdel-title" title={`Delete ${sb.name}?`} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        <span>Salesforce deletes the {typeLabel(sb.type)} sandbox and everything in it, and its license is free for a new one.</span>
        <Note>This can’t be undone.</Note>
        {linked && <Switch on={signOut} onClick={() => setSignOut(!signOut)} title={`Also remove the ${linked.org.name} connection`} hint="It won’t sign in to anything once the sandbox is gone." />}
        <ConfirmName name={sb.name} value={typed} onChange={setTyped} />
        {s.settings.showCommands && <CmdLine>{line}</CmdLine>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton danger onClick={go} disabled={busy || !confirmed(typed, sb.name)}>
          {busy && <Spinner size={13} color="#ffffff" />}
          {busy ? 'Deleting…' : 'Delete sandbox'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function ActivateDialog({ prod, sb, activate, onClose, onDone }: { prod: Org; sb: Sandbox; activate: boolean; onClose: () => void; onDone: () => void }) {
  const { s, act } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const copyId = sb.latest?.id ?? '';
  const line = sandboxCmd.activate(prod.target, copyId, activate);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await act.tool(prod, line, (b, target) => b.sandboxActivate(target, copyId, activate));
      act.toast(activate ? `Salesforce is switching ${sb.name} to the new copy` : `Salesforce is throwing the new copy of ${sb.name} away`);
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} labelledBy="od-sbact-title" width={500}>
      <DialogTitle id="od-sbact-title" title={activate ? `Activate the new copy of ${sb.name}?` : `Discard the new copy of ${sb.name}?`} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        {activate ? (
          <>
            <span>The sandbox switches to the copy Salesforce just made.</span>
            <Note>The org in use now is replaced and everything in it is gone. People signed in to it are signed out.</Note>
          </>
        ) : (
          <span>Salesforce throws the copy away, and {sb.name} stays as it is. You can refresh it again later.</span>
        )}
        {s.settings.showCommands && <CmdLine>{line}</CmdLine>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton danger onClick={go} disabled={busy || !copyId}>
          {busy && <Spinner size={13} color="#ffffff" />}
          {activate ? (busy ? 'Activating…' : 'Activate') : busy ? 'Discarding…' : 'Discard copy'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function SignInDialog({ prod, sb, onClose, onSignIn }: { prod: Org; sb: Sandbox; onClose: () => void; onSignIn: (alias: string | null) => Promise<boolean> }) {
  const { s } = useStore();
  const { t } = useUi();
  const [alias, setAlias] = useState(() => suggestAlias(prod, sb.name, s.orgs));
  const [busy, setBusy] = useState(false);
  const problem = aliasProblem(alias, s.orgs);
  const user = sandboxUsername(prod, sb.name);
  const go = async () => {
    if (problem) return;
    setBusy(true);
    const ok = await onSignIn(alias.trim() || null);
    if (!ok) setBusy(false);
  };
  return (
    <Modal onClose={onClose} labelledBy="od-sbsign-title" width={500}>
      <DialogTitle id="od-sbsign-title" title={`Sign in to ${sb.name}`} sub={<>sfDesk signs in with {prod.name}’s sign-in, as {user}. Salesforce copies your production user into every sandbox.</>} onClose={onClose} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px', fontSize: 13 }}
      >
        <Labeled id="od-sbsign-alias" label="Name this connection" problem={problem}>
          <input id="od-sbsign-alias" type="text" value={alias} spellCheck={false} autoComplete="off" onChange={(e) => setAlias(e.target.value)} placeholder="e.g. acme-uat" style={fieldStyle(t)} />
        </Labeled>
        {s.settings.showCommands && <CmdLine>{sandboxCmd.signIn(prod.target, sb.name)}</CmdLine>}
        <button type="submit" hidden />
      </form>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton onClick={go} disabled={busy || !!problem}>
          {busy && <Spinner size={13} color="#ffffff" />}
          {busy ? 'Signing in…' : 'Sign in'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}
