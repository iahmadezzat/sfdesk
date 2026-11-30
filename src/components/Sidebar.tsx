import { ChevronsUpDown, Cloud, Download, Menu, Settings as Gear, SquareTerminal } from 'lucide-react';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { AppIcon, KindAvatar, StatusDot } from './ui';

export function Sidebar({ fakeLights }: { fakeLights: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const appLine = s.appUpd.state === 'available' || s.appUpd.state === 'ready' ? 'Update available' : `Version ${s.appVersion || '…'}`;
  const cliLine = s.cliUpd.state === 'available' ? 'Update available' : s.cli?.version ? `Version ${s.cli.version}` : 'Not found';

  return (
    <nav aria-label="Main" style={{ flex: '0 0 232px', width: 232, boxSizing: 'border-box', padding: t.sidePad, display: 'flex', color: t.sideText, minHeight: 0 }}>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          padding: '10px 8px',
          borderRadius: t.sideRadius,
          background: t.sideBg,
          border: t.sideBorder,
          boxShadow: t.sideShadow,
          backdropFilter: t.sideBlur,
          WebkitBackdropFilter: t.sideBlur,
          overflowY: 'auto',
        }}
      >
        {mac && (
          // On macOS the real window buttons sit here (title bar overlay); this strip also drags the window.
          <div data-tauri-drag-region aria-hidden style={{ display: 'flex', gap: 8, padding: '4px 6px 16px', minHeight: 12 }}>
            {fakeLights &&
              ['#ff5f57', '#febc2e', '#28c840'].map((c) => (
                <span key={c} style={{ width: 12, height: 12, borderRadius: '50%', background: c, boxShadow: 'inset 0 0 0 0.5px rgba(0,0,0,0.25)' }} />
              ))}
          </div>
        )}
        {!mac && (
          <div aria-hidden style={{ height: 36, display: 'flex', alignItems: 'center', padding: '0 12px' }}>
            <Menu size={16} strokeWidth={1.6} />
          </div>
        )}

        <div style={{ padding: '2px 0 12px', position: 'relative' }}>
          <span style={{ display: 'block', padding: '0 10px 6px', fontSize: 11.5, fontWeight: 600, color: t.sideText2 }}>Active connection</span>
          <button
            type="button"
            onClick={() => act.set({ pop: s.pop === 'picker' ? null : 'picker' })}
            aria-haspopup="dialog"
            aria-expanded={s.pop === 'picker'}
            aria-label={active ? `Active connection: ${active.name}. Change it` : 'Choose the active connection'}
            disabled={!s.orgs.length}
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

        <button
          type="button"
          aria-current="page"
          style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 10, height: t.navH, padding: '0 10px', border: 0, borderRadius: t.navRadius, background: t.navActiveBg, color: t.navActiveFg, fontSize: 13, fontWeight: 600, textAlign: 'left' }}
        >
          {!mac && <span aria-hidden style={{ position: 'absolute', left: 0, top: '50%', width: 3, height: 16, marginTop: -8, borderRadius: 2, background: t.navPill }} />}
          <Cloud size={16} strokeWidth={1.8} aria-hidden />
          <span style={{ flex: 1 }}>Connections</span>
          <span style={{ fontSize: 12, fontWeight: 500, opacity: 0.85 }}>{s.orgs.length}</span>
        </button>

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
            style={{ height: 30, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: t.btnRadius, border: t.sideBtnBorder, background: t.sideBtnBg, color: t.sideText, fontSize: 12.5, fontWeight: 500 }}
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
      </div>
    </nav>
  );
}
