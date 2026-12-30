import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { ArrowDownUp, Boxes, CalendarClock, DatabaseBackup, ChevronsUpDown, Cloud, CloudUpload, Download, ExternalLink, Gauge, Info, Menu, Network, Package, PanelLeft, ScanSearch, ScrollText, Settings as Gear, SquareCode, SquareTerminal, Table2, TestTubes, UserCog } from 'lucide-react';
import { GraphqlIcon } from './icons';
import { useStore, type View } from '../state/store';
import { useUi } from '../theme/theme';
import { nameBreaks } from '../lib/orgs';
import { menuOrigin } from '../lib/menu';
import { openOrgShortcut } from '../lib/palette';
import { pageDigit, pageKeys, pageShortcut } from '../lib/page-keys';
import { RAIL_BUTTON, railFit, railIcon, type RailFit } from '../lib/rail';
import type { Settings, WindowButtons } from '../lib/types';
import { KindAvatar, StatusDot } from './ui';
import { ReminderDot, useReminderNote } from './Pools';
import { ConnectionMenu } from './ConnectionMenu';

/** Every page, in sidebar order. Command-1 to Command-9, then Command-0 (Ctrl on Windows), open the ones shown. */
export const PAGES: { view: View; label: string; Icon: typeof Table2; keywords?: string }[] = [
  { view: 'connections', label: 'Connections', Icon: Cloud },
  { view: 'schema', label: 'Schema', Icon: Network },
  { view: 'query', label: 'Query', Icon: Table2 },
  { view: 'graphql', label: 'GraphQL', Icon: GraphqlIcon },
  { view: 'data', label: 'Import & Export', Icon: ArrowDownUp },
  { view: 'apex', label: 'Anonymous Apex', Icon: SquareCode },
  { view: 'tests', label: 'Apex Tests', Icon: TestTubes },
  { view: 'logs', label: 'Debug Logs', Icon: ScrollText },
  { view: 'jobs', label: 'Jobs', Icon: CalendarClock, keywords: 'apex scheduled schedule cron batch queueable future async flex queue abort' },
  { view: 'deploy', label: 'Deploy & Retrieve', Icon: CloudUpload },
  { view: 'analyzer', label: 'Code Analyzer', Icon: ScanSearch },
  { view: 'packages', label: 'Packages', Icon: Package },
  { view: 'sandboxes', label: 'Sandboxes', Icon: Boxes, keywords: 'sandbox create clone refresh copy activate environment' },
  { view: 'users', label: 'Users', Icon: UserCog, keywords: 'permission sets groups password reset freeze unfreeze unlock locked out log in as login history profile' },
  { view: 'backup', label: 'Backup', Icon: DatabaseBackup, keywords: 'backup back up export all data records attachments files documents metadata snapshot schedule daily weekly archive restore copy' },
  { view: 'terminal', label: 'Terminal', Icon: SquareTerminal, keywords: 'shell console command line cli prompt zsh bash powershell sf' },
  { view: 'org', label: 'Org Info', Icon: Gauge },
];

/** The pages the sidebar shows: Packages can be turned off in Settings. */
export function shownPages(settings: Pick<Settings, 'showPackages'>): typeof PAGES {
  return PAGES.filter((p) => p.view !== 'packages' || settings.showPackages);
}

/**
 * Width of the sidebar, including its outer padding. Collapsed, it becomes a rail
 * of icons. On macOS the rail is centered on the window buttons so they sit
 * inside it with even space on both sides; on Windows it is 72 px, wide enough
 * for the active connection's name under its badge.
 */
export function sidebarWidth(mac: boolean, collapsed: boolean, b: WindowButtons): number {
  if (mac) return collapsed ? Math.round(b.left + b.right) : 236;
  return collapsed ? 72 : 248;
}

/** Where popovers opened from the bottom of the sidebar start: beside the rail, or over the full sidebar. */
export function sidebarPopLeft(mac: boolean, collapsed: boolean, b: WindowButtons): number {
  return collapsed ? sidebarWidth(mac, true, b) + 4 : 16;
}

export const sidebarShortcut = (mac: boolean) => (mac ? '⌃⌘S' : 'Ctrl+B');

const views = (pages: typeof PAGES) => pages.map((p) => p.view);

/** The page behind each of Command-1 to 9 and 0, as picked in Settings or in the sidebar's order. */
export function shownPageKeys(settings: Pick<Settings, 'showPackages' | 'pageShortcuts'>): (View | '')[] {
  return pageKeys(settings.pageShortcuts, views(shownPages(settings)), views(PAGES));
}

