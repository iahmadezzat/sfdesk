import type { CSSProperties, ReactNode } from 'react';
import { ChevronsUpDown, Cloud, Download, Menu, PanelLeftClose, PanelLeftOpen, Settings as Gear, SquareCode, SquareTerminal, Table2 } from 'lucide-react';
import { GraphqlIcon } from './icons';
import { useStore, type View } from '../state/store';
import { useUi } from '../theme/theme';
import { AppIcon, KindAvatar, StatusDot } from './ui';

/** The pages after Connections, in sidebar order. */
const PAGES: { view: View; label: string; Icon: typeof Table2 }[] = [
  { view: 'query', label: 'Query', Icon: Table2 },
  { view: 'graphql', label: 'GraphQL', Icon: GraphqlIcon },
  { view: 'apex', label: 'Anonymous Apex', Icon: SquareCode },
];

/** Width of the sidebar, including its outer padding. Collapsed, macOS keeps room for the window buttons. */
export function sidebarWidth(mac: boolean, collapsed: boolean): number {
  return collapsed ? (mac ? 92 : 60) : 232;
}

/** Where popovers opened from the sidebar start: over the full sidebar, or beside the slim one. */
export function sidebarPopLeft(mac: boolean, collapsed: boolean): number {
  return collapsed ? sidebarWidth(mac, true) + (mac ? 0 : 4) : 16;
}

export function sidebarShortcut(mac: boolean): string {
  return mac ? '⌃⌘S' : 'Ctrl+B';
}

/** The keyboard shortcut that collapses or expands the sidebar: Control-Command-S on macOS, Ctrl+B on Windows. */
export function isSidebarShortcut(e: KeyboardEvent, mac: boolean): boolean {
  if (e.altKey || e.shiftKey) return false;
  return mac ? e.metaKey && e.ctrlKey && e.code === 'KeyS' : e.ctrlKey && !e.metaKey && e.code === 'KeyB';
}

