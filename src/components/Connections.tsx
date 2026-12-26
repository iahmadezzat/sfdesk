import { ChevronDown, ChevronUp, CloudUpload, Ellipsis, ExternalLink, FlaskConical, Plus, RefreshCw, Search, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { CATS, DEFAULT_SORT, FILTERS, FIRST_DIR, KINDS, matches, nameList, plural, relTime, sortOrgs, type Sort, type SortKey } from '../lib/orgs';
import { groupFamilies, OTHERS_KEY } from '../lib/families';
import { menuOrigin } from '../lib/menu';
import type { GroupBy, Org } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { devHubs, liveStatus, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Chip, IconButton, KindAvatar, PrimaryButton, SecondaryButton, Spinner, StatusPill, srOnly } from './ui';
import { ConnectionMenu } from './ConnectionMenu';
import { Select } from './Panels';
import { ClearSearch, MenuButton, useHeaderPad, useTypeToSearch } from './Page';
import { useImportPicker } from './Transfer';
import { PoolsButton } from './Pools';
import { usePools } from '../state/pools';

const GRID = '28px minmax(210px, 2.4fr) minmax(120px, 1.1fr) minmax(150px, 184px) minmax(90px, 0.8fr) 72px';

export function useVisibleOrgs(): Org[] {
  const { s } = useStore();
  const { only } = usePools();
  const q = s.query.trim().toLowerCase();
  return s.orgs.filter((o) => {
    if (only && !only.includes(o.username)) return false;
    if (q && !`${o.alias ?? ''} ${o.username}`.toLowerCase().includes(q)) return false;
    return matches(o, s.filter);
  });
}

export function Header() {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername);
  const pad = useHeaderPad(12);
  const [picker, pickFile] = useImportPicker();
  const searchBox = useRef<HTMLInputElement | null>(null);
  // Also while the list loads: the search applies once it's there.
  useTypeToSearch(!s.loaded || s.orgs.length > 0, searchBox);
  const summary = !s.loaded
    ? 'Loading connections…'
    : !s.orgs.length
      ? 'No connections yet'
      : `${plural(s.orgs.length, 'connection', 'connections')} · ${active ? `Active: ${active.name}` : 'No active connection'}`;

  return (
    // One line across the details panel too, so its buttons stay put when panels open and close.
    <div data-tauri-drag-region className="od-toolbar" style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 10, padding: pad }}>
      <div data-tauri-drag-region style={{ flex: '1 1 auto', minWidth: 0 }}>
        <h1 style={{ margin: 0, fontSize: t.h1, lineHeight: 1.2, fontWeight: Number(t.h1w), letterSpacing: '-0.01em', whiteSpace: 'nowrap' }}>Connections</h1>
        <p title={summary} style={{ margin: '3px 0 0', fontSize: 12.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {summary}
        </p>
      </div>
      <label
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: 32,
          padding: '0 6px 0 12px',
          flex: '0 1 260px',
          minWidth: 140,
          boxSizing: 'border-box',
          borderRadius: t.searchRadius,
          background: t.fieldBg,
          border: t.fieldBorder,
          boxShadow: t.fieldUnderline,
          color: t.text2,
        }}
      >
        <Search size={14} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto' }} />
        <span style={srOnly}>Search connections</span>
        <input
          ref={searchBox}
          type="search"
          value={s.query}
          onChange={(e) => act.set({ query: e.target.value })}
          placeholder="Search alias or username"
          spellCheck={false}
          style={{ flex: 1, minWidth: 0, height: 28, padding: 0, border: 0, background: 'transparent', color: t.text, fontSize: 13, outline: 'none' }}
        />
        {s.query && (
          <ClearSearch
            onClear={() => {
              act.set({ query: '' });
              searchBox.current?.focus();
            }}
          />
        )}
      </label>
      <button
        type="button"
        onClick={() => act.refresh()}
        disabled={s.refreshing || !s.loaded}
        aria-label="Refresh status"
        {...refreshProps(mac, 'Refresh status', { what: 'Check all connections' })}
        style={{ flex: '0 0 auto', width: 32, height: 32, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: t.btnRadius, border: t.btnBorder, background: t.btnBg, boxShadow: t.btnShadow, color: t.text }}
      >
        {s.refreshing ? <Spinner size={14} /> : <RefreshCw size={15} strokeWidth={2} aria-hidden />}
      </button>
      {picker}
      <MenuButton
        iconOnly
        Icon={Ellipsis}
        label="Import and export"
        items={[
          { label: 'Import connections…', onPick: pickFile },
          { label: 'Export connections…', onPick: () => act.openExport(), disabled: !s.orgs.some((o) => o.status !== 'expired') },
        ]}
      />
      <PoolsButton />
      {devHubs(s.orgs).length > 0 && (
        <SecondaryButton className="od-tb-scratch" onClick={() => act.openScratch()} aria-label="New scratch org" title="New scratch org" style={{ flex: '0 0 auto', padding: '0 12px 0 10px' }}>
          <FlaskConical size={15} strokeWidth={2} aria-hidden />
          <span className="od-tb-text">New scratch org</span>
        </SecondaryButton>
      )}
      <PrimaryButton className="od-tb-add" onClick={() => act.openAdd()} aria-label="Add connection" title="Add connection" style={{ flex: '0 0 auto', padding: '0 14px 0 10px' }}>
        <Plus size={15} strokeWidth={2.4} aria-hidden />
        <span className="od-tb-text">Add connection</span>
      </PrimaryButton>
    </div>
  );
}

