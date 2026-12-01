import { Check, CircleAlert, KeyRound, SquareTerminal, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { canSignInAgain, KINDS, relTime } from '../lib/orgs';
import { useStore } from '../state/store';
import { ACCENTS, type AccentKey } from '../theme/tokens';
import { useUi } from '../theme/theme';
import { sidebarPopLeft } from './Sidebar';
import { APP_ICONS, AppIcon, KindAvatar, PopHeader, Popover, Spinner, StatusDot, Switch } from './ui';
import { REMINDER_CHOICES } from '../lib/reminders';

/** Re-renders every 30 seconds so "2 min ago" style text stays true. */
export function useTick(ms = 30_000) {
  const [, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

export function LastCommand() {
  const { s } = useStore();
  const { t } = useUi();
  useTick();
  if (!s.settings.showCommands) return null;
  const l = s.last;
  const when = l ? relTime(l.at, Date.now()).toLowerCase() : '';
  const meta = !l ? 'Nothing run yet' : l.running ? 'running…' : l.cancelled ? `cancelled · ${when}` : l.ok ? `✓ ${(l.ms / 1000).toFixed(1)} s · ${when}` : `✕ failed · ${when}`;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 18px', borderTop: `1px solid ${t.divider}`, fontSize: 12, color: t.text2, whiteSpace: 'nowrap' }}>
      <SquareTerminal size={14} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto' }} />
      <span>Last command</span>
      {l && (
        // Long commands (queries) are cut short here; the tooltip and a selection copy show all of it.
        <code title={l.command} style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: '2px 8px', borderRadius: 6, background: t.codeBg, color: t.text, fontFamily: t.mono, fontSize: 12, userSelect: 'text' }}>
          {l.command}
        </code>
      )}
      <span style={{ flex: '0 0 auto' }}>{meta}</span>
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
  const btn = { height: 32, padding: '0 12px', display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, borderRadius: t.btnRadius, background: 'transparent', fontSize: 13 } as const;
  return (
    <div
      role="group"
      aria-label="Selected connections"
      style={{
        position: 'absolute',
        left: '50%',
        bottom: s.settings.showCommands ? 52 : 16,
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
        bottom: (hasSel ? 56 : 0) + (s.settings.showCommands ? 52 : 16),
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
      <button type="button" onClick={() => act.set({ toast: null })} aria-label="Dismiss" style={{ flex: '0 0 auto', width: 24, height: 24, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text2 }}>
        <X size={12} strokeWidth={2.2} aria-hidden />
      </button>
    </div>
  );
}

export function ActivePicker({ top, left }: { top: number; left: number }) {
  const { s, act } = useStore();
  const { t, a, dark } = useUi();
  if (s.pop !== 'picker') return null;
  return (
    <Popover label="Choose the active connection" style={{ left, top, width: 320, maxHeight: `calc(100% - ${top + 24}px)`, overflow: 'auto', gap: 10, padding: 14 }}>
      <PopHeader title="Active connection" onClose={() => act.set({ pop: null })} />
      <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>Queries and the other tools run against this org. It's separate from the sf CLI default.</span>
      <div role="radiogroup" aria-label="Active connection" style={{ display: 'flex', flexDirection: 'column', gap: 1, margin: '0 -6px' }}>
        {s.orgs.map((o) => {
          const on = s.settings.activeUsername === o.username;
          return (
            <button
              key={o.username}
              type="button"
              role="radio"
              className="od-act"
              aria-checked={on}
              onClick={() => act.setActive(o.username)}
              disabled={o.status === 'expired'}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', border: 0, borderRadius: t.fieldRadius, background: on ? `rgba(${a.rgb},${dark ? 0.22 : 0.1})` : 'transparent', color: t.text, textAlign: 'left' }}
            >
              <KindAvatar kind={o.kind} size={26} letter />
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.name}</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: t.text2 }}>
                  <StatusDot status={o.status} size={6} />
                  {KINDS[o.kind].label} · {o.statusLabel}
                </span>
              </span>
              {on && <Check size={15} strokeWidth={2.6} aria-hidden style={{ color: t.accentText }} />}
            </button>
          );
        })}
      </div>
    </Popover>
  );
}

