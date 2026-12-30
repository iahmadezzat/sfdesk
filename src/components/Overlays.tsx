import { Check, ChevronDown, ChevronUp, CircleAlert, Copy, ExternalLink, KeyRound, Search, SquareTerminal, Trash2, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { canSignInAgain, isLiveScratch, KINDS, pickerGroups, recentOrgs, relTime, type PickerRow } from '../lib/orgs';
import { commandsShortcut, highlightParts, openPickedShortcut } from '../lib/palette';
import { useStore, type SettingsTab } from '../state/store';
import { ACCENTS, type AccentKey } from '../theme/tokens';
import { CODE_THEME_KEYS, codePalette, codeThemeLabel, codeVars, type CodeThemeKey } from '../lib/code-themes';
import { highlightHtml } from '../lib/highlight';
import { useCopy } from './Page';
import { Select, Tabs } from './Panels';
import { useUi } from '../theme/theme';
import { digitShortcut, PAGE_DIGITS, pickPageKey, savedPageKeys, terminalShortcut } from '../lib/page-keys';
import { ConnectionMenu } from './ConnectionMenu';
import { Keys } from './Palette';
import { PAGES, shownPageKeys, shownPages, sidebarPopLeft } from './Sidebar';
import { TerminalSettings } from './TerminalSettings';
import { APP_ICONS, AppIcon, ErrorDetails, KindAvatar, PopHeader, Popover, SecondaryButton, Spinner, srOnly, StatusDot, Switch } from './ui';
import { REMINDER_CHOICES } from '../lib/reminders';

/** Re-renders every 30 seconds so "2 min ago" style text stays true. */
export function useTick(ms = 30_000) {
  const [, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

/** How far the floating bars sit above the bottom: the gap left over the "Last command" bar, which can grow. */
const ABOVE_COMMAND_BAR = 'calc(var(--od-cmdbar, 37px) + 15px)';

export function LastCommand() {
  const { s } = useStore();
  const { t } = useUi();
  const copy = useCopy();
  useTick();
  // Whole: the command wraps onto as many lines as it needs, instead of being cut short with "…".
  const [whole, setWhole] = useState(false);
  const [cut, setCut] = useState(false);
  const bar = useRef<HTMLDivElement | null>(null);
  const text = useRef<HTMLElement | null>(null);
  const shown = s.settings.showCommands;
  const command = s.last?.command ?? '';

  // Is the one-line command cut short? Checked again as the window resizes.
  useLayoutEffect(() => {
    const el = text.current;
    if (!el || whole) return setCut(false);
    const check = () => setCut(el.scrollWidth > el.clientWidth + 1);
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [command, whole, shown]);

  // The selection bar and toasts float above this bar, so they move up when it grows.
  useLayoutEffect(() => {
    const el = bar.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const put = () => host.style.setProperty('--od-cmdbar', `${el.offsetHeight}px`);
    put();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(put);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      host.style.removeProperty('--od-cmdbar');
    };
  }, [shown]);

  if (!shown) return null;
  const l = s.last;
  const when = l ? relTime(l.at, Date.now()).toLowerCase() : '';
  const meta = !l ? 'Nothing run yet' : l.running ? 'running…' : l.cancelled ? `cancelled · ${when}` : l.ok ? `✓ ${(l.ms / 1000).toFixed(1)} s · ${when}` : `✕ failed · ${when}`;
  const line = { flex: '0 0 auto', lineHeight: '20px' } as const;
  const iconBtn = { flex: '0 0 auto', width: 20, height: 20, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: 5, background: 'transparent', color: t.text2 } as const;
  const toggle = whole ? 'Show on one line' : 'Show the whole command';
  return (
    <div ref={bar} style={{ flex: '0 0 auto', display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 18px', borderTop: `1px solid ${t.divider}`, fontSize: 12, color: t.text2, whiteSpace: 'nowrap' }}>
      <span aria-hidden style={{ ...line, display: 'inline-flex', alignItems: 'center', height: 20 }}>
        <SquareTerminal size={14} strokeWidth={2} />
      </span>
      <span style={line}>Last command</span>
      {l && (
        <div style={{ flex: whole ? '1 1 auto' : '0 1 auto', minWidth: 0, display: 'flex', alignItems: 'flex-start', borderRadius: 6, background: t.codeBg }}>
          {/* Cut short, the tooltip shows all of it and a click opens it up; open, it can be selected and copied in parts. */}
          <code
            ref={text}
            title={whole ? undefined : l.command}
            onClick={() => {
              if (whole || !cut) return;
              // A drag that selects part of the command shouldn't open it up.
              if (window.getSelection()?.isCollapsed === false) return;
              setWhole(true);
            }}
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              padding: '2px 0 2px 8px',
              color: t.text,
              fontFamily: t.mono,
              fontSize: 12,
              lineHeight: '16px',
              userSelect: 'text',
              WebkitUserSelect: 'text',
              ...(whole
                ? { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 'min(40vh, 244px)', overflowY: 'auto' }
                : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: cut ? 'pointer' : undefined }),
            }}
          >
            {l.command}
          </code>
          <span style={{ flex: '0 0 auto', display: 'flex', padding: '0 2px 0 4px' }}>
            <button type="button" className="od-act" onClick={() => copy(l.command, 'the command')} aria-label="Copy the command" title="Copy the command" style={iconBtn}>
              <Copy size={12} strokeWidth={2} aria-hidden />
            </button>
            {(whole || cut) && (
              <button type="button" className="od-act" onClick={() => setWhole(!whole)} aria-expanded={whole} aria-label={toggle} title={toggle} style={iconBtn}>
                {whole ? <ChevronDown size={14} strokeWidth={2} aria-hidden /> : <ChevronUp size={14} strokeWidth={2} aria-hidden />}
              </button>
            )}
          </span>
        </div>
      )}
      <span style={line}>{meta}</span>
    </div>
  );
}

export function BulkBar() {
  const { s, act } = useStore();
  const { t } = useUi();
  const ids = Object.keys(s.selected).filter((u) => s.selected[u]);
  if (!ids.length) return null;
  // Only orgs that are not signed in can usefully sign in again.
  const fixable = s.orgs.filter((o) => s.selected[o.username] && canSignInAgain(o)).map((o) => o.username);
  // Only when every one of them is a scratch org, so nothing else seems to be deleted.
  const allScratch = s.orgs.every((o) => !s.selected[o.username] || isLiveScratch(o));
  const btn = { height: 32, padding: '0 12px', display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, borderRadius: t.btnRadius, background: 'transparent', fontSize: 13 } as const;
  return (
    <div
      role="group"
      aria-label="Selected connections"
      style={{
        position: 'absolute',
        left: '50%',
        bottom: s.settings.showCommands ? ABOVE_COMMAND_BAR : 16,
        transform: 'translateX(-50%)',
        maxWidth: 'calc(100% - 24px)',
        boxSizing: 'border-box',
        overflowX: 'auto',
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        padding: 5,
        whiteSpace: 'nowrap',
        borderRadius: t.glassRadius,
        background: t.glassBg,
        border: t.glassBorder,
        boxShadow: t.glassShadow,
        backdropFilter: t.glassBlur,
        WebkitBackdropFilter: t.glassBlur,
        animation: 'od-in 0.18s ease-out',
        zIndex: 3,
      }}
    >
      <span style={{ padding: '0 10px', fontSize: 13, fontWeight: 600 }}>{ids.length} selected</span>
      {fixable.length > 0 && (
        <button type="button" onClick={() => act.relogin(fixable)} style={{ ...btn, color: t.text, fontWeight: 500 }}>
          <KeyRound size={15} strokeWidth={1.9} aria-hidden />
          {fixable.length === ids.length ? 'Sign in again' : `Sign in again (${fixable.length})`}
        </button>
      )}
      <button type="button" onClick={() => act.openExport(ids)} style={{ ...btn, color: t.text, fontWeight: 500 }}>
        <Upload size={15} strokeWidth={1.9} aria-hidden />
        Export…
      </button>
      <button type="button" onClick={() => act.askRemove(ids)} style={{ ...btn, color: t.danger, fontWeight: 600 }}>
        <Trash2 size={15} strokeWidth={1.9} aria-hidden />
        Remove…
      </button>
      {allScratch && (
        <button type="button" onClick={() => act.askDeleteScratch(ids)} style={{ ...btn, color: t.danger, fontWeight: 600 }}>
          <Trash2 size={15} strokeWidth={1.9} aria-hidden />
          Delete scratch {ids.length === 1 ? 'org' : 'orgs'}…
        </button>
      )}
      <button type="button" onClick={() => act.set({ selected: {} })} aria-label="Clear selection" style={{ ...btn, width: 32, padding: 0, justifyContent: 'center', color: t.text2 }}>
        <X size={13} strokeWidth={2.2} aria-hidden />
      </button>
    </div>
  );
}

export function Toast() {
  const { s, act } = useStore();
  const { t } = useUi();
  if (!s.toast) return null;
  const hasSel = s.view === 'connections' && Object.values(s.selected).some(Boolean);
  const err = s.toast.tone === 'error';
  return (
    <div
      role={err ? 'alert' : 'status'}
      style={{
        position: 'absolute',
        left: '50%',
        bottom: `calc(${hasSel ? 56 : 0}px + ${s.settings.showCommands ? ABOVE_COMMAND_BAR : '16px'})`,
        transform: 'translateX(-50%)',
        width: 'max-content',
        maxWidth: 'min(560px, calc(100% - 32px))',
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '9px 10px 9px 14px',
        borderRadius: t.popRadius,
        background: t.glassBg,
        border: t.glassBorder,
        boxShadow: t.glassShadow,
        backdropFilter: t.glassBlur,
        WebkitBackdropFilter: t.glassBlur,
        fontSize: 13,
        animation: 'od-in 0.18s ease-out',
        zIndex: 7,
      }}
    >
      <span aria-hidden style={{ display: 'inline-flex', color: err ? t.danger : t.okColor }}>
        {err ? <CircleAlert size={15} strokeWidth={2.2} /> : <Check size={15} strokeWidth={2.4} />}
      </span>
      <span style={{ overflowWrap: 'anywhere' }}>{s.toast.msg}</span>
      {s.toast.action && (
        <SecondaryButton
          onClick={() => {
            const run = s.toast?.action?.run;
            act.set({ toast: null });
            run?.();
          }}
          style={{ flex: '0 0 auto', height: 28, padding: '0 12px', fontSize: 12.5, whiteSpace: 'nowrap' }}
        >
          {s.toast.action.label}
        </SecondaryButton>
      )}
      <button type="button" onClick={() => act.set({ toast: null })} aria-label="Dismiss" style={{ flex: '0 0 auto', width: 24, height: 24, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text2 }}>
        <X size={12} strokeWidth={2.2} aria-hidden />
      </button>
    </div>
  );
}

export function ActivePicker({ top, left }: { top: number; left: number }) {
  const { s } = useStore();
  if (s.pop !== 'picker') return null;
  return <PickerList top={top} left={left} />;
}

/**
 * The connections to pick from, the recent ones first. The search box has the focus as soon as it opens,
 * so typing narrows the list, ↑ and ↓ move, Return picks and Escape clears the
 * search, then closes. Command-Return (Ctrl+Return) opens the highlighted org in the
 * browser without switching to it, as does the ↗ that shows on a row under the pointer.
 * A right-click on a row (or Shift-F10 or the menu key) opens the menu the active
 * connection has in the sidebar, for that row's connection.
 */
function PickerList({ top, left }: { top: number; left: number }) {
  const { s, act } = useStore();
  const { t, a, dark, mac } = useUi();
  const [query, setQuery] = useState('');
  // Kept as they were when the picker opened, so the rows stay put under the pointer.
  const [recent] = useState(() => recentOrgs(s.orgs, s.settings));
  const groups = useMemo(() => pickerGroups(s.orgs, query, recent), [s.orgs, query, recent]);
  const shown = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  // An expired scratch org can't be picked, so the keys skip it.
  const usable = (i: number) => !!shown[i] && shown[i].org.status !== 'expired';
  /**
   * Where the highlight starts: on the connection before this one, so Return goes back to
   * it, or on the active one when none is recent. Once something is typed, on the best match.
   */
  const startFor = (q: string) => {
    const rows = pickerGroups(s.orgs, q, recent).flatMap((g) => g.rows);
    const ok = (i: number) => rows[i].org.status !== 'expired';
    const on = q.trim() || recent.length ? -1 : rows.findIndex((r, i) => r.org.username === s.settings.activeUsername && ok(i));
    return on >= 0 ? on : rows.findIndex((_, i) => ok(i));
  };
  const [cursor, setCursor] = useState(() => startFor(''));
  const search = (q: string) => {
    setQuery(q);
    setCursor(startFor(q));
  };
  const list = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLInputElement | null>(null);

  // A row's right-click menu. The picker stays open under it, and the search box gets
  // the focus back when it closes.
  const [menu, setMenu] = useState<{ username: string; x: number; y: number } | null>(null);
  const menuOrg = menu ? s.orgs.find((o) => o.username === menu.username) : undefined;
  const closeMenu = useCallback(() => {
    setMenu(null);
    box.current?.focus();
  }, []);
  // A connection that's gone from the list takes its menu with it.
  useEffect(() => {
    if (menu && !menuOrg) closeMenu();
  }, [menu, menuOrg, closeMenu]);

  useLayoutEffect(() => {
    list.current?.querySelector(`[data-i="${cursor}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cursor, shown]);

  // The focus goes back to the connection card when the picker closes.
  useEffect(
    () => () => {
      const now = document.activeElement;
      if (!now || now === document.body) document.getElementById('active-picker')?.focus();
    },
    [],
  );

  const at = cursor >= 0 && cursor < shown.length ? cursor : -1;
  const move = (step: number) => {
    const n = shown.length;
    for (let k = 1, i = at < 0 ? (step > 0 ? -1 : 0) : at; k <= n; k++) {
      i = (i + step + n) % n;
      if (usable(i)) return setCursor(i);
    }
  };
  const edge = (fromEnd: boolean) => {
    const order = shown.map((_, i) => i);
    const i = (fromEnd ? order.reverse() : order).find(usable);
    if (i !== undefined) setCursor(i);
  };
  const pick = (i: number) => {
    if (!usable(i)) return;
    const o = shown[i].org;
    if (o.username === s.settings.activeUsername) act.set({ pop: null });
    else act.setActive(o.username);
  };
  const openInBrowser = (i: number) => {
    if (!usable(i)) return;
    act.set({ pop: null });
    act.openOrg(shown[i].org);
  };
  const openKeys = openPickedShortcut(mac);
  /** Opens row `i`'s menu at (x, y), with the highlight on that row. */
  const openMenu = (i: number, x: number, y: number) => {
    if (!shown[i]) return;
    if (usable(i)) setCursor(i);
    setMenu({ username: shown[i].org.username, x, y });
  };

  const typedText = query.trim();
  /** Row `i` of the list. The first one of a group scrolls into view with its heading. */
  const row = ({ org: o, hits }: PickerRow, i: number, first = false) => {
    const on = s.settings.activeUsername === o.username;
    const here = i === at;
    const off = o.status === 'expired';
    // While a row's menu is open, only that row is lit.
    const lit = menuOrg ? menuOrg.username === o.username : here;
    const tint = lit ? (on ? rgbaOf(a.rgb, dark ? 0.3 : 0.16) : 'rgba(127, 127, 127, 0.13)') : on ? rgbaOf(a.rgb, dark ? 0.22 : 0.1) : 'transparent';
    return (
      <div
        key={o.username}
        id={`od-pick-${i}`}
        data-i={i}
        role="option"
        aria-selected={here}
        aria-disabled={off || undefined}
        onMouseMove={() => !menuOrg && !here && !off && setCursor(i)}
        onMouseDown={(e) => e.preventDefault()}
        // Control-click is a right-click on macOS: it opens the menu, not the connection.
        onClick={(e) => !(mac && e.ctrlKey) && pick(i)}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(i, e.clientX, e.clientY);
        }}
        className="od-pickrow"
        style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', scrollMarginTop: first ? 30 : 0, borderRadius: t.fieldRadius, background: tint, color: t.text, opacity: off ? 0.5 : 1, cursor: off ? 'default' : 'pointer' }}
      >
        <KindAvatar kind={o.kind} size={26} letter />
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {highlightParts(o.name, hits).map((p, k) =>
              p.hit ? (
                <mark key={k} style={{ background: 'transparent', color: t.accentText, fontWeight: 700 }}>
                  {p.text}
                </mark>
              ) : (
                <span key={k}>{p.text}</span>
              ),
            )}
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            <StatusDot status={o.status} size={6} />
            {KINDS[o.kind].label} · {o.statusLabel}
          </span>
        </span>
        {!off && (
          <button
            type="button"
            tabIndex={-1}
            className="od-pickrow-open"
            onClick={(e) => {
              e.stopPropagation();
              openInBrowser(i);
            }}
            aria-label={`Open ${o.name} in browser`}
            title={`Open in browser (${openKeys})`}
            style={{ flex: '0 0 auto', width: 26, height: 26, padding: 0, alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: 6, background: 'transparent', color: t.text2 }}
          >
            <ExternalLink size={14} strokeWidth={2} aria-hidden />
          </button>
        )}
        {on && <Check size={15} strokeWidth={2.6} aria-label="Active" style={{ flex: '0 0 auto', color: t.accentText }} />}
      </div>
    );
  };
  return (
    <Popover label="Choose the active connection" style={{ left, top, width: 320, maxHeight: `calc(100% - ${top + 24}px)`, overflow: 'hidden', gap: 10, padding: 14 }}>
      <PopHeader title="Active connection" onClose={() => act.set({ pop: null })} />
      <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>Queries and the other tools run against this org. It's separate from the sf CLI default.</span>
      <label style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 6, height: 30, padding: '0 9px', boxSizing: 'border-box', borderRadius: t.searchRadius, background: t.fieldBg, border: t.fieldBorder, color: t.text2 }}>
        <Search size={13} strokeWidth={2} aria-hidden />
        <span style={srOnly}>Search connections</span>
        <input
          ref={box}
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="od-picker-list"
          aria-autocomplete="list"
          aria-activedescendant={at >= 0 ? `od-pick-${at}` : undefined}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || (mac && e.ctrlKey && e.key === 'n')) {
              e.preventDefault();
              move(1);
            } else if (e.key === 'ArrowUp' || (mac && e.ctrlKey && e.key === 'p')) {
              e.preventDefault();
              move(-1);
            } else if (e.key === 'PageDown' || e.key === 'PageUp') {
              e.preventDefault();
              const down = e.key === 'PageDown';
              let i = at;
              for (let k = 0; k < 8; k++) {
                const next = i + (down ? 1 : -1);
                if (next < 0 || next >= shown.length) break;
                i = next;
              }
              while (i >= 0 && i < shown.length && !usable(i)) i += down ? -1 : 1;
              if (usable(i)) setCursor(i);
            } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
              // The highlighted row's menu, under it.
              e.preventDefault();
              const r = list.current?.querySelector(`[data-i="${at}"]`)?.getBoundingClientRect();
              if (r) openMenu(at, r.left + 8, r.bottom + 4);
            } else if ((e.key === 'Home' || e.key === 'End') && (e.metaKey || e.ctrlKey || !query)) {
              e.preventDefault();
              edge(e.key === 'End');
            } else if (e.key === 'Enter' && e.repeat) {
              // Return held down on the connection card opens the picker, then repeats here: it mustn't pick.
              e.preventDefault();
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.altKey && !e.shiftKey && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) {
              e.preventDefault();
              openInBrowser(at);
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              pick(at);
            } else if (e.key === 'Escape' && query) {
              // The first Escape clears the search; the next one closes the picker.
              e.preventDefault();
              e.stopPropagation();
              search('');
            } else if (e.key === 'Tab') {
              // The list is driven from here, so the focus stays in the box.
              e.preventDefault();
            }
          }}
          placeholder="Search connections"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          style={{ flex: 1, minWidth: 0, height: 26, padding: 0, border: 0, outline: 'none', background: 'transparent', color: t.text, fontSize: 13 }}
        />
      </label>
      <div ref={list} id="od-picker-list" role="listbox" aria-label="Connections" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1, margin: '0 -6px', padding: '0 0 2px' }}>
        {groups.map((g, k) =>
          groups.length === 1 ? (
            g.rows.map((r, j) => row(r, j))
          ) : (
            <div key={g.title} role="group" aria-labelledby={`od-pick-g-${k}`} style={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 1 }}>
              <div id={`od-pick-g-${k}`} role="presentation" style={{ padding: k ? '10px 8px 4px' : '0 8px 4px', fontSize: 11.5, fontWeight: 600, color: t.text2 }}>
                {g.title}
              </div>
              {g.rows.map((r, j) => row(r, (k ? groups[0].rows.length : 0) + j, !j))}
            </div>
          ),
        )}
        {!shown.length && (
          <div style={{ padding: '18px 12px', textAlign: 'center', fontSize: 12.5, color: t.text2, overflowWrap: 'anywhere' }}>
            {s.orgs.length ? `No connections match “${typedText}”.` : 'No connections yet.'}
          </div>
        )}
      </div>
      {menu && menuOrg && <ConnectionMenu org={menuOrg} x={menu.x} y={menu.y} from="picker" onClose={closeMenu} />}
    </Popover>
  );
}

const rgbaOf = (rgb: string, alpha: number) => `rgba(${rgb},${alpha})`;

export function UpdatesPopover() {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const copy = useCopy();
  if (s.pop !== 'upd') return null;
  const showCmds = s.settings.showCommands;
  const app = s.appUpd;
  const cli = s.cliUpd;

  type Row = { key: string; title: string; icon: ReactNode; iconBg?: string; detail: string; spin?: boolean; ok?: boolean; btn?: string; act?: () => void; bar?: number | null | 'indet'; cmd?: string; cmdAlways?: boolean; err?: boolean; more?: string };
  const appRow: Row = { key: 'app', title: 'sfDesk', icon: <AppIcon size={30} />, detail: '' };
  if (app.state === 'checking' || app.state === 'idle') Object.assign(appRow, { detail: 'Checking…', spin: true });
  else if (app.state === 'available') Object.assign(appRow, { detail: `Version ${app.version} is available · you have ${s.appVersion}`, btn: 'Update', act: () => act.runAppUpdate() });
  else if (app.state === 'downloading') Object.assign(appRow, { detail: `Downloading version ${app.version}…`, bar: app.pct ?? 'indet' });
  else if (app.state === 'ready') Object.assign(appRow, { detail: 'Restart to finish updating', btn: 'Restart', act: () => act.restartApp() });
  else if (app.state === 'restarting') Object.assign(appRow, { detail: 'Restarting…', spin: true });
  else if (app.state === 'error') Object.assign(appRow, { detail: `Couldn't check: ${app.error}`, btn: 'Try again', act: () => act.checkUpdates(), err: true });
  else if (app.state === 'store') Object.assign(appRow, { detail: `Version ${s.appVersion} · the Microsoft Store keeps it up to date`, ok: true });
  else Object.assign(appRow, { detail: `Up to date · version ${s.appVersion}`, ok: true });

  const cliCmd = s.cli?.npmInstall ? 'npm install --global @salesforce/cli@latest' : 'sf update stable';
  const cliRow: Row = { key: 'cli', title: 'Salesforce CLI', icon: <SquareTerminal size={16} strokeWidth={2} />, iconBg: t.accent, detail: '' };
  if (cli.state === 'checking' || cli.state === 'idle') Object.assign(cliRow, { detail: 'Checking…', spin: true, cmd: 'sf version --json' });
  else if (cli.state === 'available' && s.fromStore)
    // The Store copy's own writes to AppData stay inside the package, so an update run from
    // here would reach only sfDesk. In a terminal it updates the CLI everyone uses.
    Object.assign(cliRow, { detail: `Version ${cli.latest} is available · you have ${s.cli?.version}. Run this in a terminal to update:`, btn: 'Copy', act: () => copy(cliCmd, 'the update command'), cmd: cliCmd, cmdAlways: true });
  else if (cli.state === 'available') Object.assign(cliRow, { detail: `Version ${cli.latest} is available · you have ${s.cli?.version}`, btn: 'Update', act: () => act.runCliUpdate(), cmd: cliCmd });
  else if (cli.state === 'updating') Object.assign(cliRow, { detail: `Updating to ${cli.latest}, about a minute…`, bar: 'indet', cmd: cliCmd });
  else if (cli.state === 'error') Object.assign(cliRow, { detail: cli.failed === 'check' ? (cli.error ?? "Couldn't check for a new version.") : `Couldn't update: ${cli.error}`, btn: 'Try again', act: () => act.checkUpdates(), err: true, more: cli.detail, cmd: cli.failed === 'check' ? undefined : cliCmd });
  else Object.assign(cliRow, { detail: `Up to date · version ${s.cli?.version ?? '?'}`, ok: true });

  return (
    <Popover label="Updates" style={{ left: sidebarPopLeft(mac, s.settings.sidebarCollapsed, s.buttons), bottom: 16, gap: 10 }}>
      <PopHeader title="Updates" onClose={() => act.set({ pop: null })} />
      {[appRow, cliRow].map((r) => (
        <div key={r.key} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: t.cardRadius, background: t.codeBg }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {r.iconBg ? (
              <span aria-hidden style={{ flex: '0 0 auto', width: 30, height: 30, borderRadius: t.avatarRadius, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: r.iconBg, color: '#ffffff' }}>
                {r.icon}
              </span>
            ) : (
              r.icon
            )}
            <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{r.title}</span>
              <span style={{ fontSize: 12, color: r.err ? t.danger : t.text2, overflowWrap: 'anywhere' }}>{r.detail}</span>
              {r.more && <ErrorDetails>{r.more}</ErrorDetails>}
            </span>
            {r.spin && <Spinner size={14} color={t.accent} />}
            {r.ok && <Check size={18} strokeWidth={2.4} aria-hidden style={{ color: t.okColor, flex: '0 0 auto' }} />}
            {r.btn && (
              <button
                type="button"
                onClick={r.act}
                style={{ flex: '0 0 auto', height: 28, padding: '0 14px', border: 0, borderRadius: t.btnRadius, background: t.accent, boxShadow: t.primaryShadow, color: '#ffffff', fontSize: 12.5, fontWeight: 600 }}
              >
                {r.btn}
              </button>
            )}
          </div>
          {r.bar !== undefined && (
            <div style={{ height: 5, borderRadius: 999, overflow: 'hidden', background: t.divider }}>
              {r.bar === 'indet' || r.bar === null ? (
                <div style={{ width: '40%', height: '100%', borderRadius: 999, background: t.accent, animation: 'od-indet 1.2s ease-in-out infinite' }} />
              ) : (
                <div style={{ width: `${r.bar}%`, height: '100%', borderRadius: 999, background: t.accent, transition: 'width 0.3s ease' }} />
              )}
            </div>
          )}
          {(showCmds || r.cmdAlways) && r.cmd && (
            <code style={{ padding: '5px 8px', borderRadius: 6, background: t.codeBg, fontFamily: t.mono, fontSize: 11.5, color: t.text2, overflowWrap: 'anywhere' }}>{r.cmd}</code>
          )}
        </div>
      ))}
      <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>
        Updating never changes your connections.{' '}
        {s.settings.autoUpdateCheck ? 'sfDesk also checks once a day on its own.' : 'Automatic checks are off in Settings.'}
      </span>
    </Popover>
  );
}

const CODE_SAMPLE = "@IsTest // 5 hot leads\nList<Lead> hot = [SELECT Name FROM Lead\n    WHERE Rating = 'Hot' LIMIT 5];";

/** The code editors' colors, with a sample in the picked theme. */
function CodeColors() {
  const { s, act } = useStore();
  const { t, dark } = useUi();
  const pal = codePalette(s.settings.codeTheme, dark);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <span id="od-set-code" style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
        Code colors
      </span>
      <Select<CodeThemeKey> label="Code colors" value={s.settings.codeTheme} options={CODE_THEME_KEYS.map((k) => ({ value: k, label: codeThemeLabel(k) }))} onChange={(codeTheme) => act.updateSettings({ codeTheme })} plain />
      <pre
        aria-hidden
        className="od-hl"
        style={{ margin: 0, padding: '8px 10px', borderRadius: t.fieldRadius, border: `1px solid ${t.divider}`, background: pal.bg ?? t.fieldBg, color: pal.fg ?? t.text, fontFamily: t.mono, fontSize: 11.5, lineHeight: 1.5, whiteSpace: 'pre', overflow: 'hidden', ...(codeVars(pal) as CSSProperties) }}
        dangerouslySetInnerHTML={{ __html: highlightHtml(CODE_SAMPLE, 'apex') }}
      />
      <span style={{ fontSize: 11.5, lineHeight: 1.4, color: t.text2 }}>For Query, Anonymous Apex, GraphQL and Apex files.</span>
    </div>
  );
}

const SETTINGS_TABS: { key: SettingsTab; label: string }[] = [
  { key: 'general', label: 'General' },
  { key: 'appearance', label: 'Appearance' },
  { key: 'terminal', label: 'Terminal' },
  { key: 'shortcuts', label: 'Shortcuts' },
  { key: 'advanced', label: 'Advanced' },
];

/** A titled group of settings. */
function SettingGroup({ title, id, divider, children }: { title: string; id?: string; divider?: boolean; children: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...(divider ? { borderTop: `1px solid ${t.divider}`, paddingTop: 12 } : {}) }}>
      <span id={id} style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
        {title}
      </span>
      {children}
    </div>
  );
}

/** The page each of ⌘1 to ⌘9 and ⌘0 opens (Ctrl on Windows). */
function PageShortcuts() {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const pages = shownPages(s.settings);
  const shown = pages.map((p) => p.view);
  const keys = shownPageKeys(s.settings);
  const custom = s.settings.pageShortcuts.length > 0;
  /**
   * The keys as they were when a list got the focus. On Windows a closed list takes each
   * page the arrow keys pass on the way, so every pick there swaps with these, not with
   * the pick before it.
   */
  const before = useRef<{ i: number; keys: typeof keys } | null>(null);
  const pick = (i: number, page: (typeof keys)[number]) => {
    const from = before.current?.i === i ? before.current.keys : keys;
    act.updateSettings({ pageShortcuts: savedPageKeys(pickPageKey(from, i, page), shown) });
  };
  const options = [{ value: '' as const, label: 'No page' }, ...pages.map((p) => ({ value: p.view, label: p.label }))];
  return (
    <SettingGroup title="Pages">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {PAGE_DIGITS.map((d, i) => {
          const view = keys[i];
          // Picked, then hidden from the sidebar: it opens again once the page is back.
          const hidden = view && !shown.includes(view) ? PAGES.find((p) => p.view === view) : undefined;
          return (
            <div key={d} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span aria-hidden style={{ flex: `0 0 ${mac ? 32 : 50}px`, display: 'inline-flex' }}>
                <Keys keys={digitShortcut(mac, d)} />
              </span>
              <span onFocus={() => (before.current = { i, keys })} onBlur={() => (before.current = null)} style={{ flex: 1, minWidth: 0, display: 'flex' }}>
                <Select
                  label={`${digitShortcut(mac, d)} opens`}
                  value={view}
                  options={hidden ? [...options, { value: hidden.view, label: `${hidden.label} (hidden)` }] : options}
                  onChange={(v) => pick(i, v)}
                  width={'100%'}
                  plain
                />
              </span>
            </div>
          );
        })}
      </div>
      <span style={{ fontSize: 11.5, lineHeight: 1.4, color: t.text2 }}>{custom ? 'Picking a page that has a shortcut swaps the two.' : 'They follow the sidebar’s order until you pick a page.'} The number keypad works too.</span>
      <SecondaryButton
        disabled={!custom}
        onClick={() => {
          before.current = null;
          act.updateSettings({ pageShortcuts: [] });
        }}
        style={{ alignSelf: 'flex-start', height: 28, padding: '0 12px', fontSize: 12.5 }}
      >
        Use the sidebar’s order
      </SecondaryButton>
    </SettingGroup>
  );
}

export function SettingsPopover() {
  const { s, act } = useStore();
  const { t, seg, dark, mac } = useUi();
  if (s.pop !== 'settings') return null;
  const tab = s.settingsTab;
  const pick = (settingsTab: SettingsTab) => act.set({ settingsTab });
  const themes = [
    { key: 'system', label: 'Match system' },
    { key: 'light', label: 'Light' },
    { key: 'dark', label: 'Dark' },
    { key: 'colorful', label: 'Colorful' },
  ] as const;
  const segGroup: CSSProperties = { alignSelf: 'flex-start', display: 'flex', flexWrap: 'wrap', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack };
  const segItem: CSSProperties = { height: 28, padding: '0 10px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5 };
  const panels: Record<SettingsTab, ReactNode> = {
    general: (
      <>
        <SettingGroup title="Show in the sidebar">
          <div style={{ display: 'flex', flexDirection: 'column', marginTop: -6 }}>
            <Switch on={s.settings.showPackages} onClick={() => act.updateSettings({ showPackages: !s.settings.showPackages })} title="Packages" hint="For ISVs and teams that ship unlocked packages" />
            <Switch on={s.settings.showPools} onClick={() => act.updateSettings({ showPools: !s.settings.showPools })} title="Scratch org pools" hint="For teams that create many scratch orgs" />
          </div>
        </SettingGroup>
        <SettingGroup title="Remind me before scratch orgs expire" id="od-set-remind" divider>
          <div role="group" aria-labelledby="od-set-remind" style={segGroup}>
            {REMINDER_CHOICES.map((c) => {
              const on = s.settings.expiryReminderDays === c.days;
              return (
                <button key={c.days} type="button" onClick={() => act.updateSettings({ expiryReminderDays: c.days })} aria-pressed={on} style={{ ...segItem, ...seg(on) }}>
                  {c.label}
                </button>
              );
            })}
          </div>
        </SettingGroup>
        <SettingGroup title="Updates" divider>
          <div style={{ marginTop: -6 }}>
            <Switch on={s.settings.autoUpdateCheck} onClick={() => act.updateSettings({ autoUpdateCheck: !s.settings.autoUpdateCheck })} title="Check for updates automatically" hint="Once a day, for sfDesk and the Salesforce CLI" />
          </div>
        </SettingGroup>
      </>
    ),
    appearance: (
      <>
        <SettingGroup title="Theme" id="od-set-theme">
          <div role="group" aria-labelledby="od-set-theme" style={segGroup}>
            {themes.map((m) => {
              const on = s.settings.theme === m.key;
              return (
                <button key={m.key} type="button" onClick={() => act.updateSettings({ theme: m.key })} aria-pressed={on} style={{ ...segItem, ...seg(on) }}>
                  {m.label}
                </button>
              );
            })}
          </div>
        </SettingGroup>
        <SettingGroup title="Accent color">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {(Object.keys(ACCENTS) as AccentKey[]).map((k) => {
              const on = s.settings.accent === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => act.updateSettings({ accent: k })}
                  aria-label={ACCENTS[k].name}
                  aria-pressed={on}
                  title={ACCENTS[k].name}
                  style={{ width: 24, height: 24, borderRadius: '50%', padding: 0, border: `2px solid ${on ? t.text : 'transparent'}`, background: ACCENTS[k].fill, boxShadow: `inset 0 0 0 2px ${on ? (dark ? '#2c2c32' : '#ffffff') : 'transparent'}` }}
                />
              );
            })}
          </div>
        </SettingGroup>
        <CodeColors />
        <SettingGroup title="App icon">
          <div role="group" aria-label="App icon" style={{ display: 'flex', gap: 8 }}>
            {APP_ICONS.map((i) => {
              const on = s.settings.appIcon === i.key;
              return (
                <button
                  key={i.key}
                  type="button"
                  onClick={() => act.updateSettings({ appIcon: i.key })}
                  aria-pressed={on}
                  aria-label={`${i.label} icon`}
                  style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: 72, padding: '8px 0 6px', borderRadius: 12, border: `2px solid ${on ? t.accent : 'transparent'}`, background: on ? t.selBg : 'transparent', color: t.text }}
                >
                  <img src={i.src} width={40} height={40} alt="" draggable={false} />
                  <span style={{ fontSize: 12, fontWeight: on ? 600 : 400 }}>{i.label}</span>
                </button>
              );
            })}
          </div>
          <span style={{ fontSize: 11.5, lineHeight: 1.4, color: t.text2 }}>{mac ? 'Shows in the Dock while sfDesk is open.' : 'Shows in the taskbar while sfDesk is open.'}</span>
        </SettingGroup>
      </>
    ),
    terminal: <TerminalSettings />,
    shortcuts: (
      <>
        <PageShortcuts />
        <SettingGroup title="Terminal" divider>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
            <span style={{ flex: `0 0 ${mac ? 32 : 50}px`, display: 'inline-flex' }}>
              <Keys keys={terminalShortcut(mac)} />
            </span>
            Opens it, and goes back when pressed again
          </div>
        </SettingGroup>
      </>
    ),
    advanced: (
      <>
        <SettingGroup title="Commands">
          <div style={{ marginTop: -6 }}>
            <Switch
              on={s.settings.showCommands}
              onClick={() => act.updateSettings({ showCommands: !s.settings.showCommands })}
              title="Show sf commands"
              hint={`See the command behind each button, to learn it or copy it into Terminal (${commandsShortcut(mac)})`}
            />
          </div>
        </SettingGroup>
        <SettingGroup title="Salesforce CLI" divider>
          {s.cli?.path ? (
            <span style={{ fontSize: 12.5, lineHeight: 1.45, color: t.text2, overflowWrap: 'anywhere' }}>
              sfDesk uses sf {s.cli.version ? `${s.cli.version} ` : ''}at <span style={{ fontFamily: t.mono, fontSize: 12, color: t.text, userSelect: 'text', WebkitUserSelect: 'text' }}>{s.cli.path}</span>
            </span>
          ) : (
            <span style={{ fontSize: 12.5, color: t.text2 }}>sfDesk hasn’t found the Salesforce CLI.</span>
          )}
        </SettingGroup>
      </>
    ),
  };
  return (
    <Popover label="Settings" style={{ width: 440, left: sidebarPopLeft(mac, s.settings.sidebarCollapsed, s.buttons), bottom: 16, gap: 12, maxHeight: 'calc(100% - 32px)', overflow: 'hidden' }}>
      <PopHeader title="Settings" onClose={() => act.set({ pop: null })} />
      <Tabs items={SETTINGS_TABS} value={tab} onChange={pick} label="Settings sections" style={{ alignSelf: 'flex-start' }} />
      {/* Every tab sits in the same grid cell, so the popover keeps the tallest
          one's height and the tabs don't move when you switch. */}
      <div style={{ display: 'grid', flex: '1 1 auto', minHeight: 0, overflowY: 'auto', margin: '0 -16px', padding: '2px 16px 0' }}>
        {SETTINGS_TABS.map(({ key, label }) => (
          <div key={key} role="tabpanel" aria-label={label} style={{ gridArea: '1 / 1', display: 'flex', flexDirection: 'column', gap: 14, visibility: key === tab ? 'visible' : 'hidden' }}>
            {panels[key]}
          </div>
        ))}
      </div>
    </Popover>
  );
}
