import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Header, Filters, ExpiredBanner, OrgTable } from './components/Connections';
import { AboutDialog, AddDialog, DeleteScratchDialog, RemoveDialog, ScratchDialog } from './components/Dialogs';
import { ExportDialog, ImportDialog } from './components/Transfer';
import { FirstRun } from './components/FirstRun';
import { Inspector } from './components/Inspector';
import { ApexView } from './components/Apex';
import { LogsView } from './components/Logs';
import { DeployView } from './components/Deploy';
import { TestsView } from './components/Tests';
import { JobsView } from './components/Jobs';
import { AnalyzerView } from './components/Analyzer';
import { PackagesView } from './components/Packages';
import { SandboxesView } from './components/Sandboxes';
import { OrgInfoView } from './components/OrgInfo';
import { UsersView } from './components/Users';
import { BackupView } from './components/Backup';
import { GraphqlView } from './components/GraphQL';
import { QueryView } from './components/Query';
import { DataIOView } from './components/DataIO';
import { SchemaView } from './components/Schema';
import { PoolsDialog, ReminderBanner } from './components/Pools';
import { ActivePicker, BulkBar, LastCommand, SettingsPopover, Toast, UpdatesPopover } from './components/Overlays';
import { CommandPalette } from './components/Palette';
import { isCommandsShortcut, isOpenOrgShortcut, isPaletteShortcut } from './lib/palette';
import { isTerminalShortcut } from './lib/page-keys';
import { isRefreshShortcut, refreshButton, refreshWhat } from './lib/refresh';
import { Sidebar, SidebarToggle, isSidebarShortcut, pageForShortcut, sidebarWidth } from './components/Sidebar';
import { AppIcon } from './components/ui';
import { getBackend } from './lib/backend';
import { installScrollbars } from './lib/scrollbars';
import { installWebMenu } from './lib/webmenu';
import { shellHasKeys } from './lib/terminal';
import { StoreProvider, useStore, type View } from './state/store';
import { PoolsProvider } from './state/pools';
import { detectPlatform, type Platform } from './theme/tokens';
import { UiProvider, makeUi, useResolvedTheme } from './theme/theme';

/** Loaded when it first shows: its terminal emulator is most of the page. */
const TerminalView = lazy(() => import('./components/Terminal').then((m) => ({ default: m.TerminalView })));

/**
 * Whether the OS paints a translucent backdrop behind the window. macOS always
 * can (Liquid Glass on 26, the sidebar material before that). Windows needs 11
 * for Mica; on Windows 10 sfDesk paints its own background instead.
 */
function useNativeBackdrop(native: boolean, platform: Platform): boolean {
  const [win11, setWin11] = useState(false);
  useEffect(() => {
    if (!native || platform !== 'windows') return;
    const uad = (navigator as Navigator & { userAgentData?: { getHighEntropyValues(h: string[]): Promise<{ platformVersion?: string }> } }).userAgentData;
    uad
      ?.getHighEntropyValues(['platformVersion'])
      .then((v) => setWin11(parseInt(v.platformVersion ?? '0', 10) >= 13))
      .catch(() => setWin11(false));
  }, [native, platform]);
  if (!native) return false;
  return platform === 'mac' ? true : win11;
}

