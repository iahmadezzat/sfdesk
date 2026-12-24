// The Users page: find someone in the active connection's org, see their
// profile, role, permission sets and recent logins, and do the everyday admin
// jobs: assign or remove permission sets and groups, reset a password, freeze,
// unfreeze or unlock them, log in as them, or open their record in Salesforce.
// Changes on production ask first, once per session, as record saves do. The
// core is src-tauri/src/users.rs.

import { ArrowLeft, Check, Copy, Ellipsis, ExternalLink, KeyRound, LockOpen, LogIn, Pencil, Plus, RefreshCw, Snowflake, Sun, Users as UsersIcon, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  STATE_LABEL,
  USER_SHOWS,
  allowed,
  available,
  batchOutcome,
  day,
  filterAssignments,
  filterGrantable,
  friendlyError,
  initials,
  isSelf,
  kindLabel,
  lastLoginText,
  loginOk,
  normalizeCounts,
  normalizeDetail,
  normalizeGrantable,
  normalizeUserList,
  sameId,
  userState,
  usersCmd,
  when,
  type Assignment,
  type GrantKind,
  type Grantable,
  type UserCounts,
  type UserDetail,
  type UserList,
  type UserRow,
  type UserShow,
} from '../lib/users';
import { errorText, isSfError, type Org, type ProductionOrg } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { restBase, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { useWidth } from './AnalyzerResults';
import { Footer, Modal, Note } from './Dialogs';
import { ErrorAlert, MenuButton, NoConnection, PageShell, RunError, needsSignIn, useCopy, useRemembered } from './Page';
import { Badge, SearchField, Tabs } from './Panels';
import { openInSalesforce, PANEL_WIDTH, RecordViewer, useRoomFor, type Viewing } from './RecordViewer';
import { CloseButton, CmdLine, IconButton, PrimaryButton, SecondaryButton, Spinner } from './ui';

type Tab = 'permsets' | 'logins' | 'details';

interface Prefs {
  show: UserShow;
  tab: Tab;
}

function loadPrefs(raw: unknown): Prefs {
  const r = (raw ?? {}) as Partial<Prefs>;
  return {
    show: USER_SHOWS.includes(r.show as UserShow) ? (r.show as UserShow) : 'active',
    tab: r.tab === 'logins' || r.tab === 'details' ? r.tab : 'permsets',
  };
}

/** Room for the list, a user and the record panel side by side; with less, the panel covers the page. */
const VIEWER_ROOM = 900 + PANEL_WIDTH;

/** The lists kept for tabs and searches, newest last, at most 12; `keep` always stays. */
function keepLists(byKey: Record<string, UserList>, keep: string): Record<string, UserList> {
  const keys = Object.keys(byKey).filter((k) => k !== keep);
  const out: Record<string, UserList> = {};
  for (const k of keys.slice(-11)) out[k] = byKey[k];
  out[keep] = byKey[keep];
  return out;
}

const SHOW_LABEL: Record<UserShow, string> = { active: 'Active', frozen: 'Frozen', inactive: 'Inactive', all: 'All' };

/** Production orgs confirmed this session, by username: they aren't asked about again. */
const confirmedOrgs = new Map<string, ProductionOrg>();

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function UsersView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const org = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const who = org?.username ?? null;
  const whoRef = useRef(who);
  whoRef.current = who;
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.users', loadPrefs);
  const [search, setSearch] = useState('');
  // Each tab and search keeps its own list, so a tab never shows another tab's users while it loads.
  const [lists, setLists] = useState<{ org: string; byKey: Record<string, UserList> } | null>(null);
  const [listError, setListError] = useState<{ org: string; key: string; error: unknown } | null>(null);
  const [listBusy, setListBusy] = useState<string | null>(null);
  const loadedFor = useRef<string | null>(null);
  const [picked, setPicked] = useState<{ org: string; id: string } | null>(null);
  const [detail, setDetail] = useState<{ org: string; id: string; data: UserDetail } | null>(null);
  const [detailError, setDetailError] = useState<{ org: string; id: string; error: unknown } | null>(null);
  const [detailBusy, setDetailBusy] = useState<string | null>(null);
  const [detailOnly, setDetailOnly] = useState(false);
  const [counts, setCounts] = useState<{ org: string; data: UserCounts } | null>(null);
  const countsFailed = useRef<string | null>(null);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const viewSeq = useRef(0);
  const [pageRef, width] = useWidth();
  const wide = width >= 860;
  const shell = useRef<HTMLSpanElement | null>(null);
  const viewBeside = useRoomFor(shell, VIEWER_ROOM, !!viewing);

  const key = `${prefs.show}\u0000${search.trim()}`;
  const loadList = useCallback(
    async (quiet = false) => {
      if (!org) return;
      const me = org.username;
      const k = `${prefs.show}\u0000${search.trim()}`;
      setListBusy(k);
      try {
        const r = await act.tool(org, usersCmd.search(org.target), (b, target) => b.usersSearch(target, search.trim(), prefs.show), quiet);
        if (whoRef.current !== me) return;
        const data = normalizeUserList(r.result);
        setLists((l) => ({ org: me, byKey: keepLists({ ...(l && l.org === me ? l.byKey : {}), [k]: data }, k) }));
        setListError((e) => (e && e.key === k ? null : e));
      } catch (e) {
        if (whoRef.current === me) setListError({ org: me, key: k, error: e });
      } finally {
        setListBusy((b) => (b === k ? null : b));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [who, prefs.show, search],
  );

  // The list follows the search as it's typed, a moment after the last key.
  // A tab already read shows at once and is read again behind it; coming back to the page reads nothing.
  useEffect(() => {
    if (!visible || !org) return;
    const at = `${who}\u0000${key}`;
    if (loadedFor.current === at && lists?.org === who && lists.byKey[key]) return;
    const timer = setTimeout(() => {
      loadedFor.current = at;
      loadList(lists?.org === who);
    }, search ? 350 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, who, key]);

  // How many users each tab holds, in the whole org. Read in the background; the tabs just go without when it fails.
  const loadCounts = useCallback(
    async () => {
      if (!org) return;
      const me = org.username;
      try {
        const r = await act.tool(org, usersCmd.counts(org.target), (b, target) => b.usersCounts(target), true);
        if (whoRef.current === me) setCounts({ org: me, data: normalizeCounts(r.result) });
        if (countsFailed.current === me) countsFailed.current = null;
      } catch {
        // Nothing to show: the list itself says what's wrong. They're read again once the sign-in works.
        countsFailed.current = me;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [who],
  );
  useEffect(() => {
    if (!visible || !org || counts?.org === who) return;
    loadCounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, who]);

  const loadDetail = useCallback(
    async (id: string, quiet = false) => {
      if (!org) return;
      const me = org.username;
      setDetailBusy(id);
      try {
        const r = await act.tool(org, usersCmd.detail(org.target, id), (b, target) => b.userDetail(target, id), quiet);
        if (whoRef.current !== me) return;
        const data = normalizeDetail(r.result);
        setDetail({ org: me, id, data });
        setDetailError(null);
        // The lists show the same user's state: keep them in step.
        setLists((l) =>
          l && l.org === me
            ? {
                ...l,
                byKey: Object.fromEntries(
                  Object.entries(l.byKey).map(([k, list]) => [k, { ...list, users: list.users.map((u) => (sameId(u.id, id) ? { ...u, active: data.user.active, frozen: data.login?.frozen ?? u.frozen, locked: data.login?.locked ?? u.locked, lastLogin: data.user.lastLogin } : u)) }]),
                ),
              }
            : l,
        );
      } catch (e) {
        if (whoRef.current === me) setDetailError({ org: me, id, error: e });
      } finally {
        setDetailBusy((b) => (b === id ? null : b));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [who],
  );

  // This tab's list. While a new search loads, the tab's last list stays, faded; another tab's never shows.
  const own = lists && lists.org === who ? lists.byKey : null;
  const exact = own?.[key] ?? null;
  const lastShown = useRef<{ org: string; show: UserShow; data: UserList } | null>(null);
  if (exact && who) lastShown.current = { org: who, show: prefs.show, data: exact };
  const fallback = !exact && lastShown.current && lastShown.current.org === who && lastShown.current.show === prefs.show ? lastShown.current.data : null;
  const shownList = exact ?? fallback;
  const users = shownList?.users ?? null;
  const fading = !exact && !!fallback;
  const shownError = listError && listError.org === who && listError.key === key ? listError.error : null;
  const pickedId = picked && picked.org === who ? picked.id : null;
  const current = detail && detail.org === who && pickedId && sameId(detail.id, pickedId) ? detail.data : null;
  const currentError = detailError && detailError.org === who && pickedId && sameId(detailError.id, pickedId) ? detailError.error : null;

  // The first user is picked when nobody is, so the page never opens empty.
  useEffect(() => {
    if (!visible || !users || pickedId || !wide || !who) return;
    if (users[0]) setPicked({ org: who, id: users[0].id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, users, pickedId, wide]);

  useEffect(() => {
    if (!visible || !pickedId) return;
    if (current || detailBusy === pickedId || currentError) return;
    loadDetail(pickedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, pickedId, who]);

  // Once a sign-in that had expired works again, read what failed.
  const status = org?.status;
  useEffect(() => {
    if (!visible || status !== 'connected') return;
    if (shownError) loadList();
    if (countsFailed.current === who) loadCounts();
    if (pickedId && currentError) loadDetail(pickedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // After a change, other tabs and searches may hold the user in the wrong place: they're read again when opened.
  const forgetOtherLists = () => setLists((l) => (l && l.org === who ? { ...l, byKey: l.byKey[key] ? { [key]: l.byKey[key] } : {} } : l));

  const refresh = () => {
    forgetOtherLists();
    loadList(true);
    if (pickedId) loadDetail(pickedId, true);
    loadCounts();
  };

  // The record panel edits every field of the picked user, as in Query. It closes with the connection, and follows the picked user.
  useEffect(() => setViewing(null), [who]);
  const editUser = (id: string) => setViewing({ id, object: 'User', tooling: false, username: who ?? '', seq: ++viewSeq.current, edit: true });
  useEffect(() => {
    if (viewing && pickedId && !sameId(viewing.id, pickedId)) setViewing({ ...viewing, id: pickedId, seq: ++viewSeq.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedId]);
  const shownCounts = counts && counts.org === who ? counts.data : null;

  const right = (
    <IconButton label="Refresh" {...refreshProps(mac, 'Refresh', { what: 'Refresh the users' })} onClick={refresh} disabled={listBusy !== null} style={{ width: 32, height: 32, border: t.btnBorder, background: t.btnBg }}>
      {listBusy !== null ? <Spinner size={14} /> : <RefreshCw size={15} strokeWidth={2} />}
    </IconButton>
  );

  if (!org) {
    return (
      <PageShell visible={visible} title="Users" org={null}>
        <NoConnection Icon={UsersIcon} what="manage its users" />
      </PageShell>
    );
  }

  const listPane = (
    <div style={{ flex: wide ? '0 0 360px' : '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
        <SearchField value={search} onChange={setSearch} placeholder="Search name, username or email" width="100%" />
        <Tabs label="Show users" value={prefs.show} onChange={(show) => savePrefs({ show })} items={USER_SHOWS.map((k) => ({ key: k, label: SHOW_LABEL[k], count: shownCounts?.[k] ?? undefined }))} style={{ alignSelf: 'flex-start' }} />
      </div>
      <div role="listbox" aria-label="Users" aria-busy={!exact || undefined} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', opacity: fading ? 0.5 : 1, transition: 'opacity 120ms' }}>
        {shownError ? (
          <div style={{ padding: 10 }}>
            <RunError error={shownError} org={org} />
          </div>
        ) : !users ? (
          <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
            <Spinner size={12} />
            {prefs.show === 'all' ? `Reading ${org.name}’s users…` : `Reading ${SHOW_LABEL[prefs.show].toLowerCase()} users…`}
          </span>
        ) : !users.length ? (
          <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, lineHeight: 1.5, color: t.text2 }}>{search.trim() ? 'No users match.' : prefs.show === 'frozen' ? 'Nobody is frozen.' : prefs.show === 'inactive' ? 'No inactive users.' : 'No users here.'}</div>
        ) : (
          users.map((u) => (
            <UserItem
              key={u.id}
              u={u}
              current={!!pickedId && sameId(u.id, pickedId)}
              onClick={() => {
                setPicked({ org: org.username, id: u.id });
                if (!wide) setDetailOnly(true);
              }}
              onBrowser={() => openInSalesforce(act, org, u.id, u.name)}
            />
          ))
        )}
      </div>
      {users && shownList?.more && <div style={{ padding: '8px 12px', borderTop: `1px solid ${t.divider}`, fontSize: 12, color: t.text2 }}>The first {users.length} by name. Search to find others.</div>}
    </div>
  );

  const detailPane = pickedId ? (
    current ? (
      <UserPanel
        key={`${who}:${pickedId}`}
        org={org}
        d={current}
        loading={detailBusy === pickedId}
        onBack={wide ? null : () => setDetailOnly(false)}
        tab={prefs.tab}
        onTab={(tab) => savePrefs({ tab })}
        reload={() => {
          forgetOtherLists();
          loadDetail(pickedId, true);
          loadCounts();
        }}
        onEdit={() => editUser(current.user.id)}
      />
    ) : (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
        {!wide && (
          <IconButton label="Back to users" onClick={() => setDetailOnly(false)} style={{ width: 28, height: 28, marginLeft: -6 }}>
            <ArrowLeft size={15} strokeWidth={2} />
          </IconButton>
        )}
        {currentError !== null ? (
          <RunError error={currentError} org={org} />
        ) : (
          <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: t.text2 }}>
            <Spinner size={12} />
            Reading their permission sets and logins…
          </span>
        )}
      </div>
    )
  ) : (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, fontSize: 13, color: t.text2, borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>{users?.length ? 'Pick someone to see their access and logins.' : ''}</div>
  );

  return (
    <PageShell visible={visible} title="Users" org={org} right={right} inset={viewing && viewBeside ? PANEL_WIDTH : 0}>
      <span ref={shell} hidden />
      <div ref={pageRef} style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 12, padding: '0 18px 14px' }}>
        {(wide || !detailOnly || !pickedId) && listPane}
        {(wide || (detailOnly && pickedId)) && <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{detailPane}</div>}
      </div>
      {viewing && (
        <RecordViewer
          org={org}
          start={viewing}
          overlay={!viewBeside}
          onClose={() => setViewing(null)}
          onSaved={() => {
            forgetOtherLists();
            loadList(true);
            if (pickedId) loadDetail(pickedId, true);
            loadCounts();
          }}
        />
      )}
    </PageShell>
  );
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

function Avatar({ name, size, dim }: { name: string; size: number; dim?: boolean }) {
  const { t } = useUi();
  return (
    <span aria-hidden style={{ flex: '0 0 auto', width: size, height: size, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: dim ? t.codeBg : t.chipBg, color: dim ? t.text2 : t.accentText, fontSize: Math.round(size * 0.38), fontWeight: 700, letterSpacing: '0.02em' }}>
      {initials(name)}
    </span>
  );
}

/** Badges inside a one-line name, so rows with one are as tall as rows without. */
const ROW_BADGE: CSSProperties = { height: 17, padding: '0 6px', fontSize: 11 };

function StateBadge({ u, style }: { u: { active: boolean; frozen: boolean | null; locked: boolean | null }; style?: CSSProperties }) {
  const state = userState(u);
  if (state === 'active') return null;
  if (state === 'frozen')
    return (
      <Badge tone="slate" title="Frozen: they can’t log in until they’re unfrozen." style={style}>
        <Snowflake size={11} strokeWidth={2.4} aria-hidden />
        {STATE_LABEL.frozen}
      </Badge>
    );
  if (state === 'locked')
    return (
      <Badge tone="red" title="Locked out after too many failed logins." style={style}>
        {STATE_LABEL.locked}
      </Badge>
    );
  return (
    <Badge tone="gray" style={style}>
      {STATE_LABEL.inactive}
    </Badge>
  );
}

function TypeBadge({ u, style }: { u: { username: string; type: string | null }; style?: CSSProperties }) {
  const label = kindLabel(u);
  if (!label) return null;
  return (
    <Badge tone="gray" title={label === 'System' ? 'A user Salesforce runs itself' : `User type: ${u.type}`} style={style}>
      {label}
    </Badge>
  );
}

function UserItem({ u, current, onClick, onBrowser }: { u: UserRow; current: boolean; onClick: () => void; /** Opens their record in Salesforce, as the button beside an id in Query does. */ onBrowser: () => void }) {
  const { t, selBg } = useUi();
  return (
    <div
      role="option"
      tabIndex={0}
      aria-selected={current}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onClick();
      }}
      className="od-row od-userrow"
      title={[u.profile, u.role].filter(Boolean).join(' · ') || undefined}
      style={{ width: '100%', boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderBottom: `1px solid ${t.divider}`, background: current ? selBg : 'transparent', boxShadow: current ? `inset 2px 0 0 ${t.accent}` : undefined, color: t.text, cursor: 'pointer' }}
    >
      <Avatar name={u.name} size={30} dim={!u.active} />
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, height: 17 }}>
          <strong style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: u.active ? t.text : t.text2 }}>{u.name}</strong>
          <StateBadge u={u} style={ROW_BADGE} />
          <TypeBadge u={u} style={ROW_BADGE} />
        </span>
        <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.username}</span>
      </span>
      <button
        type="button"
        tabIndex={-1}
        className="od-userrow-open"
        onClick={(e) => {
          e.stopPropagation();
          onBrowser();
        }}
        aria-label={`Open ${u.name} in Salesforce`}
        title="Open in Salesforce"
        style={{ flex: '0 0 auto', width: 24, height: 24, margin: '0 -4px', padding: 0, alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: 6, background: 'transparent', color: t.text2 }}
      >
        <ExternalLink size={13} strokeWidth={2} aria-hidden />
      </button>
      <span title={u.lastLogin ? `Last login ${when(u.lastLogin)}` : 'Never logged in'} style={{ flex: '0 0 auto', fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap' }}>
        {lastLoginText(u.lastLogin)}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One user
// ---------------------------------------------------------------------------

type Dialog = { kind: 'assign' } | { kind: 'remove'; a: Assignment } | { kind: 'login'; change: 'freeze' | 'unfreeze' | 'unlock' } | { kind: 'reset' } | null;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap' }}>{label}</span>
      <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{children || <span style={{ fontWeight: 400, color: t.text2 }}>None</span>}</span>
    </div>
  );
}

function UserPanel({ org, d, loading, onBack, tab, onTab, reload, onEdit }: { org: Org; d: UserDetail; loading: boolean; onBack: (() => void) | null; tab: Tab; onTab: (t: Tab) => void; reload: () => void; /** Opens every field of the user in the record panel, to edit. */ onEdit: () => void }) {
  const { act } = useStore();
  const { t } = useUi();
  const copy = useCopy();
  const u = d.user;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [opening, setOpening] = useState(false);
  const [filter, setFilter] = useState('');
  const frozen = d.login?.frozen ?? null;
  const locked = d.login?.locked ?? null;
  const can = allowed(u, frozen, org);
  const self = isSelf(u.username, org);
  const assigned = d.permsets ?? [];
  const shownSets = filterAssignments(assigned, filter);
  const loginCount = d.logins?.length ?? 0;

  const open = async (page: 'setup' | 'loginAs', priv: boolean) => {
    setOpening(true);
    try {
      await act.tool(org, usersCmd.open(org.target, u.id, page, priv), (b, target) => b.userOpen(target, u.id, page, priv));
      act.toast(page === 'loginAs' ? `Logging in as ${u.name} in your browser` : `Opening ${u.name} in Setup`);
    } catch (e) {
      act.toast(`Couldn’t open Salesforce: ${errorText(e)}`, 'error');
    } finally {
      setOpening(false);
    }
  };

  const openRecord = () => openInSalesforce(act, org, u.id, u.name);
  const freezeOrUnfreeze = frozen ? 'unfreeze' : 'freeze';
  const loginTitle = can.loginAs ?? `Open Salesforce as ${u.name}. Your org has to let admins log in as any user, and Salesforce may ask you to verify it’s you first.`;

  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px', borderBottom: `1px solid ${t.divider}` }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          {onBack && (
            <IconButton label="Back to users" onClick={onBack} style={{ flex: '0 0 auto', width: 28, height: 28, marginLeft: -6, marginTop: 6 }}>
              <ArrowLeft size={15} strokeWidth={2} />
            </IconButton>
          )}
          <Avatar name={u.name} size={40} dim={!u.active} />
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, overflowWrap: 'anywhere' }}>{u.name}</h2>
              <IconButton label={`Open ${u.name} in Salesforce`} title="Open in Salesforce" onClick={openRecord} style={{ width: 24, height: 24, margin: '-2px 0 -2px -4px' }}>
                <ExternalLink size={14} strokeWidth={2} aria-hidden />
              </IconButton>
              <StateBadge u={{ active: u.active, frozen, locked }} />
              <TypeBadge u={u} />
              {self && <Badge tone="green">You</Badge>}
              {loading && <Spinner size={12} />}
            </div>
            <div style={{ marginTop: 3, fontSize: 12.5, color: t.text2, overflowWrap: 'anywhere' }}>
              {u.username}
              {u.email && u.email !== u.username && <> · {u.email}</>}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <SecondaryButton onClick={onEdit} title="See and change every field of this user, as when you open a record in Query" style={{ height: 30 }}>
              <Pencil size={14} strokeWidth={2} aria-hidden />
              Edit
            </SecondaryButton>
            <SecondaryButton onClick={() => open('loginAs', false)} disabled={!!can.loginAs || opening} title={loginTitle} style={{ height: 30 }}>
              {opening ? <Spinner size={13} /> : <LogIn size={14} strokeWidth={2} aria-hidden />}
              Log in as
            </SecondaryButton>
            <SecondaryButton onClick={() => setDialog({ kind: 'reset' })} disabled={!!can.reset} title={can.reset ?? 'Email them a link to choose a new password'} style={{ height: 30 }}>
              <KeyRound size={14} strokeWidth={2} aria-hidden />
              Reset password
            </SecondaryButton>
            {locked && (
              <SecondaryButton onClick={() => setDialog({ kind: 'login', change: 'unlock' })} disabled={self} title="They were locked out after too many failed logins" style={{ height: 30 }}>
                <LockOpen size={14} strokeWidth={2} aria-hidden />
                Unlock
              </SecondaryButton>
            )}
            <SecondaryButton onClick={() => setDialog({ kind: 'login', change: freezeOrUnfreeze })} disabled={!!can.freeze || !d.login} title={can.freeze ?? (!d.login ? 'sfDesk couldn’t read their login settings.' : frozen ? 'Let them log in again' : 'Stop them logging in, without deactivating them')} style={{ height: 30 }}>
              {frozen ? <Sun size={14} strokeWidth={2} aria-hidden /> : <Snowflake size={14} strokeWidth={2} aria-hidden />}
              {frozen ? 'Unfreeze' : 'Freeze'}
            </SecondaryButton>
            <MenuButton
              Icon={Ellipsis}
              label="More"
              iconOnly
              items={[
                { label: 'Log in as, in a private window', onPick: () => open('loginAs', true), disabled: !!can.loginAs },
                { label: 'Open in Setup', onPick: () => open('setup', false) },
                { label: 'Copy user ID', onPick: () => copy(u.id, 'the user ID') },
                { label: 'Copy username', onPick: () => copy(u.username, 'the username') },
                ...(u.email ? [{ label: 'Copy email', onPick: () => copy(u.email as string, 'the email') }] : []),
              ]}
            />
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '10px 16px' }}>
          <Fact label="Profile">{u.profile}</Fact>
          <Fact label="Role">{u.role}</Fact>
          <Fact label="User license">{u.license}</Fact>
          <Fact label="Last login">
            <span title={u.lastLogin ? when(u.lastLogin) : undefined}>{lastLoginText(u.lastLogin)}</span>
          </Fact>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '10px 16px' }}>
        <Tabs
          label="About this user"
          value={tab}
          onChange={onTab}
          items={[
            { key: 'permsets', label: 'Permission sets', count: d.permsets ? assigned.length : undefined },
            { key: 'logins', label: 'Logins', count: d.logins ? loginCount : undefined },
            { key: 'details', label: 'Details' },
          ]}
        />
        <span style={{ flex: 1 }} />
        {tab === 'permsets' && assigned.length > 8 && <SearchField value={filter} onChange={setFilter} placeholder="Search permission sets" width={200} />}
        {tab === 'permsets' && (
          <PrimaryButton onClick={() => setDialog({ kind: 'assign' })} disabled={!d.permsets} style={{ height: 30 }}>
            <Plus size={15} strokeWidth={2.4} aria-hidden />
            Assign
          </PrimaryButton>
        )}
        {tab === 'details' && (
          <PrimaryButton onClick={onEdit} title="See and change every field of this user, as when you open a record in Query" style={{ height: 30 }}>
            <Pencil size={14} strokeWidth={2.2} aria-hidden />
            Edit fields
          </PrimaryButton>
        )}
      </div>

      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', borderTop: `1px solid ${t.divider}` }}>
        {tab === 'permsets' &&
          (d.errors.permsets ? (
            <div style={{ padding: 12 }}>
              <ErrorAlert>{friendlyError(d.errors.permsets.message)}</ErrorAlert>
            </div>
          ) : !assigned.length ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
              No permission sets or groups. What they can do comes from their profile{u.profile ? `, ${u.profile}` : ''}.
            </div>
          ) : !shownSets.length ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, color: t.text2 }}>None match.</div>
          ) : (
            <PermsetTable items={shownSets} onRemove={(a) => setDialog({ kind: 'remove', a })} />
          ))}
        {tab === 'logins' &&
          (d.errors.logins ? (
            <div style={{ padding: 12 }}>
              <ErrorAlert>{friendlyError(d.errors.logins.message)}</ErrorAlert>
            </div>
          ) : !d.logins?.length ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, color: t.text2 }}>No logins in the last six months.</div>
          ) : (
            <LoginTable items={d.logins} />
          ))}
        {tab === 'details' && <Details d={d} onBrowser={openRecord} />}
      </div>

      {dialog?.kind === 'assign' && <AssignDialog org={org} d={d} onClose={() => setDialog(null)} onChanged={reload} />}
      {dialog?.kind === 'remove' && (
        <ActionDialog
          org={org}
          title={`Remove ${dialog.a.label}?`}
          action="Remove"
          busyLabel="Removing…"
          danger
          line={usersCmd.remove(org.target, restBase(org.target), [dialog.a.id])}
          consequence="Removing it changes what they can do there straight away."
          onClose={() => setDialog(null)}
          run={async (confirmed) => {
            const id = dialog.a.id;
            const r = await act.tool(org, usersCmd.remove(org.target, restBase(org.target), [id]), (b, target) => b.permsetsRemove(target, [id], confirmed));
            const out = batchOutcome(r.result);
            if (out.failed.length) throw new Error(friendlyError(out.failed[0].message));
            act.toast(`Removed ${dialog.a.label} from ${u.name}`);
            reload();
            return null;
          }}
        >
          {u.name} loses what {dialog.a.group ? 'this permission set group' : 'this permission set'} gives them, unless their profile or another permission set gives it too. You can assign it again at any time.
        </ActionDialog>
      )}
      {dialog?.kind === 'login' && <LoginDialog org={org} name={u.name} id={u.id} change={dialog.change} onClose={() => setDialog(null)} onDone={reload} />}
      {dialog?.kind === 'reset' && (
        <ActionDialog
          org={org}
          title={`Reset ${u.name}’s password?`}
          doneTitle="Password reset"
          action="Reset password"
          busyLabel="Resetting…"
          line={usersCmd.reset(org.target, restBase(org.target), u.id)}
          consequence="A real person gets the email and has to set a new password."
          onClose={() => setDialog(null)}
          run={async (confirmed) => {
            const r = await act.tool(org, usersCmd.reset(org.target, restBase(org.target), u.id), (b, target) => b.userPasswordReset(target, u.id, confirmed));
            reload();
            const password = (r.result as { password?: unknown } | null)?.password;
            return <ResetDone name={u.name} email={u.email} password={typeof password === 'string' ? password : null} />;
          }}
        >
          Salesforce emails {u.email ? <strong>{u.email}</strong> : 'them'} a link to choose a new password, as Reset Password in Setup does. Their current password stops working{locked ? ', and they’re no longer locked out' : ''}.
        </ActionDialog>
      )}
    </div>
  );
}

