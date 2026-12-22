// Small shared building blocks, styled from the design tokens.

import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { Building2, Code, Copy, Hourglass, X } from 'lucide-react';
import { useUi } from '../theme/theme';
import { useStore } from '../state/store';
import { KINDS, STATUS, type ToneKey } from '../lib/orgs';
import type { Kind, Settings, StatusKey } from '../lib/types';
import iconOrgs from '../assets/icon-orgs.svg';
import iconSf from '../assets/icon-sf.svg';

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { style?: CSSProperties };

export function PrimaryButton({ style, children, danger, ...rest }: BtnProps & { danger?: boolean }) {
  const { t } = useUi();
  return (
    <button
      type="button"
      {...rest}
      style={{
        height: 32,
        padding: '0 16px',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        border: 0,
        borderRadius: t.btnRadius,
        background: danger ? t.dangerFill : t.accent,
        boxShadow: t.primaryShadow,
        color: '#ffffff',
        fontSize: 13,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {children}
    </button>
  );
}

export function SecondaryButton({ style, children, danger, ...rest }: BtnProps & { danger?: boolean }) {
  const { t } = useUi();
  return (
    <button
      type="button"
      {...rest}
      style={{
        height: 32,
        padding: '0 14px',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        borderRadius: t.btnRadius,
        border: t.btnBorder,
        background: t.btnBg,
        boxShadow: t.btnShadow,
        color: danger ? t.danger : t.text,
        fontSize: 13,
        fontWeight: danger ? 600 : 500,
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {children}
    </button>
  );
}

export function IconButton({ style, children, label, ...rest }: BtnProps & { label: string }) {
  const { t } = useUi();
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      style={{
        width: 30,
        height: 30,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: 0,
        borderRadius: t.btnRadius,
        background: 'transparent',
        color: t.text2,
        flex: '0 0 auto',
        ...style,
      }}
    >
      {children}
    </button>
  );
}

export function CloseButton({ onClick, label = 'Close' }: { onClick: () => void; label?: string }) {
  return (
    <IconButton label={label} onClick={onClick} style={{ width: 28, height: 28 }}>
      <X size={14} strokeWidth={2.2} aria-hidden />
    </IconButton>
  );
}

export function Spinner({ size = 12, color, width = 2 }: { size?: number; color?: string; width?: number }) {
  return (
    <span
      aria-hidden
      style={{
        flex: '0 0 auto',
        display: 'inline-block',
        width: size,
        height: size,
        boxSizing: 'border-box',
        borderRadius: '50%',
        border: `${width}px solid ${color ?? 'currentColor'}`,
        borderTopColor: 'transparent',
        animation: 'od-spin 0.8s linear infinite',
      }}
    />
  );
}

export function Switch({ on, onClick, title, hint, disabled }: { on: boolean; onClick: () => void; title: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  const { t, switchStyle } = useUi();
  const sw = switchStyle(on);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onClick}
      disabled={disabled}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 0', border: 0, background: 'transparent', color: t.text, textAlign: 'left', width: '100%' }}
    >
      <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span style={{ fontSize: 13, fontWeight: 500 }}>{title}</span>
        {hint && <span style={{ fontSize: 11.5, color: t.text2 }}>{hint}</span>}
      </span>
      <SwitchTrack on={on} sw={sw} />
    </button>
  );
}

export function SwitchTrack({ sw }: { on: boolean; sw: ReturnType<ReturnType<typeof useUi>['switchStyle']> }) {
  return (
    <span aria-hidden style={{ position: 'relative', flex: '0 0 auto', boxSizing: 'border-box', width: sw.w, height: sw.h, borderRadius: 999, background: sw.bg, border: sw.border }}>
      <span style={{ position: 'absolute', top: sw.top, left: sw.left, width: sw.k, height: sw.k, borderRadius: '50%', background: sw.kbg, boxShadow: sw.ksh, transition: 'left 0.15s' }} />
    </span>
  );
}

export function StatusPill({ status, label }: { status: StatusKey; label: string }) {
  const { t, tone } = useUi();
  const meta = STATUS[status];
  const [bg, fg, dot] = tone(meta.tone);
  return (
    <span title={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 24, maxWidth: '100%', boxSizing: 'border-box', padding: '0 9px', borderRadius: t.pillRadius, background: bg, color: fg, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
      {meta.busy ? <Spinner size={9} /> : <span aria-hidden style={{ flex: '0 0 auto', width: 7, height: 7, borderRadius: '50%', background: dot }} />}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
    </span>
  );
}

export function StatusDot({ status, size = 7 }: { status: StatusKey; size?: number }) {
  const { tone } = useUi();
  return <span aria-hidden style={{ flex: '0 0 auto', width: size, height: size, borderRadius: '50%', background: tone(STATUS[status].tone as ToneKey)[2] }} />;
}

export function Chip({ children, solid }: { children: ReactNode; solid?: boolean }) {
  const { t } = useUi();
  return (
    <span style={{ flex: '0 0 auto', fontSize: 10.5, fontWeight: 600, padding: solid ? '1px 7px' : '1px 6px', borderRadius: t.pillRadius, background: solid ? t.accent : t.chipBg, color: solid ? '#ffffff' : t.accentText }}>
      {children}
    </span>
  );
}

export function KindIcon({ kind, size = 16 }: { kind: Kind; size?: number }) {
  const p = { size, strokeWidth: 1.9, 'aria-hidden': true } as const;
  if (kind === 'prod') return <Building2 {...p} />;
  if (kind === 'dev') return <Code {...p} />;
  if (kind === 'sandbox') return <Copy {...p} />;
  return <Hourglass {...p} />;
}

export function KindAvatar({ kind, size = 30, letter, radius }: { kind: Kind; size?: number; letter?: boolean; radius?: string }) {
  const { t } = useUi();
  return (
    <span
      aria-hidden
      style={{
        flex: '0 0 auto',
        width: size,
        height: size,
        borderRadius: radius ?? t.avatarRadius,
        background: KINDS[kind].color,
        color: '#ffffff',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: size >= 36 ? 15 : size >= 28 ? 13 : size >= 20 ? 11.5 : 10,
        fontWeight: 700,
      }}
    >
      {/* The letter's box is trimmed to its capital height, so it sits in the exact middle. */}
      {letter ? <span className="od-letter">{KINDS[kind].initial}</span> : <KindIcon kind={kind} size={Math.round(size * 0.53)} />}
    </span>
  );
}

/** The sfDesk mark: a deck with a card on top. */
/** The app icons a person can pick in Settings. The installed app uses the first one. */
export const APP_ICONS: { key: Settings['appIcon']; label: string; src: string }[] = [
  { key: 'orgs', label: 'Orgs', src: iconOrgs },
  { key: 'sf', label: 'sf', src: iconSf },
];

/** sfDesk's icon, as picked in Settings. */
export function AppIcon({ size = 26, style }: { size?: number; style?: CSSProperties }) {
  const { s } = useStore();
  const icon = APP_ICONS.find((i) => i.key === s.settings.appIcon) ?? APP_ICONS[0];
  return <img src={icon.src} width={size} height={size} alt="" aria-hidden draggable={false} style={{ flex: '0 0 auto', display: 'block', ...style }} />;
}

/** The technical text behind an error, folded away until someone asks for it. */
export function ErrorDetails({ children }: { children: ReactNode }) {
  const { t } = useUi();
  return (
    <details style={{ marginTop: 2, fontSize: 12, color: t.text2 }}>
      <summary style={{ cursor: 'pointer' }}>Details</summary>
      <span style={{ overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{children}</span>
    </details>
  );
}

export function CmdLine({ children, label = 'Runs' }: { children: ReactNode; label?: string | null }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {label && <span style={{ fontSize: 12, color: t.text2 }}>{label}</span>}
      <code style={{ padding: '6px 9px', borderRadius: 6, background: t.codeBg, fontFamily: t.mono, fontSize: 12, overflowWrap: 'anywhere', userSelect: 'text' }}>{children}</code>
    </div>
  );
}

export const srOnly: CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };

export function fieldStyle(t: ReturnType<typeof useUi>['t']): CSSProperties {
  return {
    height: 32,
    boxSizing: 'border-box',
    padding: '0 10px',
    borderRadius: t.fieldRadius,
    border: t.fieldBorder,
    boxShadow: t.fieldUnderline,
    background: t.fieldBg,
    color: t.text,
    fontSize: 13,
    minWidth: 0,
  };
}

export function Popover({ label, children, style }: { label: string; children: ReactNode; style?: CSSProperties }) {
  const { t } = useUi();
  return (
    <div
      role="dialog"
      aria-label={label}
      style={{
        position: 'absolute',
        zIndex: 6,
        width: 360,
        maxWidth: 'calc(100% - 32px)',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: 16,
        borderRadius: t.popRadius,
        background: t.glassBgStrong,
        border: t.glassBorder,
        boxShadow: t.glassShadow,
        backdropFilter: t.glassBlur,
        WebkitBackdropFilter: t.glassBlur,
        color: t.text,
        animation: 'od-in 0.18s ease-out',
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function PopHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <strong style={{ fontSize: 14 }}>{title}</strong>
      <CloseButton onClick={onClose} />
    </div>
  );
}