export function Filters() {
  const { s, act } = useStore();
  const { t, seg } = useUi();
  const pools = usePools();
  const only = pools.only;
  // Tabs with nothing in them are hidden; if the open one empties (say after a clean up), go back to All.
  const counts = Object.fromEntries(FILTERS.map((f) => [f.key, s.orgs.filter((o) => matches(o, f.key)).length]));
  const emptyOpen = s.filter !== 'all' && s.loaded && !counts[s.filter];
  useEffect(() => {
    if (emptyOpen) act.set({ filter: 'all' });
  }, [emptyOpen, act]);
  if (!s.orgs.length) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 14px', padding: '0 18px 12px' }}>
      <div role="group" aria-label="Show" style={{ display: 'flex', flexWrap: 'wrap', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
        {only && (
          // From the expiry reminder's Show. Any other choice shows everything again.
          <button type="button" aria-pressed style={{ height: 28, padding: '0 10px', display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(true) }}>
            Expiring soon
            <span style={{ fontSize: 11.5, opacity: 0.8 }}>{s.orgs.filter((o) => only.includes(o.username)).length}</span>
          </button>
        )}
        {FILTERS.filter((f) => f.key === 'all' || counts[f.key] > 0).map((f) => {
          const on = !only && s.filter === f.key;
          const count = counts[f.key];
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => {
                if (only) pools.act.showAll();
                act.set({ filter: f.key });
              }}
              aria-pressed={on}
              style={{ height: 28, padding: '0 10px', display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(on) }}
            >
              {f.label}
              <span style={{ fontSize: 11.5, opacity: 0.8 }}>{count}</span>
            </button>
          );
        })}
      </div>
      <span style={{ flex: 1 }} />
      <Select<GroupBy>
        plain
        label="Group connections"
        value={s.settings.groupBy}
        onChange={(groupBy) => act.updateSettings({ groupBy })}
        options={[
          { value: 'type', label: 'Group by type' },
          { value: 'org', label: 'Group by org' },
          { value: 'none', label: 'No groups' },
        ]}
      />
    </div>
  );
}

export function ExpiredBanner() {
  const { s, act } = useStore();
  const { t } = useUi();
  const expired = s.orgs.filter((o) => o.status === 'expired');
  const n = expired.length;
  if (!n || s.bannerHidden) return null;
  return (
    <div role="status" style={{ margin: '0 18px 10px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 10px', padding: '8px 8px 8px 12px', borderRadius: t.bannerRadius, background: t.bannerBg, border: t.bannerBorder, fontSize: 13 }}>
      <span aria-hidden style={{ display: 'inline-flex', color: t.bannerIcon }}>
        <TriangleAlert size={16} strokeWidth={2} />
      </span>
      <span style={{ flex: '1 1 260px' }}>
        {n === 1 ? `Scratch org ${expired[0].name} has expired.` : `${n} scratch orgs have expired: ${nameList(expired.map((o) => o.name))}.`} Clean up removes their leftover
        sign-ins from this computer.
      </span>
      <SecondaryButton onClick={() => act.cleanUp()} disabled={s.cleaning} style={{ height: 28, padding: '0 12px', fontSize: 12.5, fontWeight: 600 }}>
        {s.cleaning && <Spinner size={12} />}
        {s.cleaning ? 'Cleaning up…' : 'Clean up'}
      </SecondaryButton>
      <IconButton label="Dismiss" onClick={() => act.set({ bannerHidden: true })} style={{ width: 28, height: 28 }}>
        <X size={13} strokeWidth={2.2} aria-hidden />
      </IconButton>
    </div>
  );
}

