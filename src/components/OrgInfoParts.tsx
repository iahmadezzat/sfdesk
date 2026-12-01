// Pieces the Org Info tabs share: cards, quiet buttons, loading and muted text.

import { ArrowRight } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { useUi } from '../theme/theme';
import { Spinner, SwitchTrack } from './ui';

export interface Loaded<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
}

/** A bordered block with a title, an optional note and an optional action. */
export function Card({ title, aside, action, children, style }: { title: string; aside?: ReactNode; action?: ReactNode; children: ReactNode; style?: CSSProperties }) {
  const { t } = useUi();
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0, padding: '14px 16px 16px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, ...style }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 22 }}>
        <h2 style={{ margin: 0, fontSize: 13.5, fontWeight: 700, whiteSpace: 'nowrap' }}>{title}</h2>
        {aside && <span style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{aside}</span>}
        {!aside && <span style={{ flex: 1 }} />}
        {action}
      </div>
      {children}
    </section>
  );
}

/** A quiet text button: "All limits →". */
export function LinkButton({ children, onClick, Icon = ArrowRight, title }: { children: ReactNode; onClick: () => void; Icon?: typeof ArrowRight; title?: string }) {
  const { t } = useUi();
  return (
    <button type="button" className="od-act" onClick={onClick} title={title} style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 4, height: 24, margin: '-2px -6px -2px 0', padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>
      {children}
      <Icon size={13} strokeWidth={2.2} aria-hidden />
    </button>
  );
}

export function Loading({ children }: { children: ReactNode }) {
  const { t } = useUi();
  return (
    <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', fontSize: 12.5, color: t.text2 }}>
      <Spinner size={12} />
      {children}
    </span>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  const { t } = useUi();
  return <span style={{ fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>{children}</span>;
}

/** A switch with its label, for the filter rows. */
export function Toggle({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  const { t, switchStyle } = useUi();
  return (
    <button type="button" role="switch" aria-checked={on} onClick={onClick} title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, height: 28, padding: '0 4px', border: 0, background: 'transparent', color: t.text, fontSize: 12.5, whiteSpace: 'nowrap' }}>
      <SwitchTrack on={on} sw={switchStyle(on)} />
      {children}
    </button>
  );
}

/** A token color without its transparency, for sticky table headers that rows scroll under. */
export const solid = (c: string) => c.replace(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*[\d.]+\)/, 'rgb($1, $2, $3)');