function PermsetTable({ items, onRemove }: { items: Assignment[]; onRemove: (a: Assignment) => void }) {
  const { t } = useUi();
  return (
    <table style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 12.5 }}>
      <thead>
        <tr style={{ position: 'sticky', top: 0, zIndex: 1, background: t.dlgFootSticky }}>
          {['Name', 'Assigned', ''].map((h, i) => (
            <th key={i} scope="col" style={{ padding: '7px 10px', paddingLeft: i === 0 ? 16 : 10, borderBottom: `1px solid ${t.divider}`, textAlign: 'left', fontSize: 11.5, fontWeight: 600, color: t.text2, whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.04em', width: i === 0 ? undefined : i === 1 ? 120 : 44 }}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((a) => (
          <tr key={a.id} className="od-row" style={{ borderBottom: `1px solid ${t.divider}` }}>
            <td style={{ padding: '8px 10px 8px 16px', minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, height: 17 }}>
                <strong style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.label}</strong>
                {a.group && (
                  <Badge tone="slate" title="A permission set group: several permission sets given together." style={ROW_BADGE}>
                    Group
                  </Badge>
                )}
              </div>
              <div style={{ marginTop: 2, fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={a.description ?? undefined}>
                <span style={{ fontFamily: t.mono, fontSize: 11.5 }}>{a.name}</span>
                {a.description && <> · {a.description}</>}
              </div>
            </td>
            <td style={{ padding: '8px 10px', color: t.text2, whiteSpace: 'nowrap', verticalAlign: 'top', paddingTop: 10 }} title={a.since ? when(a.since) : undefined}>
              {day(a.since)}
            </td>
            <td style={{ padding: '6px 10px', verticalAlign: 'top' }}>
              <IconButton label={`Remove ${a.label}`} onClick={() => onRemove(a)} style={{ width: 26, height: 26 }}>
                <X size={14} strokeWidth={2.2} />
              </IconButton>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LoginTable({ items }: { items: NonNullable<UserDetail['logins']> }) {
  const { t } = useUi();
  const cell = { padding: '8px 10px', whiteSpace: 'nowrap' as const, verticalAlign: 'top' as const };
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
      <thead>
        <tr style={{ position: 'sticky', top: 0, zIndex: 1, background: t.dlgFootSticky }}>
          {['Time', 'Result', 'Application', 'Browser', 'IP address'].map((h, i) => (
            <th key={h} scope="col" style={{ padding: '7px 10px', paddingLeft: i === 0 ? 16 : 10, borderBottom: `1px solid ${t.divider}`, textAlign: 'left', fontSize: 11.5, fontWeight: 600, color: t.text2, whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((l, i) => (
          <tr key={i} style={{ borderBottom: `1px solid ${t.divider}` }}>
            <td style={{ ...cell, paddingLeft: 16 }}>{when(l.time)}</td>
            <td style={cell}>
              <Badge tone={loginOk(l.status) ? 'green' : 'red'}>{l.status ?? 'Unknown'}</Badge>
            </td>
            <td style={cell}>
              {l.application ?? ''}
              {l.type && <div style={{ fontSize: 11.5, color: t.text2 }}>{l.type}</div>}
            </td>
            <td style={cell}>
              {[l.browser, l.platform].filter((x) => x && x !== 'Unknown').join(' · ') || <span style={{ color: t.text2 }}>Unknown</span>}
            </td>
            <td style={{ ...cell, fontFamily: t.mono, fontSize: 12 }}>{l.ip ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Details({ d, onBrowser }: { d: UserDetail; onBrowser: () => void }) {
  const { t } = useUi();
  const copy = useCopy();
  const u = d.user;
  const rows: [string, ReactNode][] = [
    ['Username', u.username],
    ['Email', u.email],
    ['Alias', u.alias],
    ['Title', u.title],
    ['Department', u.department],
    ['Manager', u.manager],
    ['Profile', u.profile],
    ['Role', u.role],
    ['User license', u.license],
    ['User type', u.type],
    ['Federation ID', u.federationId],
    ['Time zone', u.timeZone],
    ['Locale', u.locale],
    ['Language', u.language],
    ['Created', when(u.created)],
    ['Last login', u.lastLogin ? when(u.lastLogin) : 'Never'],
    ['Password changed', u.passwordChanged ? when(u.passwordChanged) : null],
    [
      'User ID',
      <span key="id" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <button type="button" onClick={() => copy(u.id, 'the user ID')} title="Copy" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: 0, border: 0, background: 'transparent', color: t.text, fontFamily: t.mono, fontSize: 12.5 }}>
          {u.id}
          <Copy size={11} strokeWidth={2} aria-hidden style={{ color: t.text2 }} />
        </button>
        <IconButton label={`Open ${u.name} in Salesforce`} title="Open in Salesforce" onClick={onBrowser} style={{ width: 22, height: 22, margin: '-3px 0' }}>
          <ExternalLink size={12} strokeWidth={2} aria-hidden />
        </IconButton>
      </span>,
    ],
  ];
  return (
    <dl style={{ margin: 0, padding: '12px 16px', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '10px 24px' }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <dt style={{ fontSize: 12, color: t.text2 }}>{k}</dt>
          <dd style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{v || <span style={{ color: t.text2 }}>None</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function DialogTitle({ id, title, sub, onClose }: { id: string; title: string; sub?: ReactNode; onClose: () => void }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 24px 14px' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 id={id} style={{ margin: 0, fontSize: 17, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {title}
        </h2>
        {sub && <div style={{ marginTop: 4, fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>{sub}</div>}
      </div>
      <CloseButton onClick={onClose} />
    </div>
  );
}

/** An error to show: sign-in problems as they are, so Sign in again appears, the rest in plain words. */
const shownError = (e: unknown) => (needsSignIn(e) ? e : friendlyError(errorText(e)));

/** Runs a change once the org's production check passes: asks on production, then remembers the answer for the session. */
function useGuarded(org: Org) {
  const [prod, setProd] = useState<ProductionOrg | null>(() => confirmedOrgs.get(org.username) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async <T,>(call: (confirmed: string | null) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> => {
    setBusy(true);
    setError(null);
    try {
      const value = await call(prod?.confirm ?? null);
      if (prod) confirmedOrgs.set(org.username, prod);
      return { ok: true, value };
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) setProd(e.production);
      else setError(e);
      return { ok: false };
    } finally {
      setBusy(false);
    }
  };
  return { prod, busy, error, setError, run };
}

function ProdNote({ org, prod, consequence }: { org: Org; prod: ProductionOrg; consequence: string }) {
  const details = [prod.edition, prod.orgId && `org ID ${prod.orgId}`].filter(Boolean).join(', ');
  return (
    <Note>
      {prod.orgId ? (
        <>
          <strong>{org.name} is a production org.</strong> Salesforce reports it as {prod.orgName ?? 'this org'}
          {details ? ` (${details})` : ''}. {consequence}
        </>
      ) : (
        <>
          <strong>sfDesk couldn’t check what kind of org {org.name} is,</strong> so it treats it as production. {consequence}
        </>
      )}
    </Note>
  );
}

/**
 * Asks before a change, runs it, and closes. When `run` returns something to
 * show (a temporary password), the dialog shows that instead of closing.
 */
function ActionDialog({
  org,
  title,
  doneTitle = 'Done',
  action,
  busyLabel,
  danger,
  line,
  consequence,
  children,
  onClose,
  run,
}: {
  org: Org;
  title: string;
  /** The title once `run` has something to show. */
  doneTitle?: string;
  action: string;
  busyLabel: string;
  danger?: boolean;
  line: string;
  consequence: string;
  children: ReactNode;
  onClose: () => void;
  run: (confirmed: string | null) => Promise<ReactNode | null>;
}) {
  const { s } = useStore();
  const g = useGuarded(org);
  const [after, setAfter] = useState<ReactNode | null>(null);
  const go = async () => {
    const r = await g.run(run);
    if (!r.ok) return;
    if (r.value) setAfter(r.value);
    else onClose();
  };
  if (after) {
    return (
      <Modal onClose={onClose} labelledBy="od-user-done" width={500}>
        <DialogTitle id="od-user-done" title={doneTitle} onClose={onClose} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>{after}</div>
        <Footer>
          <PrimaryButton onClick={onClose}>Done</PrimaryButton>
        </Footer>
      </Modal>
    );
  }
  return (
    <Modal onClose={onClose} labelledBy="od-user-action" width={500}>
      <DialogTitle id="od-user-action" title={title} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        <span>{children}</span>
        {g.prod && <ProdNote org={org} prod={g.prod} consequence={consequence} />}
        {s.settings.showCommands && <CmdLine>{line}</CmdLine>}
        {g.error !== null && <RunError error={shownError(g.error)} org={org} />}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose} disabled={g.busy}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger={danger || !!g.prod} onClick={go} disabled={g.busy}>
          {g.busy && <Spinner size={12} color="#ffffff" />}
          {g.busy ? busyLabel : g.prod ? `${action} on production` : action}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function ResetDone({ name, email, password }: { name: string; email: string | null; password: string | null }) {
  const { t } = useUi();
  const copy = useCopy();
  return (
    <>
      <span>
        {name}’s password is reset. Salesforce emailed {email ? <strong>{email}</strong> : 'them'} a link to choose a new one.
      </span>
      {password && (
        <>
          <span>If the email doesn’t arrive, they can log in once with this temporary password and choose a new one. sfDesk doesn’t keep it.</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: t.fieldRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
            <code style={{ flex: 1, fontFamily: t.mono, fontSize: 14, letterSpacing: '0.04em', userSelect: 'all', WebkitUserSelect: 'all' }}>{password}</code>
            <SecondaryButton onClick={() => copy(password, 'the temporary password')} style={{ height: 28, fontSize: 12.5 }}>
              <Copy size={13} strokeWidth={2} aria-hidden />
              Copy
            </SecondaryButton>
          </div>
        </>
      )}
    </>
  );
}

function LoginDialog({ org, name, id, change, onClose, onDone }: { org: Org; name: string; id: string; change: 'freeze' | 'unfreeze' | 'unlock'; onClose: () => void; onDone: () => void }) {
  const { act } = useStore();
  const line = usersCmd.login(org.target, change);
  const text = {
    freeze: {
      title: `Freeze ${name}?`,
      action: 'Freeze',
      busy: 'Freezing…',
      done: `Froze ${name}`,
      body: `${name} can’t log in until you unfreeze them. Nothing else changes: their records, permissions and license stay as they are. Freeze someone before you deactivate them, or when their account may be at risk.`,
    },
    unfreeze: { title: `Unfreeze ${name}?`, action: 'Unfreeze', busy: 'Unfreezing…', done: `Unfroze ${name}`, body: `${name} can log in again with their password.` },
    unlock: { title: `Unlock ${name}?`, action: 'Unlock', busy: 'Unlocking…', done: `Unlocked ${name}`, body: `${name} was locked out after too many failed logins. Unlocking lets them try again with their password. If they’ve forgotten it, reset it instead.` },
  }[change];
  return (
    <ActionDialog
      org={org}
      title={text.title}
      action={text.action}
      busyLabel={text.busy}
      danger={change === 'freeze'}
      line={line}
      consequence={change === 'freeze' ? 'They can’t work there until you unfreeze them.' : 'This changes who can log in there.'}
      onClose={onClose}
      run={async (confirmed) => {
        await act.tool(org, line, (b, target) => b.userLoginSet(target, id, change, confirmed));
        act.toast(text.done);
        onDone();
        return null;
      }}
    >
      {text.body}
    </ActionDialog>
  );
}

/** The org's permission sets and groups, read once a session per connection. */
const grantableCache = new Map<string, { items: Grantable[]; groupsError: string | null }>();

function AssignDialog({ org, d, onClose, onChanged }: { org: Org; d: UserDetail; onClose: () => void; onChanged: () => void }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const u = d.user;
  const [loaded, setLoaded] = useState(() => grantableCache.get(org.username) ?? null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<GrantKind>('all');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<{ label: string; message: string }[]>([]);
  const [given, setGiven] = useState<string[]>([]);
  const g = useGuarded(org);

  useEffect(() => {
    if (loaded) return;
    let live = true;
    act
      .tool(org, usersCmd.permsets(org.target), (b, target) => b.permsetsList(target), true)
      .then((r) => {
        const v = normalizeGrantable(r.result);
        grantableCache.set(org.username, v);
        if (live) setLoaded(v);
      })
      .catch((e) => live && setLoadError(e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = useMemo(() => (loaded ? available(loaded.items, d.permsets ?? []).filter((x) => !given.some((id) => sameId(id, x.id))) : []), [loaded, d.permsets, given]);
  const shown = filterGrantable(open, search, kind);
  const sets = open.filter((x) => !x.group).length;
  const groups = open.length - sets;
  const picked = open.filter((x) => chosen.has(x.id));
  const toggle = (id: string) =>
    setChosen((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const line = usersCmd.assign(org.target, restBase(org.target));

  const go = async () => {
    if (!picked.length) return;
    const ids = picked.map((x) => x.id);
    const r = await g.run((confirmed) => act.tool(org, line, (b, target) => b.permsetsAssign(target, u.id, ids, confirmed)));
    if (!r.ok) return;
    const out = batchOutcome(r.value.result);
    const label = (id: string) => picked.find((x) => sameId(x.id, id))?.label ?? id;
    if (out.done.length) {
      act.toast(`Assigned ${out.done.length === 1 ? label(out.done[0]) : plural(out.done.length, 'permission set', 'permission sets')} to ${u.name}`);
      onChanged();
    }
    if (!out.failed.length) {
      onClose();
      return;
    }
    setGiven((p) => [...p, ...out.done]);
    setChosen(new Set(out.failed.map((f) => f.id)));
    setFailed(out.failed.map((f) => ({ label: label(f.id), message: friendlyError(f.message) })));
  };

  return (
    <Modal onClose={onClose} labelledBy="od-assign-title" width={600}>
      <DialogTitle
        id="od-assign-title"
        title="Assign permission sets"
        sub={
          <>
            To <strong style={{ color: t.text }}>{u.name}</strong> ({u.username}) in {org.name}
          </>
        }
        onClose={onClose}
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <SearchField value={search} onChange={setSearch} placeholder="Search by name or description" width="100%" />
          <Tabs
            label="Show"
            value={kind}
            onChange={setKind}
            items={[
              { key: 'all', label: 'All', count: open.length },
              { key: 'sets', label: 'Permission sets', count: sets },
              { key: 'groups', label: 'Groups', count: groups },
            ]}
          />
        </div>
        <div role="group" aria-label="Permission sets and groups" style={{ height: 330, overflow: 'auto', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius }}>
          {loadError !== null ? (
            <div style={{ padding: 10 }}>
              <RunError error={loadError} org={org} />
            </div>
          ) : !loaded ? (
            <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
              <Spinner size={12} />
              Reading {org.name}’s permission sets and groups…
            </span>
          ) : !shown.length ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', color: t.text2 }}>{open.length ? 'None match.' : `${u.name} has every permission set and group already.`}</div>
          ) : (
            shown.map((x) => <GrantRow key={x.id} g={x} on={chosen.has(x.id)} onToggle={() => toggle(x.id)} />)
          )}
        </div>
        {loaded?.groupsError && <Note>sfDesk couldn’t read the permission set groups, so only permission sets are listed: {loaded.groupsError}</Note>}
        {failed.length > 0 && (
          <ErrorAlert>
            {failed.length === 1 ? `Couldn’t assign ${failed[0].label}: ${failed[0].message}` : `Couldn’t assign ${failed.length}:`}
            {failed.length > 1 && (
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {failed.map((f) => (
                  <li key={f.label}>
                    <strong>{f.label}</strong>: {f.message}
                  </li>
                ))}
              </ul>
            )}
          </ErrorAlert>
        )}
        {g.prod && <ProdNote org={org} prod={g.prod} consequence="Assigning changes what they can do there straight away." />}
        {s.settings.showCommands && <CmdLine>{line}</CmdLine>}
        {g.error !== null && <RunError error={shownError(g.error)} org={org} />}
      </div>
      <Footer>
        <span style={{ flex: 1, alignSelf: 'center', fontSize: 12.5, color: t.text2 }}>{picked.length ? `${plural(picked.length, 'chosen', 'chosen')}` : ''}</span>
        <SecondaryButton onClick={onClose} disabled={g.busy}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger={!!g.prod} onClick={go} disabled={g.busy || !picked.length}>
          {g.busy ? <Spinner size={12} color="#ffffff" /> : <Check size={14} strokeWidth={2.4} aria-hidden />}
          {g.busy ? 'Assigning…' : `Assign${picked.length ? ` ${picked.length}` : ''}${g.prod ? ' on production' : ''}`}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function GrantRow({ g, on, onToggle }: { g: Grantable; on: boolean; onToggle: () => void }) {
  const { t, selBg } = useUi();
  const id = `od-grant-${g.id}`;
  const stale = g.group && g.status && g.status !== 'Updated';
  return (
    <label htmlFor={id} className="od-row" style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 12px', borderBottom: `1px solid ${t.divider}`, background: on ? selBg : 'transparent', cursor: 'pointer' }}>
      <input id={id} type="checkbox" checked={on} onChange={onToggle} style={{ flex: '0 0 auto', margin: '2px 0 0', width: 15, height: 15, accentColor: t.accent }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, height: 17 }}>
          <strong style={{ fontSize: 13, fontWeight: 600 }}>{g.label}</strong>
          {g.group && (
            <Badge tone="slate" style={ROW_BADGE}>
              Group
            </Badge>
          )}
          {stale && (
            <Badge tone="amber" title="Salesforce hasn’t finished working out what this group gives. It may still be updating." style={ROW_BADGE}>
              {g.status}
            </Badge>
          )}
        </span>
        <span style={{ display: 'block', marginTop: 2, fontSize: 12, color: t.text2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={g.description ?? undefined}>
          <span style={{ fontFamily: t.mono, fontSize: 11.5 }}>{g.name}</span>
          {g.description && <> · {g.description}</>}
        </span>
      </span>
    </label>
  );
}