/**
 * `child`: a sandbox or scratch org listed under its production org or Dev Hub.
 * `menuOn`: the username of the row whose right-click menu is open, if any.
 */
function Row({ o, child, menuOn, onMenu }: { o: Org; child?: boolean; menuOn?: string; onMenu: (o: Org, e: MouseEvent<HTMLDivElement>) => void }) {
  const { s, act } = useStore();
  const { t, mac, selBg, inspBg, inspRing } = useUi();
  const { members } = usePools();
  const sel = !!s.selected[o.username];
  const insp = s.inspect === o.username;
  const live = liveStatus(s, o);
  const inspect = () => act.set({ inspect: o.username, aliasDraft: null });
  return (
    // The whole row opens the details. The name stays a button for the keyboard,
    // and the checkbox and the row's own buttons keep their clicks.
    <div
      className="od-row"
      // While a row's menu is open, the pointer lights no other row.
      data-state={sel ? 'selected' : insp ? 'open' : menuOn === o.username ? 'menu' : menuOn ? 'idle' : undefined}
      onContextMenu={(e) => onMenu(o, e)}
      // Control-click is a right-click on macOS: it opens the menu and presses nothing.
      onClickCapture={(e) => {
        if (!mac || !e.ctrlKey) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('button, input, a, label')) inspect();
      }}
      style={{
        cursor: 'pointer',
        display: 'grid',
        gridTemplateColumns: GRID,
        alignItems: 'center',
        columnGap: 10,
        minHeight: 52,
        marginTop: 2,
        padding: '0 10px',
        borderRadius: t.rowRadius,
        background: sel ? selBg : insp ? inspBg : undefined,
        boxShadow: insp ? inspRing : 'none',
      }}
    >
      <label style={{ display: 'flex', alignItems: 'center', alignSelf: 'stretch', cursor: 'pointer' }}>
        <input type="checkbox" checked={sel} onChange={() => act.toggleSelect(o.username)} aria-label={`Select ${o.name}`} style={{ width: 15, height: 15, margin: 0, accentColor: t.accent }} />
      </label>
      <button type="button" data-row-name onClick={inspect} style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, padding: '6px 0', border: 0, background: 'transparent', color: t.text, textAlign: 'left' }}>
        {child && <span aria-hidden style={{ flex: '0 0 auto', alignSelf: 'flex-start', width: 9, height: 15, margin: '2px -2px 0 7px', borderLeft: `1.5px solid ${t.dashed}`, borderBottom: `1.5px solid ${t.dashed}`, borderBottomLeftRadius: 5 }} />}
        <KindAvatar kind={o.kind} />
        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.name}</span>
            {s.settings.activeUsername === o.username && <Chip solid>Active</Chip>}
            {o.isDefault && s.settings.showCommands && <Chip>CLI default</Chip>}
            {o.isDevHubDefault && <Chip>Dev Hub</Chip>}
            {s.settings.showPools && members.has(o.username) && <Chip>In pool</Chip>}
          </span>
          <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.username}</span>
        </span>
      </button>
      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <span style={{ fontSize: 13 }}>{KINDS[o.kind].label}</span>
        <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.sub}</span>
      </span>
      <span style={{ display: 'flex', minWidth: 0 }}>
        <StatusPill status={live.status} label={live.label} />
      </span>
      <span style={{ fontSize: 12.5, color: t.text2 }}>{relTime(o.lastUsedMs, Date.now())}</span>
      <span style={{ display: 'flex', gap: 2, justifyContent: 'flex-end' }}>
        <IconButton label={`Open ${o.name} in browser`} title="Open in browser" onClick={() => act.openOrg(o)} disabled={o.status === 'expired'}>
          <ExternalLink size={15} strokeWidth={1.9} aria-hidden />
        </IconButton>
        <IconButton label={`Details for ${o.name}`} title="Details" onClick={inspect}>
          <Ellipsis size={16} strokeWidth={2.4} aria-hidden />
        </IconButton>
      </span>
    </div>
  );
}