export function Sidebar({ fakeLights }: { fakeLights: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const collapsed = s.settings.sidebarCollapsed;
  const width = sidebarWidth(mac, collapsed);
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const appUpdate = s.appUpd.state === 'available' || s.appUpd.state === 'ready';
  const appLine = appUpdate ? 'Update available' : `Version ${s.appVersion || '…'}`;
  const cliLine = s.cliUpd.state === 'available' ? 'Update available' : s.cli?.version ? `Version ${s.cli.version}` : 'Not found';
  const anyUpdate = appUpdate || s.cliUpd.state === 'available';
  /** Icon size in the slim sidebar. */
  const ri = mac ? 21 : 19;

  const toggleLabel = `${collapsed ? 'Expand' : 'Collapse'} sidebar (${sidebarShortcut(mac)})`;
  /** Windows marks the current page with a short accent bar. */
  const pill = <span aria-hidden style={{ position: 'absolute', left: 0, top: '50%', width: 3, height: 16, marginTop: -8, borderRadius: 2, background: t.navPill }} />;
  const toggle = (
    <button
      type="button"
      className="od-act"
      onClick={() => act.updateSettings({ sidebarCollapsed: !collapsed })}
      aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      aria-expanded={!collapsed}
      title={toggleLabel}
      style={{
        flex: '0 0 auto',
        width: mac ? (collapsed ? 52 : 30) : collapsed ? 44 : 40,
        height: mac ? (collapsed ? 32 : 26) : 36,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: 0,
        borderRadius: t.navRadius,
        background: 'transparent',
        color: t.sideText2,
      }}
    >
      {!mac ? <Menu size={collapsed ? 18 : 16} strokeWidth={1.6} aria-hidden /> : collapsed ? <PanelLeftOpen size={20} strokeWidth={1.7} aria-hidden /> : <PanelLeftClose size={17} strokeWidth={1.7} aria-hidden />}
    </button>
  );

  const pickerProps = {
    type: 'button' as const,
    onClick: () => act.set({ pop: s.pop === 'picker' ? null : 'picker' }),
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': s.pop === 'picker',
    'aria-label': active ? `Active connection: ${active.name}. Change it` : 'Choose the active connection',
    disabled: !s.orgs.length,
  };

  return (
    <nav
      aria-label="Main"
      style={{ flex: `0 0 ${width}px`, width, boxSizing: 'border-box', padding: t.sidePad, display: 'flex', color: t.sideText, minHeight: 0, transition: 'flex-basis 0.18s ease, width 0.18s ease' }}
    >
      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: collapsed ? 'center' : 'stretch',
          gap: 2,
          padding: collapsed && !mac ? '10px 4px' : '10px 8px',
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
        {mac && (
          // On macOS the real window buttons sit here (title bar overlay); this strip also drags the window.
          <div data-tauri-drag-region style={{ alignSelf: 'stretch', display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px 16px', minHeight: 12 }}>
            {fakeLights &&
              ['#ff5f57', '#febc2e', '#28c840'].map((c) => (
                <span key={c} aria-hidden style={{ width: 12, height: 12, borderRadius: '50%', background: c, boxShadow: 'inset 0 0 0 0.5px rgba(0,0,0,0.25)' }} />
              ))}
            {!collapsed && <span style={{ marginLeft: 'auto', marginTop: -7, marginBottom: -7, marginRight: -4 }}>{toggle}</span>}
          </div>
        )}
        {mac && collapsed && <div style={{ margin: '-6px 0 10px' }}>{toggle}</div>}
        {!mac && <div style={{ display: 'flex', marginBottom: collapsed ? 6 : 0 }}>{toggle}</div>}

        {collapsed ? (
          <>
            <button
              {...pickerProps}
              title={active ? `Active connection: ${active.name}` : undefined}
              style={{ position: 'relative', flex: '0 0 auto', width: mac ? 52 : 44, height: mac ? 52 : 44, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: t.cardRadius, border: t.cliCardBorder, background: t.cliCardBg, color: t.sideText }}
            >
              {active ? (
                <>
                  <KindAvatar kind={active.kind} size={mac ? 36 : 30} letter />
                  <span style={{ position: 'absolute', right: mac ? 4 : 3, bottom: mac ? 4 : 3, display: 'inline-flex', padding: 2, borderRadius: '50%', background: t.cliCardBg }}>
                    <StatusDot status={active.status} size={9} />
                  </span>
                </>
              ) : (
                <ChevronsUpDown size={ri - 2} strokeWidth={2} aria-hidden />
              )}
            </button>
            <span style={{ height: 10 }} />
            <RailButton label={`Connections, ${s.orgs.length}`} tip="Connections" current={s.view === 'connections'} onClick={() => act.showView('connections')}>
              {!mac && s.view === 'connections' && pill}
              <Cloud size={ri} strokeWidth={1.8} aria-hidden />
            </RailButton>
            {PAGES.map(({ view, label, Icon }) => (
              <RailButton key={view} label={label} tip={label} current={s.view === view} onClick={() => act.showView(view)}>
                {!mac && s.view === view && pill}
                <Icon size={ri} strokeWidth={1.8} aria-hidden />
              </RailButton>
            ))}
            <div style={{ flex: '1 1 24px', alignSelf: 'stretch' }} data-tauri-drag-region />
            <RailButton
              label={anyUpdate ? 'Check for updates. An update is available' : 'Check for updates'}
              tip={anyUpdate ? 'Update available' : 'Check for updates'}
              onClick={() => act.checkUpdates()}
              expanded={s.pop === 'upd'}
            >
              <Download size={ri} strokeWidth={1.8} aria-hidden />
              {anyUpdate && <span aria-hidden style={{ position: 'absolute', top: 7, right: mac ? 12 : 9, width: 8, height: 8, borderRadius: '50%', background: t.accent, boxShadow: `0 0 0 2px ${t.cliCardBg}` }} />}
            </RailButton>
            <RailButton label="Settings" tip="Settings" onClick={() => act.set({ pop: s.pop === 'settings' ? null : 'settings' })} expanded={s.pop === 'settings'}>
              <Gear size={ri} strokeWidth={1.8} aria-hidden />
            </RailButton>
          </>
        ) : (
          <>
            <div style={{ padding: '2px 0 12px', position: 'relative' }}>
              <span style={{ display: 'block', padding: '0 10px 6px', fontSize: 11.5, fontWeight: 600, color: t.sideText2, whiteSpace: 'nowrap' }}>Active connection</span>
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
                    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{active.name}</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: t.sideText2 }}>
                        <StatusDot status={active.status} />
                        {active.statusLabel}
                      </span>
                    </span>
                  </>
                ) : (
                  <span style={{ flex: 1, fontSize: 13 }}>{s.orgs.length ? 'Choose a connection' : 'No connections yet'}</span>
                )}
                <ChevronsUpDown size={14} strokeWidth={2} aria-hidden />
              </button>
            </div>

            <NavItem current={s.view === 'connections'} onClick={() => act.showView('connections')} pill={pill}>
              <Cloud size={16} strokeWidth={1.8} aria-hidden />
              <span style={{ flex: 1 }}>Connections</span>
              <span style={{ fontSize: 12, fontWeight: 500, opacity: 0.85 }}>{s.orgs.length}</span>
            </NavItem>
            {PAGES.map(({ view, label, Icon }) => (
              <NavItem key={view} current={s.view === view} onClick={() => act.showView(view)} pill={pill}>
                <Icon size={16} strokeWidth={1.8} aria-hidden />
                <span style={{ flex: 1 }}>{label}</span>
              </NavItem>
            ))}

            <div style={{ flex: '1 1 24px' }} data-tauri-drag-region />

            <div style={{ padding: 12, borderRadius: t.cardRadius, background: t.cliCardBg, border: t.cliCardBorder, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <AppIcon size={28} />
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>sfDesk</span>
                  <span style={{ fontSize: 11.5, color: t.sideText2 }}>{appLine}</span>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span aria-hidden style={{ flex: '0 0 auto', width: 26, height: 26, borderRadius: t.avatarRadius, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.accent, color: '#ffffff' }}>
                  <SquareTerminal size={15} strokeWidth={2} />
                </span>
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Salesforce CLI</span>
                  <span style={{ fontSize: 11.5, color: t.sideText2 }}>{cliLine}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => act.checkUpdates()}
                aria-haspopup="dialog"
                aria-expanded={s.pop === 'upd'}
                style={{ height: 30, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: t.btnRadius, border: t.sideBtnBorder, background: t.sideBtnBg, color: t.sideText, fontSize: 12.5, fontWeight: 500, whiteSpace: 'nowrap' }}
              >
                <Download size={14} strokeWidth={2} aria-hidden />
                <span>Check for updates</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => act.set({ pop: s.pop === 'settings' ? null : 'settings' })}
              aria-haspopup="dialog"
              aria-expanded={s.pop === 'settings'}
              style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 10, height: t.navH, padding: '0 10px', border: 0, borderRadius: t.navRadius, background: 'transparent', color: t.sideText, fontSize: 13, textAlign: 'left' }}
            >
              <Gear size={16} strokeWidth={1.8} aria-hidden />
              <span>Settings</span>
            </button>
          </>
        )}
      </div>
    </nav>
  );
}

/** A page in the full sidebar. */
function NavItem({ current, onClick, pill, children }: { current: boolean; onClick: () => void; pill: ReactNode; children: ReactNode }) {
  const { t, mac } = useUi();
  return (
    <button
      type="button"
      className={current ? undefined : 'od-act'}
      onClick={onClick}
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

/** An icon-only button in the collapsed sidebar, with its name as a tooltip. */
function RailButton({ label, tip, onClick, current, expanded, children }: { label: string; tip: string; onClick?: () => void; current?: boolean; expanded?: boolean; children: ReactNode }) {
  const { t, mac } = useUi();
  const style: CSSProperties = {
    position: 'relative',
    flex: '0 0 auto',
    width: mac ? 52 : 44,
    height: mac ? 42 : 40,
    padding: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 0,
    borderRadius: t.navRadius,
    background: current ? t.navActiveBg : 'transparent',
    color: current ? t.navActiveFg : t.sideText,
  };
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
      style={style}
    >
      {children}
    </button>
  );
}