/** The keyboard shortcut that collapses or expands the sidebar: Control-Command-S on macOS, Ctrl+B on Windows. */
export function isSidebarShortcut(e: KeyboardEvent, mac: boolean): boolean {
  if (e.altKey || e.shiftKey) return false;
  return mac ? e.metaKey && e.ctrlKey && e.code === 'KeyS' : e.ctrlKey && !e.metaKey && e.code === 'KeyB';
}

/** The page a Command-1…9 or Command-0 (Ctrl on Windows) press opens. A hidden page doesn't open. */
export function pageForShortcut(e: KeyboardEvent, mac: boolean, settings: Pick<Settings, 'showPackages' | 'pageShortcuts'>): View | null {
  const i = pageDigit(e, mac);
  if (i === null) return null;
  const view = shownPageKeys(settings)[i];
  return shownPages(settings).find((p) => p.view === view)?.view ?? null;
}

/** Height of the sidebar's top row on macOS, so its middle is level with the window buttons. */
export function macTopRow(b: WindowButtons): number {
  // The sidebar panel starts 8 px down, inside a 1 px border.
  return Math.max(32, Math.round(2 * (b.centerY - 9)));
}

/** The button that shows or hides the sidebar. */
export function SidebarToggle({ style }: { style?: CSSProperties }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const collapsed = s.settings.sidebarCollapsed;
  const what = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  return (
    <button
      type="button"
      className="od-act"
      onClick={() => act.updateSettings({ sidebarCollapsed: !collapsed })}
      aria-label={what}
      aria-expanded={!collapsed}
      title={`${what} (${sidebarShortcut(mac)})`}
      style={{
        flex: '0 0 auto',
        width: mac ? 28 : 40,
        height: mac ? 28 : 40,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: 0,
        borderRadius: mac ? 8 : t.navRadius,
        background: 'transparent',
        color: mac ? t.sideText2 : t.sideText,
        ...style,
      }}
    >
      {mac ? <PanelLeft size={17} strokeWidth={1.7} aria-hidden /> : <Menu size={17} strokeWidth={1.6} aria-hidden />}
    </button>
  );
}