function useWide(min: number): boolean {
  const [wide, setWide] = useState(() => window.innerWidth >= min);
  useEffect(() => {
    const on = () => setWide(window.innerWidth >= min);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [min]);
  return wide;
}

function Shell() {
  const { s, act, native } = useStore();
  const platform = useMemo(detectPlatform, []);
  const theme = useResolvedTheme(s.settings.theme);
  const ui = useMemo(() => makeUi(platform, theme, s.settings.accent), [platform, theme, s.settings.accent]);
  const backdrop = useNativeBackdrop(native, platform);
  const wide = useWide(native ? 1180 : 1240);
  const { t, mac, dark } = ui;

  // Native window chrome (title bar buttons, scrollbars) follows the theme.
  useEffect(() => {
    if (!native) return;
    getBackend().then((b) => b.setWindowTheme(s.settings.theme === 'system' || theme === 'colorful' ? null : dark ? 'dark' : 'light').catch(() => {}));
  }, [native, s.settings.theme, theme, dark]);

  useEffect(() => {
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  }, [dark]);

  // Slim scroll bars that show only while an area scrolls, on every platform.
  useEffect(() => installScrollbars(), []);

  // The webview's own right-click menu, with its Reload, stays out of the way except on text.
  useEffect(() => installWebMenu(), []);

  // A hidden page (Settings > Show) is never the one showing.
  useEffect(() => {
    if (!s.settings.showPackages && s.view === 'packages') act.showView('connections');
  }, [s.settings.showPackages, s.view, act]);

  // Each page is kept once opened, so a query, its results and the Apex log survive a visit elsewhere.
  const opened = useRef(new Set<string>());
  opened.current.add(s.view);

  // Control-Command-S on macOS, Ctrl+B on Windows: collapse or expand the sidebar.
  // Command-1 to 9 and 0 (Ctrl+1 to 9 and 0) open the pages picked in Settings, or those in
  // the sidebar in order, Control-backquote the terminal and back, and Command-comma (Ctrl+comma) Settings. Shift-Command-O (Ctrl+Shift+O) opens the active
  // connection in the browser.
  const collapsed = s.settings.sidebarCollapsed;
  const { showPackages, pageShortcuts } = s.settings;
  const activeOrg = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  // The page to go back to from the terminal, and what had the focus there.
  const beforeTerminal = useRef<{ view: View; focus: HTMLElement | null }>({ view: 'connections', focus: null });
  if (s.view !== 'terminal') beforeTerminal.current.view = s.view;
  useEffect(() => {
    if (s.firstRun) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTerminalShortcut(e, mac)) {
        e.preventDefault();
        if (e.repeat || s.dialog) return;
        const back = beforeTerminal.current;
        if (s.view !== 'terminal') {
          back.focus = document.activeElement as HTMLElement | null;
          act.showView('terminal');
        } else {
          act.showView(back.view);
          // Once the page shows again: nothing takes the focus while hidden.
          requestAnimationFrame(() => back.focus?.focus({ preventScroll: true }));
        }
        return;
      }
      const page = pageForShortcut(e, mac, { showPackages, pageShortcuts });
      if (page) {
        e.preventDefault();
        act.showView(page);
        return;
      }
      if (e.code === 'Comma' && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        act.set({ pop: 'settings' });
        return;
      }
      if (isOpenOrgShortcut(e, mac)) {
        e.preventDefault();
        if (e.repeat || s.dialog) return;
        if (!activeOrg) act.toast('Choose an active connection first');
        else if (activeOrg.status === 'expired') act.toast(`${activeOrg.name} has expired, so it can't be opened`, 'error');
        else act.openOrg(activeOrg);
        return;
      }
      if (!isSidebarShortcut(e, mac)) return;
      e.preventDefault();
      act.updateSettings({ sidebarCollapsed: !collapsed });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s.firstRun, s.dialog, s.view, mac, collapsed, showPackages, pageShortcuts, activeOrg, act]);

  // Command-K (Ctrl+K) opens or closes the command palette, from anywhere: also from a
  // code editor or a field that keeps its keys to itself, so it listens before them.
  // Shift-Command-period (Ctrl+Shift+period) shows or hides the sf commands.
  const [palette, setPalette] = useState<{ refresh: { what: string; run: () => void } | null } | null>(null);
  const closePalette = useCallback(() => setPalette(null), []);
  const showCommands = s.settings.showCommands;
  useEffect(() => {
    if (s.firstRun) return;
    const onKey = (e: KeyboardEvent) => {
      // A Windows shell has its own use for Ctrl+K.
      if (isPaletteShortcut(e, mac) && !shellHasKeys(e.target, mac)) {
        e.preventDefault();
        if (palette) setPalette(null);
        // Not over another dialog: that one finishes first.
        else if (!s.dialog && !document.querySelector('[aria-modal="true"]')) {
          act.set({ pop: null });
          // The page's refresh button, found before the palette covers it.
          const b = refreshButton();
          setPalette({
            refresh: b
              ? {
                  what: refreshWhat(b),
                  run: () => {
                    if (b.isConnected && !b.disabled) b.click();
                  },
                }
              : null,
          });
        }
        return;
      }
      if (isCommandsShortcut(e, mac)) {
        e.preventDefault();
        act.updateSettings({ showCommands: !showCommands });
        act.toast(showCommands ? 'sf commands are hidden' : 'sf commands show at the bottom of the window');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [s.firstRun, s.dialog, mac, palette, showCommands, act]);

  // Command-R (Ctrl+R or F5 on Windows) presses the refresh button on screen, as a
  // browser reloads the page, also from a code editor or a field. The webview never
  // gets these keys: on Windows it would reload sfDesk itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isRefreshShortcut(e, mac)) return;
      e.preventDefault();
      // A Windows shell still gets it: Ctrl+R searches the history there.
      if (shellHasKeys(e.target, mac)) return;
      if (e.repeat) return;
      const b = refreshButton();
      if (b && !b.disabled) b.click();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [mac]);

  // Escape or a click outside closes the open popover.
  useEffect(() => {
    if (!s.pop) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && act.set({ pop: null });
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest('[role="dialog"], [aria-haspopup="dialog"]')) act.set({ pop: null });
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [s.pop, act]);

  // The connection picker opens under the sidebar's connection card, or beside it in the rail.
  const winRef = useRef<HTMLDivElement | null>(null);
  const [pickerAt, setPickerAt] = useState({ top: 120, left: 16 });
  useLayoutEffect(() => {
    if (s.pop !== 'picker') return;
    const box = winRef.current;
    const anchor = document.getElementById('active-picker')?.getBoundingClientRect();
    if (!box) return;
    const w = box.getBoundingClientRect();
    const x = w.left + box.clientLeft;
    const y = w.top + box.clientTop;
    if (!anchor) setPickerAt({ top: 76, left: 16 });
    else if (collapsed) setPickerAt({ top: Math.round(anchor.top - y), left: Math.round(anchor.right - x + 8) });
    else setPickerAt({ top: Math.round(anchor.bottom - y + 6), left: Math.round(anchor.left - x) });
  }, [s.pop, collapsed]);

  if (!s.booted) {
    return <div style={{ minHeight: '100vh', background: native ? 'transparent' : t.wall }} />;
  }

  const preview = !native;
  const fakeTitleBar = preview && !mac;
  const onConnections = s.view === 'connections';
  const inspected = onConnections && s.inspect ? s.orgs.find((o) => o.username === s.inspect) ?? null : null;
  const hasSelection = onConnections && Object.values(s.selected).some(Boolean);

  // In the app the window is the viewport. In a browser preview sfDesk draws a
  // window on a wallpaper, so the design can be checked without building.
  const solidWin = dark ? '#202126' : '#eef2f8';
  const windowBg = preview
    ? t.winBg
    : theme === 'colorful'
      ? `${t.winBg.startsWith('linear') ? t.winBg : `linear-gradient(${t.winBg}, ${t.winBg})`}, ${t.wall}`
      : backdrop
        ? mac
          ? 'transparent'
          : dark
            ? 'rgba(32,33,38,0.35)'
            : 'rgba(238,242,248,0.35)'
        : solidWin;

  const win = (
    <div
      ref={winRef}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        boxSizing: 'border-box',
        background: windowBg,
        color: t.text,
        fontFamily: t.font,
        ...(preview
          ? {
              width: '100%',
              maxWidth: 1360,
              height: 'min(860px, calc(100vh - 40px))',
              minHeight: 600,
              borderRadius: t.winRadius,
              border: t.winBorder,
              boxShadow: t.winShadow,
              backdropFilter: t.winBlur,
              WebkitBackdropFilter: t.winBlur,
            }
          : { width: '100vw', height: '100vh' }),
      }}
    >
      {fakeTitleBar && (
        <div aria-hidden style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 10, height: 44, paddingLeft: 16, color: t.sideText }}>
          <AppIcon size={18} />
          <span style={{ fontSize: 12 }}>sfDesk</span>
          <span style={{ flex: 1 }} />
          <span style={{ display: 'flex', height: '100%' }}>
            {['M0.5 5h9', 'M0.5 0.5h9v9h-9z', 'M0.5 0.5l9 9M9.5 0.5l-9 9'].map((d) => (
              <span key={d} style={{ width: 46, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
                  <path d={d} />
                </svg>
              </span>
            ))}
          </span>
        </div>
      )}

      {mac && preview && <FakeLights />}
      {mac && collapsed && !s.firstRun && (
        // With the sidebar collapsed to a rail, its button sits just past the rail, level with the window buttons.
        <SidebarToggle style={{ position: 'absolute', zIndex: 5, left: sidebarWidth(true, true, s.buttons) + 8, top: Math.round(s.buttons.centerY - 14) }} />
      )}

      {s.firstRun ? (
        <FirstRun />
      ) : (
        <div style={{ flex: '1 1 auto', display: 'flex', minHeight: 0, position: 'relative' }}>
          <Sidebar />
          <div
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              background: t.contentBg,
              border: t.contentBorder,
              borderRight: 0,
              borderBottom: 0,
              borderRadius: t.contentRadius,
            }}
          >
            {/* The Connections toolbar spans the details panel too, so its buttons stay put when the panel opens. */}
            {onConnections && <Header />}
            <div style={{ flex: '1 1 auto', display: 'flex', minHeight: 0, position: 'relative' }}>
              <main style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
                {onConnections && (
                  <>
                    <Filters />
                    <ExpiredBanner />
                    <ReminderBanner />
                    {/* Room at the bottom only while the floating selection bar is showing. */}
                    <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: `0 10px ${hasSelection ? 72 : 12}px` }}>
                      <OrgTable />
                    </div>
                  </>
                )}
                {opened.current.has('query') && <QueryView visible={s.view === 'query'} />}
                {opened.current.has('data') && <DataIOView visible={s.view === 'data'} />}
                {opened.current.has('graphql') && <GraphqlView visible={s.view === 'graphql'} />}
                {opened.current.has('schema') && <SchemaView visible={s.view === 'schema'} />}
                {opened.current.has('apex') && <ApexView visible={s.view === 'apex'} />}
                {opened.current.has('logs') && <LogsView visible={s.view === 'logs'} />}
                {opened.current.has('tests') && <TestsView visible={s.view === 'tests'} />}
                {opened.current.has('jobs') && <JobsView visible={s.view === 'jobs'} />}
                {opened.current.has('deploy') && <DeployView visible={s.view === 'deploy'} />}
                {opened.current.has('analyzer') && <AnalyzerView visible={s.view === 'analyzer'} />}
                {opened.current.has('packages') && <PackagesView visible={s.view === 'packages'} />}
                {opened.current.has('sandboxes') && <SandboxesView visible={s.view === 'sandboxes'} />}
                {opened.current.has('users') && <UsersView visible={s.view === 'users'} />}
                {opened.current.has('backup') && <BackupView visible={s.view === 'backup'} />}
                {opened.current.has('terminal') && (
                  <Suspense fallback={null}>
                    <TerminalView visible={s.view === 'terminal'} />
                  </Suspense>
                )}
                {opened.current.has('org') && <OrgInfoView visible={s.view === 'org'} />}
                <LastCommand />
                {onConnections && <BulkBar />}
                <Toast />
              </main>
              {inspected && <Inspector o={inspected} overlay={!wide} />}
            </div>
          </div>
        </div>
      )}

      <ActivePicker top={pickerAt.top} left={pickerAt.left} />
      <UpdatesPopover />
      <SettingsPopover />
      {s.dialog === 'add' && <AddDialog />}
      {s.dialog === 'remove' && <RemoveDialog />}
      {s.dialog === 'deleteScratch' && <DeleteScratchDialog />}
      {s.dialog === 'scratch' && <ScratchDialog />}
      {s.dialog === 'about' && <AboutDialog />}
      {s.dialog === 'export' && <ExportDialog />}
      {s.dialog === 'import' && <ImportDialog />}
      {palette && !s.firstRun && <CommandPalette onClose={closePalette} refresh={palette.refresh} />}
      <PoolsDialog />
      {s.firstRun && <Toast />}
    </div>
  );

  return (
    <UiProvider value={ui}>
      {preview ? (
        <div style={{ minHeight: '100vh', boxSizing: 'border-box', padding: '20px clamp(12px, 3vw, 40px)', background: t.wall, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{win}</div>
      ) : (
        win
      )}
    </UiProvider>
  );
}

/** The browser preview draws the macOS window buttons where the app measures them. */
function FakeLights() {
  const { s } = useStore();
  const b = s.buttons;
  const size = 14;
  const step = (b.right - b.left - size) / 2;
  return (
    <>
      {['#ff5f57', '#febc2e', '#28c840'].map((c, i) => (
        <span
          key={c}
          aria-hidden
          style={{ position: 'absolute', zIndex: 6, left: b.left + i * step, top: b.centerY - size / 2, width: size, height: size, borderRadius: '50%', background: c, boxShadow: 'inset 0 0 0 0.5px rgba(0,0,0,0.25)' }}
        />
      ))}
    </>
  );
}

export function App() {
  return (
    <StoreProvider>
      <PoolsProvider>
        <Shell />
      </PoolsProvider>
    </StoreProvider>
  );
}