export function UpdatesPopover() {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  if (s.pop !== 'upd') return null;
  const showCmds = s.settings.showCommands;
  const app = s.appUpd;
  const cli = s.cliUpd;

  type Row = { key: string; title: string; icon: ReactNode; iconBg?: string; detail: string; spin?: boolean; ok?: boolean; btn?: string; act?: () => void; bar?: number | null | 'indet'; cmd?: string; err?: boolean };
  const appRow: Row = { key: 'app', title: 'sfDesk', icon: <AppIcon size={30} />, detail: '' };
  if (app.state === 'checking' || app.state === 'idle') Object.assign(appRow, { detail: 'Checking…', spin: true });
  else if (app.state === 'available') Object.assign(appRow, { detail: `Version ${app.version} is available · you have ${s.appVersion}`, btn: 'Update', act: () => act.runAppUpdate() });
  else if (app.state === 'downloading') Object.assign(appRow, { detail: `Downloading version ${app.version}…`, bar: app.pct ?? 'indet' });
  else if (app.state === 'ready') Object.assign(appRow, { detail: 'Restart to finish updating', btn: 'Restart', act: () => act.restartApp() });
  else if (app.state === 'restarting') Object.assign(appRow, { detail: 'Restarting…', spin: true });
  else if (app.state === 'error') Object.assign(appRow, { detail: `Couldn't check: ${app.error}`, btn: 'Try again', act: () => act.checkUpdates(), err: true });
  else Object.assign(appRow, { detail: `Up to date · version ${s.appVersion}`, ok: true });

  const cliCmd = s.cli?.npmInstall ? 'npm install --global @salesforce/cli@latest' : 'sf update stable';
  const cliRow: Row = { key: 'cli', title: 'Salesforce CLI', icon: <SquareTerminal size={16} strokeWidth={2} />, iconBg: t.accent, detail: '' };
  if (cli.state === 'checking' || cli.state === 'idle') Object.assign(cliRow, { detail: 'Checking…', spin: true, cmd: 'sf version --json' });
  else if (cli.state === 'available') Object.assign(cliRow, { detail: `Version ${cli.latest} is available · you have ${s.cli?.version}`, btn: 'Update', act: () => act.runCliUpdate(), cmd: cliCmd });
  else if (cli.state === 'updating') Object.assign(cliRow, { detail: `Updating to ${cli.latest}, about a minute…`, bar: 'indet', cmd: cliCmd });
  else if (cli.state === 'error') Object.assign(cliRow, { detail: `Couldn't update: ${cli.error}`, btn: 'Try again', act: () => act.checkUpdates(), err: true, cmd: cliCmd });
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
          {showCmds && r.cmd && (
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

export function SettingsPopover() {
  const { s, act } = useStore();
  const { t, seg, dark, mac } = useUi();
  if (s.pop !== 'settings') return null;
  const themes = [
    { key: 'system', label: 'Match system' },
    { key: 'light', label: 'Light' },
    { key: 'dark', label: 'Dark' },
    { key: 'colorful', label: 'Colorful' },
  ] as const;
  return (
    <Popover label="Settings" style={{ left: sidebarPopLeft(mac, s.settings.sidebarCollapsed, s.buttons), bottom: 16, gap: 14 }}>
      <PopHeader title="Settings" onClose={() => act.set({ pop: null })} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>Appearance</span>
        <div role="group" aria-label="Appearance" style={{ alignSelf: 'flex-start', display: 'flex', flexWrap: 'wrap', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
          {themes.map((m) => {
            const on = s.settings.theme === m.key;
            return (
              <button key={m.key} type="button" onClick={() => act.updateSettings({ theme: m.key })} aria-pressed={on} style={{ height: 28, padding: '0 10px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(on) }}>
                {m.label}
              </button>
            );
          })}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>Accent color</span>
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
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>App icon</span>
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
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span id="od-set-remind" style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
          Remind me before scratch orgs expire
        </span>
        <div role="group" aria-labelledby="od-set-remind" style={{ alignSelf: 'flex-start', display: 'flex', flexWrap: 'wrap', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack }}>
          {REMINDER_CHOICES.map((c) => {
            const on = s.settings.expiryReminderDays === c.days;
            return (
              <button key={c.days} type="button" onClick={() => act.updateSettings({ expiryReminderDays: c.days })} aria-pressed={on} style={{ height: 28, padding: '0 10px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, ...seg(on) }}>
                {c.label}
              </button>
            );
          })}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', borderTop: `1px solid ${t.divider}`, paddingTop: 10 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>Show</span>
        <Switch
          on={s.settings.showPackages}
          onClick={() => act.updateSettings({ showPackages: !s.settings.showPackages })}
          title="Packages"
          hint="For ISVs and teams that ship unlocked packages"
        />
        <Switch
          on={s.settings.showPools}
          onClick={() => act.updateSettings({ showPools: !s.settings.showPools })}
          title="Scratch org pools"
          hint="For teams that create many scratch orgs"
        />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', borderTop: `1px solid ${t.divider}`, paddingTop: 2 }}>
        <Switch
          on={s.settings.showCommands}
          onClick={() => act.updateSettings({ showCommands: !s.settings.showCommands })}
          title="Show sf commands"
          hint="See the command behind each button, to learn it or copy it into Terminal"
        />
        <Switch
          on={s.settings.autoUpdateCheck}
          onClick={() => act.updateSettings({ autoUpdateCheck: !s.settings.autoUpdateCheck })}
          title="Check for updates automatically"
          hint="Once a day, for sfDesk and the Salesforce CLI"
        />
      </div>
      {s.cli?.path && (
        <span style={{ fontSize: 11.5, color: t.text2, overflowWrap: 'anywhere' }}>
          Using sf at <span style={{ fontFamily: t.mono, userSelect: 'text' }}>{s.cli.path}</span>
        </span>
      )}
    </Popover>
  );
}
