import { useEffect, useMemo, useRef, useState } from 'react';
import { Header, Filters, ExpiredBanner, OrgTable } from './components/Connections';
import { AddDialog, RemoveDialog, ScratchDialog } from './components/Dialogs';
import { FirstRun } from './components/FirstRun';
import { Inspector } from './components/Inspector';
import { ApexView } from './components/Apex';
import { GraphqlView } from './components/GraphQL';
import { QueryView } from './components/Query';
import { ActivePicker, BulkBar, LastCommand, SettingsPopover, Toast, UpdatesPopover } from './components/Overlays';
import { Sidebar, isSidebarShortcut } from './components/Sidebar';
import { AppIcon } from './components/ui';
import { getBackend } from './lib/backend';
import { StoreProvider, useStore } from './state/store';
import { detectPlatform, type Platform } from './theme/tokens';
import { UiProvider, makeUi, useResolvedTheme } from './theme/theme';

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

  // Each page is kept once opened, so a query, its results and the Apex log survive a visit elsewhere.
  const opened = useRef(new Set<string>());
  opened.current.add(s.view);

  // Control-Command-S on macOS, Ctrl+B on Windows: collapse or expand the sidebar.
  const collapsed = s.settings.sidebarCollapsed;
  useEffect(() => {
    if (s.firstRun) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isSidebarShortcut(e, mac)) return;
      e.preventDefault();
      act.updateSettings({ sidebarCollapsed: !collapsed });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s.firstRun, mac, collapsed, act]);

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

      {s.firstRun ? (
        <FirstRun fakeLights={preview} />
      ) : (
        <div style={{ flex: '1 1 auto', display: 'flex', minHeight: 0, position: 'relative' }}>
          <Sidebar fakeLights={preview} />
          <main
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              position: 'relative',
              background: t.contentBg,
              border: t.contentBorder,
              borderRight: 0,
              borderBottom: 0,
              borderRadius: t.contentRadius,
            }}
          >
            {onConnections && (
              <>
                <Header />
                <Filters />
                <ExpiredBanner />
                {/* Room at the bottom only while the floating selection bar is showing. */}
                <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: `0 10px ${hasSelection ? 72 : 12}px` }}>
                  <OrgTable />
                </div>
              </>
            )}
            {opened.current.has('query') && <QueryView visible={s.view === 'query'} />}
            {opened.current.has('graphql') && <GraphqlView visible={s.view === 'graphql'} />}
            {opened.current.has('apex') && <ApexView visible={s.view === 'apex'} />}
            <LastCommand />
            {onConnections && <BulkBar />}
            <Toast />
          </main>
          {inspected && <Inspector o={inspected} overlay={!wide} />}
        </div>
      )}

      <ActivePicker top={(collapsed ? (mac ? 91 : 58) : mac ? 124 : 120) + (fakeTitleBar ? 44 : 0)} />
      <UpdatesPopover />
      <SettingsPopover />
      {s.dialog === 'add' && <AddDialog />}
      {s.dialog === 'remove' && <RemoveDialog />}
      {s.dialog === 'scratch' && <ScratchDialog />}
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

export function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}