export function Sidebar() {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const collapsed = s.settings.sidebarCollapsed;
  const rail = collapsed;
  const width = sidebarWidth(mac, collapsed, s.buttons);
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  // Updates show only when there is one, or one is under way.
  const app = s.appUpd;
  const cli = s.cliUpd;
  const appNews = ['available', 'downloading', 'ready', 'restarting'].includes(app.state);
  const cliNews = cli.state === 'available' || cli.state === 'updating';
  const busy = ['downloading', 'ready', 'restarting'].includes(app.state) || cli.state === 'updating';
  const newsKey = `${appNews ? app.version : ''}|${cliNews ? cli.latest : ''}`;
  const [later, setLater] = useState('');
  const anyUpdate = (appNews || cliNews) && (busy || later !== newsKey);
  const reminder = useReminderNote();
  const pages = shownPages(s.settings);
  const keys = shownPageKeys(s.settings);
  /** A page's tooltip: its name, and its shortcut when it has one. */
  const pageTip = (view: View, label: string) => {
    const k = pageShortcut(mac, keys, view);
    return k ? `${label} (${k})` : label;
  };

  // The rail's buttons shrink to fit the window's height, so it doesn't scroll.
  const railRef = useRef<HTMLDivElement>(null);
  const [{ size, bare }, setFit] = useState<RailFit>({ size: RAIL_BUTTON, bare: false });
  /** The connection's name under its badge, as tall as it was last shown. */
  const nameRef = useRef({ height: 32 });
  const icon = railIcon(size);
  useLayoutEffect(() => {
    const el = railRef.current;
    if (!rail || !el) return;
    const fit = () => {
      const f = railFit(el, active ? nameRef.current : null);
      setFit((was) => (was.size === f.size && was.bare === f.bare ? was : f));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    // The connection's name can take one line or two. The buttons and the
    // spacer change size with the fit, so they aren't watched.
    for (const k of Array.from(el.children) as HTMLElement[]) {
      if (k.dataset.railButton === undefined && k.dataset.railSpacer === undefined) ro.observe(k);
    }
    return () => ro.disconnect();
  }, [rail, pages.length, anyUpdate, active?.name]);

  /** Windows marks the current page with a short accent bar. */
  const pill = <span aria-hidden style={{ position: 'absolute', left: 0, top: '50%', width: 3, height: 16, marginTop: -8, borderRadius: 2, background: t.navPill }} />;
  const togglePop = (pop: 'settings' | 'upd') => act.set({ pop: s.pop === pop ? null : pop });

  // A right-click on the active connection opens its menu, at the pointer.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback((refocus: boolean) => {
    setMenu(null);
    if (refocus) document.getElementById('active-picker')?.focus();
  }, []);
  const openMenu = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (!active) return;
    act.set({ pop: null });
    setMenu(menuOrigin({ x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect()));
  };
  const expired = active?.status === 'expired';
  // The menu belongs to the connection and the sidebar it opened from.
  useEffect(() => setMenu(null), [active?.username, rail]);

  const pickerProps = {
    id: 'active-picker',
    type: 'button' as const,
    // Control-click is a right-click on macOS: it opens the menu, not the picker.
    onClick: (e: MouseEvent<HTMLButtonElement>) => !(mac && e.ctrlKey) && act.set({ pop: s.pop === 'picker' ? null : 'picker' }),
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': s.pop === 'picker',
    'aria-label': active ? `Active connection: ${active.name}. Change it` : 'Choose the active connection',
    disabled: !s.orgs.length,
    onContextMenu: openMenu,
  };

  return (
    <nav
      aria-label="Main"
      style={{ flex: `0 0 ${width}px`, width, boxSizing: 'border-box', padding: t.sidePad, display: 'flex', color: t.sideText, minHeight: 0 }}
    >
      <div
        ref={railRef}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: rail ? 'center' : 'stretch',
          gap: 2,
          padding: mac ? (rail ? '0 0 10px' : '0 8px 10px') : rail ? '4px 0' : '4px 4px 8px',
          borderRadius: t.sideRadius,
          background: t.sideBg,
          border: t.sideBorder,
          boxShadow: t.sideShadow,
          backdropFilter: t.sideBlur,
          WebkitBackdropFilter: t.sideBlur,
          overflowX: 'hidden',
          overflowY: 'auto',
        }}
      >
        {mac ? (
          // The real window buttons sit in this row (the title bar is see-through); the row
          // also drags the window. Collapsed, the sidebar button moves just past the rail.
          <div data-tauri-drag-region style={{ flex: `0 0 ${macTopRow(s.buttons)}px`, alignSelf: 'stretch', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', marginRight: -2 }}>
            {!rail && <SidebarToggle />}
          </div>
        ) : (
          // Windows keeps the menu button in one place, open or collapsed.
          <div style={{ display: 'flex', alignSelf: rail ? 'center' : 'flex-start', margin: rail ? '0 0 4px' : '0 0 4px -4px' }}>
            <SidebarToggle />
          </div>
        )}

        {rail ? (
          <>
            <button
              {...pickerProps}
              className="od-act"
              title={active ? `Active connection: ${active.name}` : 'Choose the active connection'}
              style={{ flex: '0 0 auto', width: 'calc(100% - 8px)', minHeight: 46, padding: '6px 2px 5px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, border: 0, borderRadius: t.navRadius, background: 'transparent', color: t.sideText }}
            >
              {active ? (
                <>
                  <span style={{ position: 'relative', display: 'inline-flex' }}>
                    <KindAvatar kind={active.kind} size={34} letter />
                    <span style={{ position: 'absolute', right: -3, bottom: -3, display: 'inline-flex', padding: 2, borderRadius: '50%', background: t.winBg.startsWith('linear') ? '#ffffff' : t.contentBg }}>
                      <StatusDot status={active.status} size={8} />
                    </span>
                  </span>
                  {!bare && (
                    <span data-rail-name="" style={{ maxWidth: '100%', fontSize: 11, lineHeight: 1.25, fontWeight: 600, textAlign: 'center', overflowWrap: 'anywhere', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' }}>
                      {/* Two lines at most, broken at natural points ("Mountain / View3"); a part too long for the rail breaks anywhere. */}
                      {nameBreaks(active.name).map((part, i) => (
                        <Fragment key={i}>
                          {i > 0 && <wbr />}
                          {part}
                        </Fragment>
                      ))}
                    </span>
                  )}
                </>
              ) : (
                <ChevronsUpDown size={20} strokeWidth={2} aria-hidden />
              )}
            </button>
            <span aria-hidden style={{ width: 28, height: 1, margin: '6px 0', background: t.sideDivider, opacity: 0.6 }} />
            {pages.map(({ view, label, Icon }) => (
              <RailButton key={view} size={size} label={view === 'connections' ? `${label}, ${s.orgs.length}${reminder ? `. ${reminder}` : ''}` : label} tip={pageTip(view, label)} current={s.view === view} onClick={() => act.showView(view)}>
                {!mac && s.view === view && pill}
                <Icon size={icon} strokeWidth={1.8} aria-hidden />
                {view === 'connections' && <ReminderDot corner={Math.round(size / 5)} />}
              </RailButton>
            ))}
            <div data-rail-spacer="" style={{ flex: '1 1 24px', alignSelf: 'stretch' }} />
            {anyUpdate && (
              <RailButton size={size} label="An update is available" tip="Update available" onClick={() => togglePop('upd')} expanded={s.pop === 'upd'}>
                <Download size={icon} strokeWidth={1.8} aria-hidden />
                <span aria-hidden style={{ position: 'absolute', top: Math.round(size / 5), right: Math.round(size / 5), width: 8, height: 8, borderRadius: '50%', background: t.accent }} />
              </RailButton>
            )}
            <RailButton size={size} label="About sfDesk" tip="About sfDesk" onClick={() => act.set({ dialog: 'about', pop: null })}>
              <Info size={icon} strokeWidth={1.8} aria-hidden />
            </RailButton>
            <RailButton size={size} label="Settings" tip={`Settings (${mac ? '⌘,' : 'Ctrl+,'})`} onClick={() => togglePop('settings')} expanded={s.pop === 'settings'}>
              <Gear size={icon} strokeWidth={1.8} aria-hidden />
            </RailButton>
          </>
        ) : (
          <>
            <div style={{ padding: mac ? '2px 0 12px' : '4px 0 12px', position: 'relative' }}>
              <span style={{ display: 'block', padding: '0 10px 6px', fontSize: 11.5, fontWeight: 600, color: t.sideText2, whiteSpace: 'nowrap' }}>Active connection</span>
              <div style={{ position: 'relative' }}>
                <button
                  {...pickerProps}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: t.cardRadius,
                    border: t.cliCardBorder,
                    background: t.cliCardBg,
                    color: t.sideText,
                    textAlign: 'left',
                    opacity: 1,
                  }}
                >
                  {active ? (
                    <>
                      <KindAvatar kind={active.kind} size={28} letter />
                      {/* Room on the right for the open button, which sits over the card, so neither line runs under it. */}
                      <span style={{ flex: 1, minWidth: 0, marginRight: 32, display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{active.name}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: t.sideText2 }}>
                          <StatusDot status={active.status} />
                          {/* A number stays with its word when the status wraps ("Expires in / 2 days"). */}
                          {active.statusLabel.replace(/(\d) /g, '$1\u00a0')}
                        </span>
                      </span>
                    </>
                  ) : (
                    <span style={{ flex: 1, fontSize: 13 }}>{s.orgs.length ? 'Choose a connection' : 'No connections yet'}</span>
                  )}
                  <ChevronsUpDown size={14} strokeWidth={2} aria-hidden />
                </button>
                {active && (
                  <button
                    type="button"
                    className="od-act"
                    onClick={(e) => !(mac && e.ctrlKey) && act.openOrg(active)}
                    onContextMenu={openMenu}
                    disabled={expired}
                    aria-label={`Open ${active.name} in browser`}
                    aria-keyshortcuts={mac ? 'Shift+Meta+O' : 'Control+Shift+O'}
                    title={expired ? 'This scratch org has expired' : `Open in browser (${openOrgShortcut(mac)})`}
                    style={{
                      position: 'absolute',
                      right: 34,
                      top: '50%',
                      width: 28,
                      height: 28,
                      marginTop: -14,
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      border: 0,
                      borderRadius: 7,
                      background: 'transparent',
                      color: t.sideText2,
                      opacity: expired ? 0.45 : 1,
                    }}
                  >
                    <ExternalLink size={15} strokeWidth={1.9} aria-hidden />
                  </button>
                )}
              </div>
            </div>

            {shownPages(s.settings).map(({ view, label, Icon }) => (
              <NavItem key={view} current={s.view === view} onClick={() => act.showView(view)} pill={pill} title={pageTip(view, label)}>
                <Icon size={16} strokeWidth={1.8} aria-hidden />
                <span style={{ flex: 1 }}>{label}</span>
                {view === 'connections' && <ReminderDot />}
                {view === 'connections' && <span style={{ fontSize: 12, fontWeight: 500, opacity: 0.85 }}>{s.orgs.length}</span>}
              </NavItem>
            ))}

            <div style={{ flex: '1 1 24px' }} data-tauri-drag-region />

            {anyUpdate && (
              <div role="status" style={{ padding: '10px 12px 12px', borderRadius: t.cardRadius, background: t.cliCardBg, border: t.cliCardBorder, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <span aria-hidden style={{ flex: '0 0 auto', width: 8, height: 8, marginTop: 5, borderRadius: '50%', background: t.accent }} />
                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, gap: 1 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                      {app.state === 'ready' ? 'Restart to finish updating' : app.state === 'restarting' ? 'Restarting…' : busy ? 'Updating…' : appNews && cliNews ? '2 updates available' : 'Update available'}
                    </span>
                    {appNews && <span style={{ fontSize: 11.5, color: t.sideText2 }}>sfDesk {app.version}</span>}
                    {cliNews && <span style={{ fontSize: 11.5, color: t.sideText2 }}>Salesforce CLI {cli.latest}</span>}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => (app.state === 'ready' ? act.restartApp() : togglePop('upd'))}
                    aria-haspopup={app.state === 'ready' ? undefined : 'dialog'}
                    aria-expanded={app.state === 'ready' ? undefined : s.pop === 'upd'}
                    disabled={app.state === 'restarting'}
                    style={{ flex: 1, height: 28, border: 0, borderRadius: t.btnRadius, background: t.accent, boxShadow: t.primaryShadow, color: '#ffffff', fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}
                  >
                    {app.state === 'ready' ? 'Restart' : busy ? 'Details' : 'Update'}
                  </button>
                  {!busy && (
                    <button type="button" onClick={() => setLater(newsKey)} style={{ height: 28, padding: '0 10px', borderRadius: t.btnRadius, border: t.sideBtnBorder, background: t.sideBtnBg, color: t.sideText, fontSize: 12.5, whiteSpace: 'nowrap' }}>
                      Later
                    </button>
                  )}
                </div>
              </div>
            )}
            <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 2 }}>
              <button
                type="button"
                className="od-act"
                onClick={() => togglePop('settings')}
                aria-haspopup="dialog"
                aria-expanded={s.pop === 'settings'}
                title={`Settings (${mac ? '⌘,' : 'Ctrl+,'})`}
                style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 10, height: t.navH, padding: '0 10px', border: 0, borderRadius: t.navRadius, background: 'transparent', color: t.sideText, fontSize: 13, textAlign: 'left' }}
              >
                <Gear size={16} strokeWidth={1.8} aria-hidden />
                <span>Settings</span>
              </button>
              <button
                type="button"
                className="od-act"
                onClick={() => act.set({ dialog: 'about', pop: null })}
                aria-label="About sfDesk"
                title="About sfDesk"
                style={{ flex: '0 0 auto', width: t.navH, height: t.navH, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: t.navRadius, background: 'transparent', color: t.sideText }}
              >
                <Info size={16} strokeWidth={1.8} aria-hidden />
              </button>
            </div>
          </>
        )}
      </div>
      {menu && active && <ConnectionMenu org={active} x={menu.x} y={menu.y} onClose={closeMenu} />}
    </nav>
  );
}