const SORT_KEY = 'sfdesk.sort';
const SORT_WORDS: Record<SortKey, { label: string; asc: string; desc: string }> = {
  name: { label: 'Name', asc: 'A to Z', desc: 'Z to A' },
  type: { label: 'Type', asc: 'Production first', desc: 'scratch orgs first' },
  status: { label: 'Status', asc: 'needs attention first', desc: 'connected first' },
  used: { label: 'Last used', asc: 'oldest first', desc: 'newest first' },
};

/** The chosen sort, remembered on this computer. */
function useSort(): [Sort, (key: SortKey) => void] {
  const [sort, setSort] = useState<Sort>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(SORT_KEY) ?? 'null') as Sort | null;
      if (v && v.key in SORT_WORDS && (v.dir === 'asc' || v.dir === 'desc')) return v;
    } catch {
      /* storage can be unavailable */
    }
    return DEFAULT_SORT;
  });
  const choose = (key: SortKey) => {
    const next: Sort = sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: FIRST_DIR[key] };
    setSort(next);
    try {
      localStorage.setItem(SORT_KEY, JSON.stringify(next));
    } catch {
      /* storage can be unavailable */
    }
  };
  return [sort, choose];
}

function SortHead({ k, sort, onSort }: { k: SortKey; sort: Sort; onSort: (k: SortKey) => void }) {
  const { t } = useUi();
  const on = sort.key === k;
  const w = SORT_WORDS[k];
  const Arrow = on && sort.dir === 'desc' ? ChevronDown : ChevronUp;
  return (
    <button
      type="button"
      className="od-act od-sort"
      data-on={on || undefined}
      onClick={() => onSort(k)}
      aria-label={on ? `${w.label}, sorted ${w[sort.dir]}. Change order` : `Sort by ${w.label.toLowerCase()}`}
      style={{
        justifySelf: 'start',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        height: 24,
        padding: '0 6px',
        margin: '0 -6px',
        border: 0,
        borderRadius: 6,
        background: 'transparent',
        color: on ? t.text : t.text2,
        fontSize: 12,
        fontWeight: on ? 600 : 500,
      }}
    >
      {w.label}
      <Arrow className="od-sort-i" size={13} strokeWidth={2.4} aria-hidden />
    </button>
  );
}

