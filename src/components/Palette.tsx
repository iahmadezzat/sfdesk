// The command palette (⌘K, Ctrl+K on Windows): type to find a page, a
// connection, an action or a saved query, then press Return. Everything it does
// is something the app already does elsewhere, through the same store actions.

import { ArrowLeftRight, Boxes, Check, Copy, Download, ExternalLink, FlaskConical, Info, Link, Monitor, Moon, Palette as PaletteIcon, PanelLeft, Play, Plus, Radio, RefreshCw, Rocket, Search, Settings as Gear, Settings2, SquareTerminal, Sun, Trash2, Upload, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { KINDS } from '../lib/orgs';
import { commandsShortcut, groupEntries, highlightParts, openOrgShortcut, pushRecent, rankEntries, type PaletteEntry } from '../lib/palette';
import { refreshShortcut } from '../lib/refresh';
import { productionOrgs } from '../lib/sandboxes';
import { firstLine, SNIPPET_KINDS, type SnippetKind } from '../lib/snippets';
import type { Settings } from '../lib/types';
import { devHubs, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { useCopy, useRemembered } from './Page';
import { pageShortcut } from '../lib/page-keys';
import { PAGES, shownPageKeys, shownPages, sidebarShortcut } from './Sidebar';
import { KindAvatar, srOnly } from './ui';

interface Entry extends PaletteEntry {
  icon: ReactNode;
  /** Keys, or a word like "Active", shown at the right. */
  meta?: ReactNode;
  run: () => void;
  /** Left out until something is typed, so the first view stays short. */
  typedOnly?: boolean;
}

/** Every connection has a login link, so for close matches they come after the one Debug Logs page and the like. */
const LINK_BOOST = -10;
/** Deleting an org comes last of what can be done with it, unless "delete" is typed. */
const DELETE_BOOST = -60;
const GROUPS = ['Pages', 'Connections', 'Actions', 'Saved'];
const RECENT_MAX = 5;

/** Each saved kind opens on its page; the icon is that page's. */
const pageIcon = (kind: SnippetKind) => PAGES.find((p) => p.view === SNIPPET_KINDS[kind].view)?.Icon;

/** `refresh` is the page's refresh button, the one ⌘R presses, when it has one. */
export function CommandPalette({ onClose, refresh }: { onClose: () => void; refresh: { what: string; run: () => void } | null }) {
  const { s, act } = useStore();
  const { t, mac, selBg } = useUi();
  const copy = useCopy();
  const lastCommand = s.settings.showCommands ? s.last?.command : undefined;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [prefs, savePrefs] = useRemembered<{ recent: string[] }>('sfdesk.palette', (v) => {
    const r = (v ?? {}) as { recent?: unknown };
    return { recent: Array.isArray(r.recent) ? r.recent.filter((x): x is string => typeof x === 'string').slice(0, 12) : [] };
  });
  const input = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  /** Where the focus was, to put it back on close: often a code editor. */
  const before = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);
  const close = onClose;

  // However it closes (a pick, Escape, a click outside or ⌘K again), the focus goes
  // back where it was, unless something the pick opened has taken it.
  useEffect(() => {
    const el = before.current;
    return () => {
      const now = document.activeElement;
      if (el instanceof HTMLElement && el.isConnected && (!now || now === document.body)) el.focus();
    };
  }, []);

  // A page shortcut or a dialog opening while the palette is open closes it.
  const startView = useRef(s.view);
  useEffect(() => {
    if (s.view !== startView.current || s.dialog) onClose();
  }, [s.view, s.dialog, onClose]);

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    const icon = (Icon: LucideIcon) => <Icon size={16} strokeWidth={1.9} aria-hidden />;
    const kbd = (keys: string) => <Keys keys={keys} />;
    const checkMark = <Check size={15} strokeWidth={2.4} aria-label="Current" />;

    const pageKeys = shownPageKeys(s.settings);
    for (const { view, label, Icon, keywords } of shownPages(s.settings)) {
      const keys = pageShortcut(mac, pageKeys, view);
      out.push({ id: `page:${view}`, group: 'Pages', title: label, keywords: keywords ? `page go to open ${keywords}` : 'page go to open', icon: icon(Icon), meta: keys ? kbd(keys) : undefined, run: () => act.showView(view) });
    }

    const live = s.orgs.filter((o) => o.status !== 'expired');
    const activeOrg = live.find((o) => o.username === s.settings.activeUsername) ?? null;
    const orgLine = (o: (typeof live)[number]) => [o.alias ? o.username : null, KINDS[o.kind].label, o.statusLabel].filter(Boolean).join(' · ');
    if (activeOrg) {
      out.push({ id: `org-open:${activeOrg.username}`, group: 'Connections', title: `Open ${activeOrg.name} in browser`, subtitle: 'The active connection', keywords: `${activeOrg.username} salesforce web`, boost: 2, icon: icon(ExternalLink), meta: kbd(openOrgShortcut(mac)), run: () => act.openOrg(activeOrg) });
      out.push({ id: `org-setup:${activeOrg.username}`, group: 'Connections', title: `Open ${activeOrg.name} Setup`, subtitle: 'The active connection', keywords: `${activeOrg.username} salesforce web settings`, icon: icon(Settings2), run: () => act.openOrg(activeOrg, 'setup') });
      out.push({ id: `org-link:${activeOrg.username}`, group: 'Connections', title: `Copy login link for ${activeOrg.name}`, subtitle: 'The active connection', keywords: `${activeOrg.username} url frontdoor clipboard`, boost: LINK_BOOST + 2, icon: icon(Link), run: () => act.copyLoginLink(activeOrg), typedOnly: true });
    }
    for (const o of live) {
      if (o === activeOrg) continue;
      out.push({
        id: `org-switch:${o.username}`,
        group: 'Connections',
        title: `Switch to ${o.name}`,
        subtitle: orgLine(o),
        boost: 6,
        keywords: `${o.username} ${KINDS[o.kind].label} active connection org change use`,
        icon: <KindAvatar kind={o.kind} size={22} letter radius="6px" />,
        run: () => act.setActive(o.username),
      });
    }
    for (const o of live) {
      if (o === activeOrg) continue;
      out.push({ id: `org-open:${o.username}`, group: 'Connections', title: `Open ${o.name} in browser`, subtitle: orgLine(o), keywords: `${o.username} salesforce web`, boost: 2, icon: icon(ExternalLink), run: () => act.openOrg(o), typedOnly: true });
      out.push({ id: `org-setup:${o.username}`, group: 'Connections', title: `Open ${o.name} Setup`, subtitle: orgLine(o), keywords: `${o.username} salesforce web settings`, icon: icon(Settings2), run: () => act.openOrg(o, 'setup'), typedOnly: true });
      out.push({ id: `org-link:${o.username}`, group: 'Connections', title: `Copy login link for ${o.name}`, subtitle: orgLine(o), keywords: `${o.username} url frontdoor clipboard`, boost: LINK_BOOST, icon: icon(Link), run: () => act.copyLoginLink(o), typedOnly: true });
    }

    for (const o of live) {
      if (o.kind !== 'scratch') continue;
      out.push({ id: `org-delete:${o.username}`, group: 'Connections', title: `Delete ${o.name}…`, subtitle: orgLine(o), keywords: `${o.username} scratch org remove for good`, boost: DELETE_BOOST, icon: icon(Trash2), run: () => act.askDeleteScratch([o.username]), typedOnly: true });
    }

    // The page's own refresh first: ⌘R does the same. On Connections it's "Check all connections", below.
    const onConnections = s.view === 'connections';
    if (refresh && !onConnections) {
      const page = PAGES.find((p) => p.view === s.view);
      out.push({ id: 'action:refresh-page', group: 'Actions', title: refresh.what, subtitle: page?.label, keywords: 'refresh reload again update', boost: 4, icon: icon(RefreshCw), meta: kbd(refreshShortcut(mac)), run: refresh.run });
    }
    out.push({
      id: 'action:add',
      group: 'Actions',
      title: 'Add a connection',
      keywords: 'sign in log in login org new',
      // Without these, "login" would find every connection's login link first.
      exact: ['login', 'log in', 'sign in'],
      icon: icon(Plus),
      run: () => {
        act.showView('connections');
        act.openAdd();
      },
    });
    if (devHubs(s.orgs).length) {
      out.push({
        id: 'action:scratch',
        group: 'Actions',
        title: 'New scratch org',
        keywords: 'create dev hub',
        icon: icon(FlaskConical),
        run: () => {
          act.showView('connections');
          act.openScratch();
        },
      });
    }
    if (productionOrgs(s.orgs).length) out.push({ id: 'action:sandbox', group: 'Actions', title: 'New sandbox', subtitle: 'Create or clone a sandbox of a production org', keywords: 'create clone copy refresh sandbox environment', icon: icon(Boxes), run: () => act.askPage({ what: 'newSandbox', view: 'sandboxes' }) });
    if (s.orgs.length) out.push({ id: 'action:refresh', group: 'Actions', title: 'Check all connections', subtitle: 'Refreshes the status of every connection', keywords: 'refresh status reload', icon: icon(RefreshCw), meta: onConnections && refresh ? kbd(refreshShortcut(mac)) : undefined, run: () => act.refresh() });
    if (live.length) out.push({ id: 'action:export', group: 'Actions', title: 'Export connections…', keywords: 'save file share move computer', icon: icon(Upload), run: () => act.openExport() });
    if (activeOrg) {
      out.push({ id: 'action:tests', group: 'Actions', title: 'Run all tests', subtitle: `Apex tests on ${activeOrg.name}`, keywords: 'apex test run local', icon: icon(Play), run: () => act.askPage({ what: 'runAllTests', view: 'tests' }) });
      out.push({ id: 'action:logs', group: 'Actions', title: 'Turn on debug logs', subtitle: `Logging on ${activeOrg.name}`, keywords: 'trace flag logging debug log user', icon: icon(Radio), run: () => act.askPage({ what: 'turnOnLogs', view: 'logs' }) });
      out.push({ id: 'action:compare', group: 'Actions', title: 'Compare orgs', subtitle: `${activeOrg.name}’s coverage, limits, licenses and packages next to another org’s`, keywords: 'compare diff org sandbox production side by side coverage limits licenses packages', icon: icon(ArrowLeftRight), run: () => act.askPage({ what: 'compareOrgs', view: 'org' }) });
      out.push({ id: 'action:deploys', group: 'Actions', title: 'Deployment status', subtitle: `Recent and running deployments in ${activeOrg.name}`, keywords: 'deploy deployment status change set validation quick cancel', icon: icon(Rocket), run: () => act.askPage({ what: 'deployStatus', view: 'deploy' }) });
    }
    const cmds = s.settings.showCommands;
    out.push({
      id: 'action:commands',
      group: 'Actions',
      title: cmds ? 'Hide sf commands' : 'Show sf commands',
      subtitle: cmds ? 'Stop showing the command behind each button' : 'See the command behind each button, to learn it or copy it',
      keywords: 'show hide toggle sf cli command terminal last',
      icon: icon(SquareTerminal),
      meta: kbd(commandsShortcut(mac)),
      run: () => act.updateSettings({ showCommands: !cmds }),
    });
    if (lastCommand) {
      out.push({ id: 'action:copy-command', group: 'Actions', title: 'Copy the last command', subtitle: lastCommand, keywords: 'sf cli command terminal clipboard', icon: icon(Copy), run: () => copy(lastCommand, 'the command') });
    }
    const collapsed = s.settings.sidebarCollapsed;
    out.push({ id: 'action:sidebar', group: 'Actions', title: collapsed ? 'Expand sidebar' : 'Collapse sidebar', keywords: 'show hide toggle sidebar rail', icon: icon(PanelLeft), meta: kbd(sidebarShortcut(mac)), run: () => act.updateSettings({ sidebarCollapsed: !collapsed }) });
    const themes: { key: Settings['theme']; label: string; Icon: LucideIcon }[] = [
      { key: 'system', label: 'Match system', Icon: Monitor },
      { key: 'light', label: 'Light', Icon: Sun },
      { key: 'dark', label: 'Dark', Icon: Moon },
      { key: 'colorful', label: 'Colorful', Icon: PaletteIcon },
    ];
    for (const th of themes) {
      const on = s.settings.theme === th.key;
      out.push({ id: `theme:${th.key}`, group: 'Actions', title: `Appearance: ${th.label}`, keywords: 'theme mode color light dark', icon: icon(th.Icon), meta: on ? checkMark : undefined, run: () => act.updateSettings({ theme: th.key }) });
    }
    out.push({ id: 'action:updates', group: 'Actions', title: 'Check for updates', subtitle: 'sfDesk and the Salesforce CLI', keywords: 'upgrade version new', icon: icon(Download), run: () => act.checkUpdates() });
    out.push({ id: 'action:settings', group: 'Actions', title: 'Settings', keywords: 'preferences options keyboard shortcuts keys', icon: icon(Gear), meta: kbd(mac ? '⌘,' : 'Ctrl+,'), run: () => act.set({ pop: 'settings' }) });
    out.push({ id: 'action:about', group: 'Actions', title: 'About sfDesk', keywords: 'version license help', icon: icon(Info), run: () => act.set({ dialog: 'about', pop: null }) });

    const kindOrder: SnippetKind[] = ['soql', 'graphql', 'apex'];
    const saved = [...s.snippets].sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    for (const sn of saved) {
      const k = SNIPPET_KINDS[sn.kind];
      const Icon = pageIcon(sn.kind);
      out.push({
        id: `snippet:${sn.id}`,
        group: 'Saved',
        title: sn.name,
        subtitle: `${k.page}${sn.tooling ? ' · Tooling API' : ''} · ${firstLine(sn)}`,
        keywords: `saved ${k.one} ${sn.kind}`,
        icon: Icon ? icon(Icon) : null,
        run: () => act.openSnippet(sn),
      });
    }
    return out;
  }, [s.orgs, s.settings, s.snippets, s.view, refresh, lastCommand, mac, act, copy]);

  const typed = query.trim();
  const groups = useMemo(() => {
    const pool = typed ? entries : entries.filter((e) => !e.typedOnly);
    return groupEntries(rankEntries(pool, query), GROUPS, query, prefs.recent, RECENT_MAX);
  }, [entries, query, typed, prefs.recent]);
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const current = Math.min(active, Math.max(0, flat.length - 1));

  // Typing starts at the top of the list.
  useEffect(() => setActive(0), [query]);
  useLayoutEffect(() => {
    list.current?.querySelector(`[data-i="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current, groups]);

  const pick = (i: number) => {
    const r = flat[i];
    if (!r) return;
    savePrefs((p) => ({ recent: pushRecent(p.recent, r.entry.id, 12) }));
    close();
    r.entry.run();
  };

  const move = (n: number) => {
    if (!flat.length) return;
    setActive((current + n + flat.length) % flat.length);
  };

  let i = -1;
  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          close();
        }
      }}
      style={{ position: 'absolute', inset: 0, zIndex: 11, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '12vh 16px 16px', background: t.scrim }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        style={{
          width: 600,
          maxWidth: '100%',
          maxHeight: 'min(540px, 100%)',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: t.dlgRadius,
          background: t.dlgBg,
          border: t.dlgBorder,
          boxShadow: t.dlgShadow,
          backdropFilter: t.glassBlur,
          WebkitBackdropFilter: t.glassBlur,
          color: t.text,
          animation: 'od-in 0.16s ease-out',
        }}
      >
        <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 10, height: 52, padding: mac ? '0 18px' : '0 16px', borderBottom: `1px solid ${t.divider}` }}>
          <Search size={18} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', color: t.text2 }} />
          <label htmlFor="od-palette" style={srOnly}>
            Search pages, connections, actions and saved items
          </label>
          <input
            ref={input}
            id="od-palette"
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="od-palette-list"
            aria-autocomplete="list"
            aria-activedescendant={flat.length ? `od-pal-${current}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || (mac && e.ctrlKey && e.key === 'n')) {
                e.preventDefault();
                move(1);
              } else if (e.key === 'ArrowUp' || (mac && e.ctrlKey && e.key === 'p')) {
                e.preventDefault();
                move(-1);
              } else if (e.key === 'PageDown') {
                e.preventDefault();
                setActive(Math.min(flat.length - 1, current + 8));
              } else if (e.key === 'PageUp') {
                e.preventDefault();
                setActive(Math.max(0, current - 8));
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                pick(current);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (query) setQuery('');
                else close();
              } else if (e.key === 'Tab') {
                // The list is driven from here, so the focus stays in the box.
                e.preventDefault();
              }
            }}
            placeholder="Search pages, connections, actions and saved items"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            style={{ flex: 1, minWidth: 0, height: 40, padding: 0, border: 0, outline: 'none', background: 'transparent', color: t.text, fontSize: 15.5 }}
          />
          <Keys keys={mac ? 'esc' : 'Esc'} />
        </div>

        <div ref={list} id="od-palette-list" role="listbox" aria-label="Results" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '4px 6px 6px' }}>
          {groups.map((g) => (
            <div key={g.group} role="group" aria-labelledby={`od-pal-g-${g.group}`}>
              <div id={`od-pal-g-${g.group}`} role="presentation" style={{ padding: '10px 10px 4px', fontSize: 11.5, fontWeight: 600, color: t.text2 }}>
                {g.group}
              </div>
              {g.items.map((r) => {
                i++;
                const n = i;
                const on = n === current;
                const e = r.entry;
                return (
                  <div
                    key={e.id}
                    id={`od-pal-${n}`}
                    data-i={n}
                    role="option"
                    aria-selected={on}
                    onMouseMove={() => n !== current && setActive(n)}
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => pick(n)}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: e.subtitle ? 44 : 36, padding: '4px 10px', borderRadius: mac ? 10 : t.navRadius, background: on ? selBg : 'transparent', cursor: 'pointer' }}
                  >
                    <span aria-hidden style={{ flex: '0 0 auto', width: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: on ? t.accentText : t.text2 }}>
                      {e.icon}
                    </span>
                    <span style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span style={{ fontSize: 13.5, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {highlightParts(e.title, r.hits).map((p, k) =>
                          p.hit ? (
                            <mark key={k} style={{ background: 'transparent', color: t.accentText, fontWeight: 700 }}>
                              {p.text}
                            </mark>
                          ) : (
                            <span key={k}>{p.text}</span>
                          ),
                        )}
                      </span>
                      {e.subtitle && <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{e.subtitle}</span>}
                    </span>
                    {e.meta && <span style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', color: t.accentText }}>{e.meta}</span>}
                  </div>
                );
              })}
            </div>
          ))}
          {!flat.length && <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, color: t.text2, overflowWrap: 'anywhere' }}>Nothing matches “{typed}”.</div>}
        </div>

        <div aria-hidden style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 14, padding: '8px 16px', borderTop: `1px solid ${t.divider}`, fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Keys keys="↑" />
            <Keys keys="↓" />
            to move
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Keys keys={mac ? '↵' : 'Enter'} />
            to open
          </span>
          <span style={{ flex: 1 }} />
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Keys keys={mac ? '⌘K' : 'Ctrl+K'} />
            opens this anywhere
          </span>
        </div>
      </div>
    </div>
  );
}

/** A key or shortcut drawn as a small key cap. */
/** A shortcut, drawn as a key. */
export function Keys({ keys }: { keys: string }) {
  const { t } = useUi();
  return (
    <kbd style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 20, height: 20, padding: '0 5px', boxSizing: 'border-box', borderRadius: 5, border: `1px solid ${t.divider}`, background: t.codeBg, color: t.text2, fontFamily: 'inherit', fontSize: 11, fontWeight: 500, lineHeight: 1, whiteSpace: 'nowrap' }}>{keys}</kbd>
  );
}