/** A page in the full sidebar. */
function NavItem({ current, onClick, pill, title, children }: { current: boolean; onClick: () => void; pill: ReactNode; title: string; children: ReactNode }) {
  const { t, mac } = useUi();
  return (
    <button
      type="button"
      className={current ? undefined : 'od-act'}
      onClick={onClick}
      title={title}
      aria-current={current ? 'page' : undefined}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        height: t.navH,
        padding: '0 10px',
        border: 0,
        borderRadius: t.navRadius,
        background: current ? t.navActiveBg : 'transparent',
        color: current ? t.navActiveFg : t.sideText,
        fontSize: 13,
        fontWeight: current ? 600 : 400,
        textAlign: 'left',
      }}
    >
      {!mac && current && pill}
      {children}
    </button>
  );
}

/** A square, icon-only button in the rail, with its name as a tooltip. */
function RailButton({ size, label, tip, onClick, current, expanded, children }: { size: number; label: string; tip: string; onClick?: () => void; current?: boolean; expanded?: boolean; children: ReactNode }) {
  const { t } = useUi();
  return (
    <button
      type="button"
      className={current ? undefined : 'od-act'}
      onClick={onClick}
      aria-label={label}
      title={tip}
      aria-current={current ? 'page' : undefined}
      aria-haspopup={expanded === undefined ? undefined : 'dialog'}
      aria-expanded={expanded}
      data-rail-button=""
      style={{
        position: 'relative',
        flex: '0 0 auto',
        width: size,
        height: size,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: 0,
        borderRadius: t.navRadius,
        background: current ? t.navActiveBg : 'transparent',
        color: current ? t.navActiveFg : t.sideText,
      }}
    >
      {children}
    </button>
  );
}
