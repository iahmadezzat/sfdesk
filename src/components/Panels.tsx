// Pieces shared by the Debug Logs and Apex Tests pages: number cards, meters,
// tabs, compact selects, search fields and badges.

import { ChevronDown, Search } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import type { ToneKey } from '../lib/orgs';
import { useUi } from '../theme/theme';
import { srOnly } from './ui';

/** A card with a number people look for first. */
export function StatCard({ label, value, sub, tone, children, title }: { label: string; value: ReactNode; sub?: ReactNode; tone?: ToneKey; children?: ReactNode; title?: string }) {
  const { t, tone: toneOf } = useUi();
  const fg = tone ? toneOf(tone)[1] : t.text;
  return (
    <div title={title} style={{ flex: '1 1 150px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3, padding: '10px 12px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
      <span style={{ fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      <span style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.15, color: fg, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{value}</span>
      {sub && <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</span>}
      {children}
    </div>
  );
}

/** A thin bar for a share, 0 to 1. */
export function Meter({ value, tone, height = 6, label }: { value: number; tone: ToneKey | 'accent'; height?: number; label?: string }) {
  const { t, tone: toneOf } = useUi();
  const fill = tone === 'accent' ? t.accent : toneOf(tone)[2];
  const pct = Math.max(0, Math.min(1, value));
  return (
    <span role={label ? 'meter' : undefined} aria-label={label} aria-valuemin={label ? 0 : undefined} aria-valuemax={label ? 100 : undefined} aria-valuenow={label ? Math.round(pct * 100) : undefined} style={{ display: 'block', position: 'relative', height, borderRadius: height, background: t.codeBg, overflow: 'hidden' }}>
      <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${pct * 100}%`, minWidth: pct > 0 ? 3 : 0, borderRadius: height, background: fill, transition: 'width 0.3s ease' }} />
    </span>
  );
}

/** Tone for a share of a limit used. */
export const limitTone = (share: number): ToneKey => (share >= 0.8 ? 'red' : share >= 0.5 ? 'amber' : 'green');

export interface TabItem<K extends string> {
  key: K;
  label: string;
  count?: number;
  tone?: ToneKey;
}

/** A row of tabs in the segmented style the app uses for filters. */
export function Tabs<K extends string>({ items, value, onChange, label, style }: { items: TabItem<K>[]; value: K; onChange: (k: K) => void; label: string; style?: CSSProperties }) {
  const { t, seg, tone } = useUi();
  return (
    <div role="tablist" aria-label={label} style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack, ...style }}>
      {items.map((it) => {
        const on = it.key === value;
        return (
          <button
            key={it.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(it.key)}
            style={{ height: 26, padding: '0 10px', display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, whiteSpace: 'nowrap', ...seg(on) }}
          >
            {it.label}
            {it.count !== undefined && <span style={{ fontSize: 11.5, opacity: it.tone ? 1 : 0.8, color: it.tone && it.count ? tone(it.tone)[1] : undefined, fontWeight: it.tone && it.count ? 700 : undefined }}>{it.count.toLocaleString()}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** A compact dropdown for filters. `plain` drops the highlight a filter gets when it isn't on its first choice (for settings). */
export function Select<V extends string>({ label, value, options, onChange, width, plain }: { label: string; value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; width?: number | string; plain?: boolean }) {
  const { t } = useUi();
  const on = !plain && options[0] && value !== options[0].value;
  return (
    <label style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', flex: '0 1 auto', minWidth: 0, width }}>
      <span style={srOnly}>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as V)}
        style={{ appearance: 'none', WebkitAppearance: 'none', width: '100%', height: 28, padding: '0 26px 0 10px', borderRadius: t.btnRadius, border: t.fieldBorder, background: on ? t.selBg || t.fieldBg : t.fieldBg, color: on ? t.accentText : t.text, fontSize: 12.5, fontWeight: on ? 600 : 400, fontFamily: 'inherit', textOverflow: 'ellipsis' }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown size={13} strokeWidth={2.2} aria-hidden style={{ position: 'absolute', right: 8, pointerEvents: 'none', color: t.text2 }} />
    </label>
  );
}

export function SearchField({ value, onChange, placeholder, label, width = 200, disabled }: { value: string; onChange: (v: string) => void; placeholder: string; label?: string; width?: number | string; disabled?: boolean }) {
  const { t } = useUi();
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, width, minWidth: 0, flex: typeof width === 'string' ? '1 1 auto' : '0 1 auto', height: 28, padding: '0 8px', boxSizing: 'border-box', borderRadius: t.searchRadius, background: t.fieldBg, border: t.fieldBorder, color: t.text2 }}>
      <Search size={13} strokeWidth={2} aria-hidden />
      <span style={srOnly}>{label ?? placeholder}</span>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} disabled={disabled} style={{ flex: 1, minWidth: 0, height: 24, padding: 0, border: 0, background: 'transparent', color: t.text, fontSize: 12.5, outline: 'none' }} />
    </label>
  );
}

/** A small colored label: Pass, Fail, 92%… */
export function Badge({ tone, children, title, style }: { tone: ToneKey; children: ReactNode; title?: string; style?: CSSProperties }) {
  const { tone: toneOf } = useUi();
  const [bg, fg] = toneOf(tone);
  return (
    <span title={title} style={{ display: 'inline-flex', alignItems: 'center', flex: '0 0 auto', gap: 4, height: 20, padding: '0 7px', boxSizing: 'border-box', borderRadius: 6, background: bg, color: fg, fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', ...style }}>
      {children}
    </span>
  );
}

/** A titled block inside a panel. */
export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const { t } = useUi();
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>{title}</h3>
        {aside && <span style={{ fontSize: 12, color: t.text2 }}>{aside}</span>}
      </div>
      {children}
    </section>
  );
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86_400);
  return `${d} ${d === 1 ? 'day' : 'days'} ago`;
}

/** "Dec 1, 14:05:32": a time with seconds, in this computer's time zone. */
export function stamp(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