export function OrgTable() {
  const { s, act } = useStore();
  const { t } = useUi();
  const [picker, pickFile] = useImportPicker();
  const [sort, onSort] = useSort();
  const visible = sortOrgs(useVisibleOrgs(), sort);
  const allSelected = visible.length > 0 && visible.every((o) => s.selected[o.username]);
  // A right-click on a row opens the menu the sidebar's connections have, at the pointer.
  const [menu, setMenu] = useState<{ username: string; x: number; y: number } | null>(null);
  const menuOrg = menu ? visible.find((o) => o.username === menu.username) : undefined;
  /** The name button of the row the menu opened on, which gets the focus back. */
  const menuRow = useRef<HTMLButtonElement | null>(null);
  const closeMenu = useCallback((refocus: boolean) => {
    setMenu(null);
    if (refocus) menuRow.current?.focus();
  }, []);
  const openMenu = (o: Org, e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    act.set({ pop: null });
    menuRow.current = e.currentTarget.querySelector<HTMLButtonElement>('[data-row-name]');
    setMenu({ username: o.username, ...menuOrigin({ x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect()) });
  };
  // A row that's gone from the list takes its menu with it, and scrolling the list would
  // leave the menu behind.
  const menuGone = !!menu && !menuOrg;
  useEffect(() => {
    if (menuGone) setMenu(null);
  }, [menuGone]);
  const menuOpen = !!menuOrg;
  useEffect(() => {
    if (!menuOpen) return;
    const onScroll = () => setMenu(null);
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [menuOpen]);
  // Grouping by org can ask production orgs for their sandboxes, once a session.
  const byOrg = s.settings.groupBy === 'org';
  useEffect(() => {
    if (byOrg && s.loaded) act.findSandboxParents();
  }, [byOrg, s.loaded, s.orgs, act]);

  if (!s.loaded) {
    return <div style={{ padding: '56px 16px', textAlign: 'center', fontSize: 13.5, color: t.text2 }}>Loading your connections from the Salesforce CLI…</div>;
  }

  if (!s.orgs.length) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '72px 16px', textAlign: 'center' }}>
        <span aria-hidden style={{ width: 56, height: 56, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
          <CloudUpload size={28} strokeWidth={1.7} />
        </span>
        <strong style={{ fontSize: 16 }}>{s.listError ? "Couldn't read your connections" : 'No connections yet'}</strong>
        <span style={{ maxWidth: 380, fontSize: 13, lineHeight: 1.45, color: t.text2 }}>
          {s.listError ?? 'Sign in to a Salesforce org with your browser. Your password goes only to Salesforce.'}
        </span>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 4 }}>
          {s.listError ? (
            <SecondaryButton onClick={() => act.refresh()}>Try again</SecondaryButton>
          ) : (
            <>
              <PrimaryButton onClick={() => act.openAdd()} style={{ padding: '0 14px 0 10px' }}>
                <Plus size={15} strokeWidth={2.4} aria-hidden />
                Add connection
              </PrimaryButton>
              <SecondaryButton onClick={pickFile}>Import from a file…</SecondaryButton>
              {picker}
            </>
          )}
        </div>
      </div>
    );
  }

  const by = s.settings.groupBy;
  const families = by === 'org' ? groupFamilies(s.orgs, visible, s.settings.orgFamilies, s.sandboxLinks) : [];
  const groups: { key: string; title: string; rows: Org[]; header: boolean; head?: string; note?: string | null }[] =
    by === 'type'
      ? CATS.map((c) => ({ key: c.key, title: c.title, rows: visible.filter((o) => o.kind === c.key), header: true })).filter((g) => g.rows.length)
      : by === 'org'
        ? families.map((f) => ({ key: f.key, title: f.title, rows: f.rows, header: families.length > 1 || f.key !== OTHERS_KEY, head: f.head?.username, note: f.note }))
        : visible.length
          ? [{ key: 'all', title: 'All connections', rows: visible, header: false }]
          : [];

  return (
    <div style={{ minWidth: 740 }}>
      <div style={{ display: 'grid', gridTemplateColumns: GRID, alignItems: 'center', columnGap: 10, height: 34, padding: '0 10px', fontSize: 12, fontWeight: 500, color: t.text2, borderBottom: `1px solid ${t.divider}` }}>
        <span style={{ display: 'flex' }}>
          <input
            type="checkbox"
            checked={allSelected}
            onChange={() => act.selectMany(visible.map((o) => o.username), !allSelected)}
            aria-label="Select all shown connections"
            style={{ width: 15, height: 15, margin: 0, accentColor: t.accent }}
          />
        </span>
        <SortHead k="name" sort={sort} onSort={onSort} />
        <SortHead k="type" sort={sort} onSort={onSort} />
        <SortHead k="status" sort={sort} onSort={onSort} />
        <SortHead k="used" sort={sort} onSort={onSort} />
        <span />
      </div>
      {groups.map((g) => (
        <section key={g.key} aria-label={g.title}>
          {g.header && (
            <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, padding: '16px 10px 6px', fontSize: 12.5, fontWeight: 600, color: t.text2 }}>
              {g.title}
              <span style={{ fontSize: 11.5, fontWeight: 600, padding: '1px 7px', borderRadius: 999, background: t.codeBg }}>{g.rows.length}</span>
              {g.note && <span style={{ fontSize: 12, fontWeight: 400 }}>{g.note}</span>}
            </h2>
          )}
          {g.rows.map((o) => (
            <Row key={o.username} o={o} child={by === 'org' && g.key !== OTHERS_KEY && o.username !== g.head} menuOn={menuOrg?.username} onMenu={openMenu} />
          ))}
        </section>
      ))}
      {!visible.length && (
        <div style={{ padding: '56px 16px', textAlign: 'center', fontSize: 13.5, color: t.text2 }}>
          {s.query.trim() ? `No connections match “${s.query.trim()}”.` : 'Nothing here. Try another filter, or add a connection.'}
        </div>
      )}
      {menu && menuOrg && <ConnectionMenu org={menuOrg} x={menu.x} y={menu.y} from="page" onClose={closeMenu} />}
    </div>
  );
}
